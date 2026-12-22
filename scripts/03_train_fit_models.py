"""Step 3 - train + evaluate the garment-fit model (Model 2), size ranking (Model 3) and
return-risk model (Model 4) on simulated customers built from real ANSUR II bodies.

Leakage controls
  * customers are split by person: fit-train / val-early-stop / val-calibration / test;
  * body estimates for training customers are OUT-OF-FOLD (the body model never saw them),
    so the fit model learns from realistic photo-measurement error;
  * test customers come from the body model's own held-out split;
  * the return-risk model is trained on validation customers' orders, tested on test customers.
"""
import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (average_precision_score, balanced_accuracy_score, brier_score_loss,
                             confusion_matrix, f1_score, log_loss, precision_recall_fscore_support,
                             roc_auc_score)
from sklearn.model_selection import KFold, train_test_split
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import OneHotEncoder

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from fitiq.catalog import app_catalog, build_catalog  # noqa: E402
from fitiq.config import DATA_PROCESSED, REPORTS_DIR, SEED  # noqa: E402
from fitiq.models import simulator as sim  # noqa: E402
from fitiq.models.body import BodyMeasurementModel  # noqa: E402
from fitiq.models.features import CAT_FEATURES, EASE_FEATS, FEATURES, NUM_FEATURES, build_rows  # noqa: E402
from fitiq.models.fit_model import FitModel, MulticlassBaseline, rules_proba  # noqa: E402
from fitiq.models.ranking import rank_sizes  # noqa: E402
from fitiq.models.return_risk import (RETURN_IF_GOOD, RETURN_IF_MISFIT, ReturnRiskModel,  # noqa: E402
                                      order_features)

t0 = time.time()
rng = np.random.default_rng(SEED)
log = lambda *a: print(f"[{time.time() - t0:5.0f}s]", *a, flush=True)  # noqa: E731

# --------------------------------------------------------------------------- customers
ansur = pd.read_pickle(DATA_PROCESSED / "ansur.pkl")
body_train, body_test = train_test_split(ansur, test_size=0.2, random_state=SEED, stratify=ansur.gender)
body_train, body_test = body_train.reset_index(drop=True), body_test.reset_index(drop=True)

log("out-of-fold body estimates for training customers ...")
oof = []
for k, (tr, te) in enumerate(KFold(4, shuffle=True, random_state=SEED).split(body_train)):
    bm = BodyMeasurementModel().fit(body_train.iloc[tr].reset_index(drop=True), augment=3, iterations=400)
    oof.append(sim.make_customers(body_train.iloc[te], bm, rng))
cust_trainval = pd.concat(oof, ignore_index=True)
main_body = BodyMeasurementModel.load()
cust_test = sim.make_customers(body_test, main_body, rng)

subj = cust_trainval["subject"].to_numpy().copy()
rng.shuffle(subj)
n = len(subj)
val_es_ids, val_cal_ids = set(subj[: int(0.07 * n)]), set(subj[int(0.07 * n): int(0.15 * n)])
cust_train = cust_trainval[~cust_trainval.subject.isin(val_es_ids | val_cal_ids)]
cust_val_es = cust_trainval[cust_trainval.subject.isin(val_es_ids)]
cust_val_cal = cust_trainval[cust_trainval.subject.isin(val_cal_ids)]
log(f"customers: train {len(cust_train)}, val-es {len(cust_val_es)}, val-cal {len(cust_val_cal)}, test {len(cust_test)}")

# --------------------------------------------------------------------------- catalog + history
catalog = build_catalog()
log(f"catalogue: {len(catalog)} AW-26 garment specs for training, {len(app_catalog(catalog))} shown in the app")
sim.simulate_product_feedback(cust_train, catalog, rng)
self_sel = sim.self_selection_good_rate(cust_test, catalog, rng)
log(f"simulator self-selection good-fit rate: {self_sel:.3f}  (real-world: ModCloth 0.686, RTR 0.738)")

train = sim.build_training_rows(cust_train, catalog, rng, products_per_customer=12)
val_es = sim.build_training_rows(cust_val_es, catalog, rng, products_per_customer=18)
val_cal = sim.build_training_rows(cust_val_cal, catalog, rng, products_per_customer=18)
test = sim.build_training_rows(cust_test, catalog, rng, products_per_customer=18)
log(f"rows: train {len(train):,}  val-es {len(val_es):,}  val-cal {len(val_cal):,}  test {len(test):,}")

# --------------------------------------------------------------------------- models
fit_model = FitModel().fit(train, val_es, verbose=0)
fit_model.calibrate(val_cal)
log("fit model trained")
mc = MulticlassBaseline().fit(train, val_es)
log("multiclass baseline trained")
num_cols = [c for c in NUM_FEATURES]
lr = make_pipeline(  # baseline

    ColumnTransformer([("cat", OneHotEncoder(handle_unknown="ignore"), CAT_FEATURES),
                       ("num", make_pipeline(SimpleImputer(strategy="constant", fill_value=0)), num_cols)]),
    LogisticRegression(max_iter=600, C=0.5))
lr.fit(train.sample(min(150_000, len(train)), random_state=SEED)[FEATURES],
       train.sample(min(150_000, len(train)), random_state=SEED)["label"])
log("logistic baseline trained")


def ece(p, y, bins=15):
    edges = np.linspace(0, 1, bins + 1)
    idx = np.clip(np.digitize(p, edges) - 1, 0, bins - 1)
    tot = 0.0
    curve = []
    for b in range(bins):
        m = idx == b
        if m.sum() == 0:
            continue
        tot += m.mean() * abs(p[m].mean() - y[m].mean())
        curve.append({"bin": round(float(edges[b] + edges[b + 1]) / 2, 3), "predicted": round(float(p[m].mean()), 4),
                      "observed": round(float(y[m].mean()), 4), "n": int(m.sum())})
    return float(tot), curve


def clf_metrics(P, y):
    pred = P.argmax(1)
    Y = np.eye(3)[y]
    e, curve = ece(P[:, 1], (y == 1).astype(float))
    pr, rc, f1, _ = precision_recall_fscore_support(y, pred, labels=[0, 1, 2], zero_division=0)
    return {"macro_f1": round(float(f1_score(y, pred, average="macro")), 4),
            "balanced_accuracy": round(float(balanced_accuracy_score(y, pred)), 4),
            "accuracy": round(float((pred == y).mean()), 4),
            "log_loss": round(float(log_loss(y, np.clip(P, 1e-6, 1), labels=[0, 1, 2])), 4),
            "brier": round(float(((P - Y) ** 2).sum(1).mean()), 4),
            "ece_p_good": round(e, 4),
            "per_class": {c: {"precision": round(float(pr[i]), 3), "recall": round(float(rc[i]), 3),
                              "f1": round(float(f1[i]), 3)} for i, c in enumerate(["too_small", "good", "too_large"])},
            "confusion": confusion_matrix(y, pred, labels=[0, 1, 2]).tolist(),
            "_calibration_curve": curve}


y = test["label"].values
P = {
    "FitIQ (monotone CatBoost + isotonic)": fit_model.predict_proba(test),
    "FitIQ uncalibrated": fit_model.predict_proba(test, calibrated=False),
    "CatBoost multiclass (unconstrained)": mc.predict_proba(test),
    "Logistic regression": lr.predict_proba(test[FEATURES]),
    "Physics rules only (cold start)": rules_proba(test),
    "Oracle (true simulator probabilities)": test[["true_p_small", "true_p_good", "true_p_large"]].values,
}
classification = {k: clf_metrics(v, y) for k, v in P.items()}
for k, v in classification.items():
    log(f"{k:42s} macroF1 {v['macro_f1']:.3f}  balAcc {v['balanced_accuracy']:.3f}  "
        f"logloss {v['log_loss']:.3f}  brier {v['brier']:.3f}  ECE {v['ece_p_good']:.3f}")

# cold-start (products with no feedback history) & capture-mode slices
test["p_good_model"] = P["FitIQ (monotone CatBoost + isotonic)"][:, 1]
slices = {}
new_ids = {p["id"] for p in catalog if p["new_arrival"]}
for name, mask in {"cold_start_products": test.product_id.isin(new_ids),
                   "established_products": ~test.product_id.isin(new_ids),
                   **{f"capture_{m}": test.capture_mode == m for m in ("photo_fs", "photo_f", "basic")},
                   **{f"gender_{g}": test.gender == g for g in ("male", "female")}}.items():
    mm = mask.values
    slices[name] = {"n": int(mm.sum()),
                    "macro_f1": round(float(f1_score(y[mm], P["FitIQ (monotone CatBoost + isotonic)"][mm].argmax(1), average="macro")), 4),
                    "rules_macro_f1": round(float(f1_score(y[mm], P["Physics rules only (cold start)"][mm].argmax(1), average="macro")), 4)}

# --------------------------------------------------------------------------- size ranking eval
log("size-recommendation evaluation ...")
test["pg_mc"] = P["CatBoost multiclass (unconstrained)"][:, 1]
test["pg_rules"] = P["Physics rules only (cold start)"][:, 1]
chart_idx = {}
for p in catalog:
    pool = cust_test[cust_test.gender == p["gender"]]
    for s_id, ci in zip(pool["subject"].values, sim.size_chart_choice(pool, p, rng)):
        chart_idx[(s_id, p["id"])] = int(ci)

known_map = dict(zip(cust_test["subject"], cust_test["has_known_size"]))
g = test.groupby(["subject", "product_id"], sort=False)
records = []
for (s_id, pid), grp in g:
    grp = grp.sort_values("size_index")
    tpg = grp["true_p_good"].values
    oracle = int(np.argmax(tpg))
    top2_oracle = set(np.argsort(-tpg)[:2])
    rec = {}
    for name, col in (("fitiq", "p_good_model"), ("multiclass", "pg_mc"), ("rules", "pg_rules")):
        r = int(np.argmax(grp[col].values))
        rec[name] = r
    rec["size_chart"] = chart_idx[(s_id, pid)]
    row = {"subject": s_id, "product_id": pid, "oracle": oracle, "oracle_pg": tpg[oracle],
           "capture_mode": grp["capture_mode"].iloc[0], "gender": grp["gender"].iloc[0],
           "cold": pid in new_ids,
           "known": bool(known_map[s_id])}
    for name, r in rec.items():
        row[f"{name}_exact"] = r == oracle
        row[f"{name}_within1"] = abs(r - oracle) <= 1
        row[f"{name}_in_top2"] = r in top2_oracle
        row[f"{name}_pg"] = tpg[r]
    fit_top2 = set(np.argsort(-grp["p_good_model"].values)[:2])
    row["fitiq_top2_hit"] = oracle in fit_top2
    records.append(row)
R = pd.DataFrame(records)


def summarize(df):
    out = {}
    for name in ("fitiq", "multiclass", "rules", "size_chart"):
        gf = df[f"{name}_pg"].mean()
        out[name] = {"top1_accuracy": round(float(df[f"{name}_exact"].mean()), 4),
                     "within_one_size": round(float(df[f"{name}_within1"].mean()), 4),
                     "expected_good_fit_rate": round(float(gf), 4),
                     "expected_size_return_rate": round(float((1 - gf) * RETURN_IF_MISFIT + gf * RETURN_IF_GOOD), 4)}
    out["fitiq"]["top2_accuracy"] = round(float(df["fitiq_top2_hit"].mean()), 4)
    out["oracle"] = {"expected_good_fit_rate": round(float(df["oracle_pg"].mean()), 4),
                     "expected_size_return_rate": round(float((1 - df.oracle_pg.mean()) * RETURN_IF_MISFIT + df.oracle_pg.mean() * RETURN_IF_GOOD), 4)}
    return out


ranking = {"overall": summarize(R), "n_customer_product_pairs": int(len(R))}
ranking["by_capture_mode"] = {m: summarize(R[R.capture_mode == m]) for m in ("photo_fs", "photo_f", "basic")}
ranking["by_gender"] = {gg: summarize(R[R.gender == gg]) for gg in ("male", "female")}
ranking["cold_start_products"] = summarize(R[R.cold])
ranking["by_capture_and_known_size"] = {f"{m}{'+usual_size' if k else ''}": summarize(R[(R.capture_mode == m) & (R.known == k)])
                                        for m in ("photo_fs", "photo_f", "basic") for k in (False, True)}
for k_, v_ in ranking["by_capture_and_known_size"].items():
    log(f"  {k_:22s} chart {v_['size_chart']['expected_good_fit_rate']:.3f}  FitIQ {v_['fitiq']['expected_good_fit_rate']:.3f}  oracle {v_['oracle']['expected_good_fit_rate']:.3f}")
o = ranking["overall"]
log(f"good-fit rate: size chart {o['size_chart']['expected_good_fit_rate']:.3f} | rules {o['rules']['expected_good_fit_rate']:.3f} | "
    f"FitIQ {o['fitiq']['expected_good_fit_rate']:.3f} | oracle {o['oracle']['expected_good_fit_rate']:.3f}")
log(f"top-1 {o['fitiq']['top1_accuracy']:.3f} top-2 {o['fitiq']['top2_accuracy']:.3f} within-1 {o['fitiq']['within_one_size']:.3f}")

# --------------------------------------------------------------------------- monotonicity audit
samp = test.sample(4000, random_state=SEED).copy()
base = fit_model.predict_proba(samp, calibrated=False)
bumped = samp.copy()
for c in EASE_FEATS:
    bumped[c] = bumped[c] + 2.0
up = fit_model.predict_proba(bumped, calibrated=False)
mono = {"perturbation": "+2 cm room on every region (ease features only)",
        "p_small_increased_rate": round(float((up[:, 0] > base[:, 0] + 1e-9).mean()), 5),
        "p_large_decreased_rate": round(float((up[:, 2] < base[:, 2] - 1e-9).mean()), 5)}
log(f"monotonicity violations: {mono}")

# --------------------------------------------------------------------------- return risk
log("return-risk model ...")


def make_orders(customers, rows, rng):
    rows = rows.copy()
    rows["p0"], rows["p1"], rows["p2"] = fit_model.predict_proba(rows).T
    X_all, y_all = [], []
    for p in catalog:
        sub = rows[rows.product_id == p["id"]]
        if sub.empty:
            continue
        piv = {c: sub.pivot_table(index="subject", columns="size_index", values=c) for c in ("p0", "p1", "p2", "true_p_small", "true_p_good", "true_p_large")}
        subjects = piv["p1"].index.values
        probs = np.stack([piv["p0"].values, piv["p1"].values, piv["p2"].values], -1)
        tprobs = np.stack([piv["true_p_small"].values, piv["true_p_good"].values, piv["true_p_large"].values], -1)
        first = sub[sub.size_index == 0].set_index("subject").loc[subjects]
        cust = customers.set_index("subject").loc[subjects]
        rec = probs[:, :, 1].argmax(1)
        chart = sim.size_chart_choice(cust, p, rng)
        u = rng.random(len(subjects))
        jitter = np.clip(chart + rng.choice([-1, 1], len(subjects)), 0, probs.shape[1] - 1)
        chosen = np.where(u < 0.4, rec, np.where(u < 0.85, chart, jitter))
        X = order_features(first, probs, chosen, rec, p)
        tp = tprobs[np.arange(len(subjects)), chosen]
        outcome = sim.sample_outcomes(tp, rng)
        ret = rng.random(len(subjects)) < np.where(outcome == 1, RETURN_IF_GOOD, RETURN_IF_MISFIT)
        X_all.append(X)
        y_all.append(ret.astype(int))
    return pd.concat(X_all, ignore_index=True), np.concatenate(y_all)


Xr_tr, yr_tr = make_orders(pd.concat([cust_val_es, cust_val_cal]), pd.concat([val_es, val_cal]), rng)
Xr_te, yr_te = make_orders(cust_test, test, rng)
rr = ReturnRiskModel().fit(Xr_tr, yr_tr)
pr_ = rr.predict(Xr_te)
top = np.argsort(-pr_)[: max(1, len(pr_) // 10)]
rr_ece, rr_curve = ece(pr_, yr_te.astype(float), bins=10)
return_metrics = {
    "n_train_orders": int(len(yr_tr)), "n_test_orders": int(len(yr_te)), "base_return_rate": round(float(yr_te.mean()), 4),
    "roc_auc": round(float(roc_auc_score(yr_te, pr_)), 4), "pr_auc": round(float(average_precision_score(yr_te, pr_)), 4),
    "brier": round(float(brier_score_loss(yr_te, pr_)), 4), "ece": round(rr_ece, 4),
    "precision_at_top10pct": round(float(yr_te[top].mean()), 4),
    "baseline_auc_1_minus_p_good": round(float(roc_auc_score(yr_te, 1 - Xr_te["p_good"])), 4),
    "baseline_auc_product_rate": round(float(roc_auc_score(yr_te, Xr_te["prod_fit_issue_rate"].fillna(Xr_te["prod_fit_issue_rate"].mean()))), 4),
    "return_rate_followed_rec": round(float(yr_te[Xr_te.followed_recommendation == 1].mean()), 4),
    "return_rate_not_followed": round(float(yr_te[Xr_te.followed_recommendation == 0].mean()), 4),
    "_calibration_curve": rr_curve,
}
log(f"return risk: AUC {return_metrics['roc_auc']}  PR-AUC {return_metrics['pr_auc']}  P@10% {return_metrics['precision_at_top10pct']}")

# --------------------------------------------------------------------------- save
fit_model.save()
rr.save()
(DATA_PROCESSED / "catalog.json").write_text(json.dumps(app_catalog(catalog), indent=1))
from collections import Counter  # noqa: E402
importance = fit_model.feature_importance()
report = {
    "catalog": {"source": "Pantaloons AW-26 garment + body-measurement file", "n_training_products": len(catalog),
                "n_app_products": len(app_catalog(catalog)),
                "by_category": dict(Counter(p["category"] for p in catalog)),
                "cold_start_products": len(new_ids)},
    "simulator": {"self_selection_good_rate": round(self_sel, 4),
                  "real_world_reference": {"modcloth_good_rate": 0.686, "rtr_good_rate": 0.738},
                  "n_customers": {"train": len(cust_train), "val_es": len(cust_val_es), "val_cal": len(cust_val_cal), "test": len(cust_test)},
                  "n_rows": {"train": len(train), "val_es": len(val_es), "val_cal": len(val_cal), "test": len(test)}},
    "classification": classification, "slices": slices, "ranking": ranking,
    "monotonicity": mono, "return_risk": return_metrics,
    "feature_importance": {k: round(v, 2) for k, v in list(importance.items())[:20]},
}
(REPORTS_DIR / "fit_model_metrics.json").write_text(json.dumps(report, indent=2, default=float))
log("saved models + reports/fit_model_metrics.json")
