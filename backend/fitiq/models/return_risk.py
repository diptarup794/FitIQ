"""Model 4 - Size-related return risk for an (customer, product, chosen size) order."""
from __future__ import annotations

import joblib
import numpy as np
import pandas as pd
from catboost import CatBoostClassifier

from ..config import MODELS_DIR, SEED

RR_CAT = ["category", "fit_type", "capture_mode"]
RR_NUM = ["p_good", "p_misfit_max", "rec_p_good", "abs_size_delta", "sig_mean",
          "stretch", "prod_fit_issue_rate", "has_history", "followed_recommendation"]
RR_FEATURES = RR_CAT + RR_NUM

RETURN_IF_MISFIT = 0.62
RETURN_IF_GOOD = 0.05


def order_features(rows_for_product: pd.DataFrame, probs: np.ndarray, chosen_idx: np.ndarray,
                   rec_idx: np.ndarray, product: dict) -> pd.DataFrame:
    """rows_for_product: feature rows (one per customer for size 0 ordering irrelevant) aligned to probs.

    probs: (n_customers, n_sizes, 3)."""
    n = len(chosen_idx)
    ar = np.arange(n)
    fb = product.get("fit_feedback") or {}
    f = pd.DataFrame({
        "category": product["category"], "fit_type": product["fit_type"],
        "capture_mode": rows_for_product["capture_mode"].values,
        "p_small": probs[ar, chosen_idx, 0], "p_good": probs[ar, chosen_idx, 1], "p_large": probs[ar, chosen_idx, 2],
        "rec_p_good": probs[ar, rec_idx, 1],
        "p_misfit_max": np.maximum(probs[ar, chosen_idx, 0], probs[ar, chosen_idx, 2]),
        "abs_size_delta": np.abs(chosen_idx - rec_idx),
        "sig_mean": rows_for_product["sig_mean"].values, "stretch": product["stretch"],
        "prod_fit_issue_rate": (1 - fb["good"]) if fb else np.nan,
        "has_history": rows_for_product["offset_upper"].notna().astype(int).values,
        "followed_recommendation": (chosen_idx == rec_idx).astype(int),
    })
    return f


class ReturnRiskModel:
    def __init__(self):
        self.m = CatBoostClassifier(iterations=600, depth=5, learning_rate=0.05, l2_leaf_reg=6,
                                    random_seed=SEED, cat_features=RR_CAT, verbose=0, thread_count=-1,
                                    monotone_constraints={"p_good": -1, "p_misfit_max": 1, "abs_size_delta": 1,
                                                          "prod_fit_issue_rate": 1, "followed_recommendation": -1})

    def fit(self, X: pd.DataFrame, y):
        self.m.fit(X[RR_FEATURES], y)
        return self

    def predict(self, X: pd.DataFrame) -> np.ndarray:
        return self.m.predict_proba(X[RR_FEATURES])[:, 1]

    def save(self, path=None):
        joblib.dump(self.m, path or MODELS_DIR / "return_risk.joblib")

    @classmethod
    def load(cls, path=None):
        obj = cls()
        obj.m = joblib.load(path or MODELS_DIR / "return_risk.joblib")
        return obj
