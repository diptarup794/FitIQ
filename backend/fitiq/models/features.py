"""Feature engineering for the garment-fit model - shared by training and live inference."""
from __future__ import annotations

import numpy as np
import pandas as pd

from ..fit_rules import (ALL_REGIONS, CIRCUMFERENCE_REGIONS, STRETCH_COMFORT_FACTOR, UPPER_REGIONS,
                         ease_window, product_design)

CAT_FEATURES = ["category", "group", "fit_type", "fabric", "brand", "gender", "preference", "capture_mode"]
EASE_FEATS = [f"ease_{r}" for r in ALL_REGIONS]
REL_FEATS = [f"rel_ease_{r}" for r in ALL_REGIONS]
POS_FEATS = [f"rule_pos_{r}" for r in ALL_REGIONS]
NUM_FEATURES = (
    ["stretch", "size_index", "body_chest", "body_waist", "body_hip", "body_shoulder",
     "sig_chest", "sig_waist", "sig_hip", "sig_mean",
     "offset_upper", "offset_lower", "prod_small_rate", "prod_large_rate", "prod_n"]
    + EASE_FEATS + REL_FEATS + POS_FEATS
)
FEATURES = CAT_FEATURES + NUM_FEATURES


def monotone_signs(target: str) -> dict:
    """Physics constraints: more room => never more likely 'too small'; never less likely 'too large'.
    A larger personal offset (customer wants more room) acts the opposite way."""
    s = -1 if target == "too_small" else 1
    cons = {f: s for f in EASE_FEATS + REL_FEATS + POS_FEATS}
    cons["offset_upper"] = -s
    cons["offset_lower"] = -s
    return cons


def build_rows(customers: pd.DataFrame, product: dict, sizes: list[dict] | None = None) -> pd.DataFrame:
    """Cross-join customers x product sizes into model features.

    customers columns: est_<m>, sig_<m> for body measurements, gender, preference,
    offset_upper, offset_lower, capture_mode (+ any passthrough id columns).
    """
    sizes = sizes or product["sizes"]
    group = product["group"]
    fb = product.get("fit_feedback") or {}
    n = len(customers)
    frames = []
    for s in sizes:
        f = pd.DataFrame(index=customers.index)
        f["category"] = product["category"]
        f["group"] = group
        f["fit_type"] = product["fit_type"]
        f["fabric"] = product["fabric"]
        f["brand"] = product["brand"]
        f["gender"] = customers["gender"].values
        f["preference"] = customers["preference"].values
        f["capture_mode"] = customers["capture_mode"].values
        f["stretch"] = product["stretch"]
        f["size_index"] = s["index"]
        for m in ("chest", "waist", "hip", "shoulder"):
            f[f"body_{m}"] = customers[f"est_{m}"].values
        for m in ("chest", "waist", "hip"):
            f[f"sig_{m}"] = customers[f"sig_{m}"].values
        f["sig_mean"] = customers[[f"sig_{m}" for m in ("chest", "waist", "hip", "shoulder")]].mean(axis=1).values
        f["offset_upper"] = customers["offset_upper"].values
        f["offset_lower"] = customers["offset_lower"].values
        f["prod_small_rate"] = fb.get("too_small", np.nan) if fb else np.nan
        f["prod_large_rate"] = fb.get("too_large", np.nan) if fb else np.nan
        f["prod_n"] = fb.get("n", 0) if fb else 0
        for r in ALL_REGIONS:
            if r in product["regions"]:
                g = s["measurements"][r]
                body = customers[f"est_{r}"].values
                ease = g - body
                f[f"ease_{r}"] = ease
                f[f"rel_ease_{r}"] = ease / np.maximum(body, 1)
                room = g * product["stretch"] * STRETCH_COMFORT_FACTOR if r in CIRCUMFERENCE_REGIONS else 0.0
                off = np.nan_to_num(customers["offset_upper" if r in UPPER_REGIONS else "offset_lower"].values)
                prefs = customers["preference"].values
                lo = np.empty(n)
                hi = np.empty(n)
                for p in np.unique(prefs):
                    mask = prefs == p
                    lo[mask], hi[mask] = ease_window(group, r, p, 0.0, product["fit_type"],
                                                     product["category"], product_design(product, r))
                if r not in ("sleeve", "inseam"):
                    lo, hi = lo + off, hi + off
                f[f"rule_pos_{r}"] = (ease + room / 2 - (lo + hi) / 2) / np.maximum((hi - lo) / 2, 1e-6)
            else:
                f[f"ease_{r}"] = np.nan
                f[f"rel_ease_{r}"] = np.nan
                f[f"rule_pos_{r}"] = np.nan
        f["size_label"] = s["label"]
        f["product_id"] = product["id"]
        frames.append(f)
    return pd.concat(frames)
