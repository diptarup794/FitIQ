"""Step 4 - fit prediction on REAL customer outcomes (RentTheRunway 192k, ModCloth 83k).

These datasets have no garment measurements, so this model cannot be used directly on the
Pantaloons catalog. Its purpose is evidence:
  1. how predictable real fit outcomes are from body attributes + chosen size;
  2. how much PRODUCT-level fit history ("runs small") and CUSTOMER history add
     -> justifies the Feedback Agent and the product/customer features in the garment model.

RentTheRunway uses a strict TEMPORAL split: every history feature is computed only from
reviews dated before the row, and the test set is the most recent 20% of reviews.
"""
import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
from catboost import CatBoostClassifier
from sklearn.metrics import balanced_accuracy_score, f1_score, precision_recall_fscore_support, roc_auc_score
from sklearn.model_selection import GroupShuffleSplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from fitiq.config import DATA_PROCESSED, MODELS_DIR, REPORTS_DIR, SEED  # noqa: E402

t0 = time.time()
log = lambda *a: print(f"[{time.time() - t0:5.0f}s]", *a, flush=True)  # noqa: E731
LABELS = {"too_small": 0, "good": 1, "too_large": 2}


def prior_stats(df, key, prefix):
    """Expanding stats over strictly earlier rows (df must be time-sorted)."""
    g = df.groupby(key, sort=False)
    n_prev = g.cumcount()
    small = (df["y"] == 0).astype(float)
    large = (df["y"] == 2).astype(float)
    df[f"{prefix}_prev_n"] = n_prev
    cs = g["size"].cumsum() - df["size"]
    df[f"{prefix}_prev_mean_size"] = np.where(n_prev > 0, cs / n_prev.replace(0, np.nan), np.nan)
    df[f"{prefix}_prev_small_rate"] = np.where(n_prev > 0, (small.groupby(df[key]).cumsum() - small) / n_prev.replace(0, np.nan), np.nan)
    df[f"{prefix}_prev_large_rate"] = np.where(n_prev > 0, (large.groupby(df[key]).cumsum() - large) / n_prev.replace(0, np.nan), np.nan)
    df[f"size_minus_{prefix}_mean"] = df["size"] - df[f"{prefix}_prev_mean_size"]
    return df


def metrics(y, P):
    pred = P.argmax(1)
    pr, rc, f1, _ = precision_recall_fscore_support(y, pred, labels=[0, 1, 2], zero_division=0)
    return {"macro_f1": round(float(f1_score(y, pred, average="macro")), 4),
            "balanced_accuracy": round(float(balanced_accuracy_score(y, pred)), 4),
            "auc_ovr_macro": round(float(roc_auc_score(y, P, multi_class="ovr", average="macro")), 4),
            "per_class_f1": {k: round(float(f1[v]), 3) for k, v in LABELS.items()},
            "per_class_recall": {k: round(float(rc[v]), 3) for k, v in LABELS.items()}}


def fit_eval(train, test, feats, cats, weights=True, iterations=1200):
    cw = None
    if weights:
        freq = train["y"].value_counts(normalize=True)
        cw = [float(1 / freq[i]) / 3 for i in range(3)]
    m = CatBoostClassifier(iterations=iterations, depth=7, learning_rate=0.08, loss_function="MultiClass",
                           class_weights=cw, cat_features=cats, random_seed=SEED, verbose=0, thread_count=-1)
    m.fit(train[feats], train["y"])
    return m, metrics(test["y"].values, m.predict_proba(test[feats]))


report = {}

# ============================================================================ RentTheRunway
rtr = pd.read_pickle(DATA_PROCESSED / "rtr.pkl").dropna(subset=["date"])
rtr["y"] = rtr["fit"].map(LABELS)
rtr = rtr.sort_values("date", kind="stable").reset_index(drop=True)
rtr["bmi"] = rtr["weight"] / (rtr["height"] / 100) ** 2
rtr = prior_stats(rtr, "user", "user")
rtr = prior_stats(rtr, "item", "item")
cut = rtr["date"].quantile(0.8)
tr, te = rtr[rtr.date <= cut], rtr[rtr.date > cut]
log(f"RTR temporal split at {cut.date()}: train {len(tr):,} / test {len(te):,}")

body = ["height", "weight", "bmi", "bust_band", "cup", "age", "size"]
ctx = ["body_type", "category", "occasion"]
item_h = ["item_prev_n", "item_prev_mean_size", "item_prev_small_rate", "item_prev_large_rate", "size_minus_item_mean"]
user_h = ["user_prev_n", "user_prev_mean_size", "user_prev_small_rate", "user_prev_large_rate", "size_minus_user_mean"]
ablation = {}
majority = np.tile(tr["y"].value_counts(normalize=True).sort_index().values, (len(te), 1))
ablation["majority class ('always good fit')"] = metrics(te["y"].values, majority)
for name, feats in [("body + chosen size", body + ctx),
                    ("+ product fit history", body + ctx + item_h),
                    ("+ product & customer history (full)", body + ctx + item_h + user_h)]:
    m, res = fit_eval(tr, te, feats, ctx)
    ablation[name] = res
    log(f"RTR {name:40s} macroF1 {res['macro_f1']:.3f}  balAcc {res['balanced_accuracy']:.3f}  AUC {res['auc_ovr_macro']:.3f}")
full_model = m
imp = dict(sorted(zip(body + ctx + item_h + user_h, full_model.get_feature_importance()), key=lambda kv: -kv[1]))
has_hist = te["user_prev_n"] > 0
P_full = full_model.predict_proba(te[body + ctx + item_h + user_h])
report["rent_the_runway"] = {
    "n_train": int(len(tr)), "n_test": int(len(te)), "split": f"temporal, cutoff {cut.date()}",
    "label_distribution_test": te["fit"].value_counts(normalize=True).round(4).to_dict(),
    "ablation": ablation,
    "returning_customers": metrics(te.loc[has_hist, "y"].values, P_full[has_hist.values]) | {"n": int(has_hist.sum())},
    "new_customers": metrics(te.loc[~has_hist, "y"].values, P_full[~has_hist.values]) | {"n": int((~has_hist).sum())},
    "feature_importance": {k: round(float(v), 2) for k, v in imp.items()},
}
full_model.save_model(str(MODELS_DIR / "realworld_rtr.cbm"))

# ============================================================================ ModCloth
mc = pd.read_pickle(DATA_PROCESSED / "modcloth.pkl")
mc["y"] = mc["fit"].map(LABELS)
gss = GroupShuffleSplit(n_splits=1, test_size=0.2, random_state=SEED)
tri, tei = next(gss.split(mc, groups=mc["user"]))
tr, te = mc.iloc[tri].copy(), mc.iloc[tei].copy()
# item history from TRAIN only (no temporal info in ModCloth)
ist = tr.groupby("item").agg(item_n=("y", "size"), item_small=("y", lambda s: (s == 0).mean()),
                             item_large=("y", lambda s: (s == 2).mean()), item_mean_size=("size", "mean"))
for d in (tr, te):
    d[["item_n", "item_small", "item_large", "item_mean_size"]] = ist.reindex(d["item"]).values
    d["size_minus_item_mean"] = d["size"] - d["item_mean_size"]
# leave-one-out for train rows so a row never sees its own label
grp = tr.groupby("item")["y"]
n_ = tr["item_n"]
tr["item_small"] = np.where(n_ > 1, (tr["item_small"] * n_ - (tr["y"] == 0)) / (n_ - 1), np.nan)
tr["item_large"] = np.where(n_ > 1, (tr["item_large"] * n_ - (tr["y"] == 2)) / (n_ - 1), np.nan)
mbody = ["height", "bust_band", "cup", "waist_in", "hips_in", "size"]
mctx = ["category", "length_fb"]
mitem = ["item_n", "item_small", "item_large", "item_mean_size", "size_minus_item_mean"]
mab = {}
for name, feats in [("body + chosen size", mbody + mctx), ("+ product fit history", mbody + mctx + mitem)]:
    _, res = fit_eval(tr, te, feats, mctx)
    mab[name] = res
    log(f"ModCloth {name:30s} macroF1 {res['macro_f1']:.3f}  balAcc {res['balanced_accuracy']:.3f}  AUC {res['auc_ovr_macro']:.3f}")
report["modcloth"] = {"n_train": int(len(tr)), "n_test": int(len(te)), "split": "grouped by customer (no customer in both)",
                      "label_distribution_test": te["fit"].value_counts(normalize=True).round(4).to_dict(), "ablation": mab}

(REPORTS_DIR / "realworld_metrics.json").write_text(json.dumps(report, indent=2))
log("saved reports/realworld_metrics.json")
