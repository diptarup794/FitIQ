"""Model 2 - Garment fit classification: P(too small), P(good fit), P(too large).

Architecture (ordinal, physics-constrained):
  * two CatBoost binary classifiers - "too small vs rest" and "too large vs rest" - with
    MONOTONIC constraints on every ease feature (more room can never make a size more
    likely to be too small). This keeps predictions physically sane on unseen garments
    and stops the model from learning spurious wiggles from noisy labels;
  * isotonic calibration of each head on a held-out customer set;
  * P(good) = 1 - P(small) - P(large) (renormalised if the heads overlap).

Falls back to a pure rules model (fit_rules) when the ML model is unavailable.
"""
from __future__ import annotations

import joblib
import numpy as np
import pandas as pd
from catboost import CatBoostClassifier, Pool
from sklearn.isotonic import IsotonicRegression

from ..config import MODELS_DIR, SEED
from .features import CAT_FEATURES, FEATURES, monotone_signs

FEATURE_LABELS = {
    "ease_chest": "chest room", "ease_waist": "waist room", "ease_hip": "hip room",
    "ease_shoulder": "shoulder fit", "ease_sleeve": "sleeve length", "ease_thigh": "thigh room",
    "ease_inseam": "leg length", "stretch": "fabric stretch", "brand": "brand sizing",
    "prod_small_rate": "other shoppers' feedback (runs small)",
    "prod_large_rate": "other shoppers' feedback (runs large)",
    "offset_upper": "your past fit feedback (upper body)", "offset_lower": "your past fit feedback (lower body)",
    "preference": "your fit preference", "fit_type": "the garment's cut", "sig_mean": "measurement uncertainty",
}


def _combine(ps: np.ndarray, pl: np.ndarray) -> np.ndarray:
    ps = np.clip(ps, 1e-4, 1 - 1e-4)
    pl = np.clip(pl, 1e-4, 1 - 1e-4)
    tot = ps + pl
    scale = np.where(tot > 0.98, 0.98 / tot, 1.0)
    ps, pl = ps * scale, pl * scale
    return np.column_stack([ps, 1 - ps - pl, pl])


class FitModel:
    def __init__(self):
        self.heads: dict[str, CatBoostClassifier] = {}
        self.calibrators: dict[str, IsotonicRegression] = {}

    def fit(self, train: pd.DataFrame, val: pd.DataFrame | None = None, iterations=900, verbose=200):
        for name, cls in (("too_small", 0), ("too_large", 2)):
            m = CatBoostClassifier(
                iterations=iterations, depth=6, learning_rate=0.08, l2_leaf_reg=5,
                loss_function="Logloss", eval_metric="Logloss", random_seed=SEED,
                monotone_constraints=monotone_signs(name), cat_features=CAT_FEATURES,
                verbose=verbose, thread_count=-1,
            )
            y = (train["label"] == cls).astype(int)
            if val is not None:
                m.fit(train[FEATURES], y, eval_set=(val[FEATURES], (val["label"] == cls).astype(int)),
                      early_stopping_rounds=80, use_best_model=True)
            else:
                m.fit(train[FEATURES], y)
            self.heads[name] = m
        if val is not None:
            self.calibrate(val)
        return self

    def calibrate(self, val: pd.DataFrame):
        for name, cls in (("too_small", 0), ("too_large", 2)):
            raw = self.heads[name].predict_proba(val[FEATURES])[:, 1]
            iso = IsotonicRegression(out_of_bounds="clip", y_min=1e-4, y_max=1 - 1e-4)
            iso.fit(raw, (val["label"] == cls).astype(int))
            self.calibrators[name] = iso

    def predict_proba(self, rows: pd.DataFrame, calibrated=True) -> np.ndarray:
        out = {}
        for name in ("too_small", "too_large"):
            p = self.heads[name].predict_proba(rows[FEATURES])[:, 1]
            if calibrated and name in self.calibrators:
                p = self.calibrators[name].predict(p)
            out[name] = p
        return _combine(out["too_small"], out["too_large"])

    @staticmethod
    def _group(f: str) -> str:
        for pre in ("rel_ease_", "rule_pos_", "ease_"):
            if f.startswith(pre):
                return "region:" + f[len(pre):]
        if f.startswith("body_"):
            return "body_size"
        if f.startswith("sig_"):
            return "uncertainty"
        if f.startswith("prod_"):
            return "product_feedback"
        if f.startswith("offset_"):
            return "personal_feedback"
        return f

    GROUP_LABELS = {"body_size": "your overall body size", "uncertainty": "measurement uncertainty",
                    "product_feedback": "how other shoppers found this product's sizing",
                    "personal_feedback": "your past fit feedback", "preference": "your fit preference",
                    "fit_type": "the garment's cut", "stretch": "fabric stretch", "fabric": "fabric",
                    "brand": "brand sizing", "size_index": "position in the size range", "category": "category",
                    "capture_mode": "how your measurements were captured", "gender": "size system", "group": "garment type"}
    REGION_LABELS = {"chest": "chest room", "waist": "waist room", "hip": "hip room", "shoulder": "shoulder fit",
                     "sleeve": "sleeve length", "thigh": "thigh room", "inseam": "leg length"}

    def explain(self, rows: pd.DataFrame, top_k=5) -> list[list[dict]]:
        """Per-row SHAP drivers grouped by body region / concept.
        direction 'tighter' => this factor pushes the size toward too small."""
        pool = Pool(rows[FEATURES], cat_features=CAT_FEATURES)
        sv_s = self.heads["too_small"].get_feature_importance(pool, type="ShapValues")[:, :-1]
        sv_l = self.heads["too_large"].get_feature_importance(pool, type="ShapValues")[:, :-1]
        res = []
        for i in range(len(rows)):
            agg: dict[str, list] = {}
            for j, f in enumerate(FEATURES):
                g = self._group(f)
                a = agg.setdefault(g, [0.0, 0.0, None])
                a[0] += sv_s[i, j] - sv_l[i, j]
                a[1] += abs(sv_s[i, j]) + abs(sv_l[i, j])
                if f.startswith("ease_") and not pd.isna(rows.iloc[i][f]):
                    a[2] = round(float(rows.iloc[i][f]), 1)
            items = sorted(agg.items(), key=lambda kv: -kv[1][1])
            out = []
            for g, (net, mag, val) in items:
                if g == "size_index" or mag < 1e-3:
                    continue
                label = self.REGION_LABELS.get(g.split(":", 1)[1], g) if g.startswith("region:") else self.GROUP_LABELS.get(g, g)
                out.append({"feature": g, "label": label, "value": val,
                            "direction": "tighter" if net > 0 else "looser", "strength": round(float(mag), 3)})
                if len(out) >= top_k:
                    break
            res.append(out)
        return res

    def feature_importance(self) -> dict:
        imp = {}
        for name, m in self.heads.items():
            for f, v in zip(FEATURES, m.get_feature_importance()):
                imp[f] = imp.get(f, 0) + float(v) / 2
        return dict(sorted(imp.items(), key=lambda kv: -kv[1]))

    def save(self, path=None):
        joblib.dump({"heads": self.heads, "calibrators": self.calibrators}, path or MODELS_DIR / "fit_model.joblib")

    @classmethod
    def load(cls, path=None):
        obj = cls()
        d = joblib.load(path or MODELS_DIR / "fit_model.joblib")
        obj.heads, obj.calibrators = d["heads"], d["calibrators"]
        return obj


class MulticlassBaseline:
    """Unconstrained CatBoost multiclass - comparison baseline."""

    def __init__(self, iterations=900):
        self.m = CatBoostClassifier(iterations=iterations, depth=6, learning_rate=0.08, loss_function="MultiClass",
                                    random_seed=SEED, cat_features=CAT_FEATURES, verbose=0, thread_count=-1)

    def fit(self, train, val=None):
        if val is not None:
            self.m.fit(train[FEATURES], train["label"], eval_set=(val[FEATURES], val["label"]),
                       early_stopping_rounds=80, use_best_model=True)
        else:
            self.m.fit(train[FEATURES], train["label"])
        return self

    def predict_proba(self, rows):
        return self.m.predict_proba(rows[FEATURES])


def rules_proba(rows: pd.DataFrame, tau=1.2) -> np.ndarray:
    """Cold-start / fallback: physics rules only (rule_pos features), no learning."""
    from ..fit_rules import ALL_REGIONS, REGION_WEIGHT
    log_ns = np.zeros(len(rows))
    log_nl = np.zeros(len(rows))
    for r in ALL_REGIONS:
        pos = rows[f"rule_pos_{r}"].values.astype(float)
        valid = ~np.isnan(pos)
        if not valid.any():
            continue
        w = REGION_WEIGHT[r]
        z = np.where(valid, pos, 0.0)
        ps = 1 / (1 + np.exp(-((-1 - z) * 4 / tau)))
        pl = 1 / (1 + np.exp(-((z - 1) * 4 / tau)))
        log_ns += np.where(valid, np.log1p(-w * ps + 1e-9), 0)
        log_nl += np.where(valid, np.log1p(-w * pl + 1e-9), 0)
    return _combine(1 - np.exp(log_ns), 1 - np.exp(log_nl))
