"""Fit-outcome simulator: real ANSUR bodies x Pantaloons AW-26 garments -> realistic fit outcomes.

Why a simulator? There is no public dataset that pairs body measurements, garment
measurements and fit outcomes. Pantaloons' own purchase/return data would replace this in a
pilot. The simulator is made deliberately *harder* than the model's view of the world:

  * the model sees CV-ESTIMATED body measurements (with the photo model's real error),
    the simulator judges fit on the TRUE tape-measured body;
  * garments deviate from spec by a hidden brand bias + product bias + unit variation;
  * every customer has a hidden personal comfort offset (only partly observable from history);
  * outcomes are sampled stochastically (people disagree about "fit").

Its noise level (TAU) is calibrated so that customers who pick their own size from a size
chart get a good-fit rate close to the real RentTheRunway / ModCloth rate (~0.69-0.74).
"""
from __future__ import annotations

import hashlib

import numpy as np
import pandas as pd

from ..catalog import BRAND_BIAS
from ..config import MEASUREMENTS, SEED
from ..fit_rules import (CATEGORY_DEFS, CIRCUMFERENCE_REGIONS, REGION_WEIGHT, SIZE_SYSTEMS,
                         STRETCH_COMFORT_FACTOR, UPPER_REGIONS, ease_window, product_design)
from .body import BodyMeasurementModel, fuse_known_size, simulate_observations

PREF_P = {"slim": 0.24, "regular": 0.5, "relaxed": 0.19, "oversized": 0.07}
CAPTURE_P = {"photo_fs": 0.55, "photo_f": 0.15, "basic": 0.30}
TAU = {"circ": 1.0, "shoulder": 0.7, "length": 1.4}
PERSONAL_SD = 1.5
HISTORY_P = 0.5
KNOWN_SIZE_P = 0.4
USUAL_SIZE_GRID = {"male": {"chest": "m_top", "waist": "m_bottom"}, "female": {"chest": "w_top", "waist": "w_bottom"}}


def make_customers(ansur: pd.DataFrame, body_model: BodyMeasurementModel, rng) -> pd.DataFrame:
    """Simulated shoppers with true bodies, CV-estimated bodies, preferences and hidden offsets."""
    c = ansur.reset_index(drop=True).copy()
    n = len(c)
    c["preference"] = rng.choice(list(PREF_P), n, p=list(PREF_P.values()))
    c["capture_mode"] = rng.choice(list(CAPTURE_P), n, p=list(CAPTURE_P.values()))
    c["true_offset_upper"] = rng.normal(0, PERSONAL_SD, n)
    c["true_offset_lower"] = rng.normal(0, PERSONAL_SD, n)
    has_hist = rng.random(n) < HISTORY_P
    c["offset_upper"] = np.where(has_hist, c["true_offset_upper"] + rng.normal(0, 1.0, n), np.nan)
    c["offset_lower"] = np.where(has_hist, c["true_offset_lower"] + rng.normal(0, 1.0, n), np.nan)
    obs = simulate_observations(c, rng)
    for mode in CAPTURE_P:
        mask = (c["capture_mode"] == mode).values
        if not mask.any():
            continue
        preds = body_model.predict_frame(obs[mask], mode)
        for m in MEASUREMENTS:
            p = preds[m]
            c.loc[mask, f"est_{m}"] = p[:, 1]
            c.loc[mask, f"sig_{m}"] = (p[:, 2] - p[:, 0]) / 2 / 1.2816
    # some shoppers tell us their usual top / bottom size -> fuse with the body estimate
    c["has_known_size"] = rng.random(n) < KNOWN_SIZE_P
    for g, grids in USUAL_SIZE_GRID.items():
        for m, sys_key in grids.items():
            mask = (c["gender"] == g).values & c["has_known_size"].values
            if not mask.any():
                continue
            grid = np.array(SIZE_SYSTEMS[sys_key][m])
            own = c.loc[mask, m].values + rng.normal(0, 3.0, mask.sum())
            anchor = grid[np.abs(own[:, None] - grid[None, :]).argmin(1)]
            v, sg = fuse_known_size(c.loc[mask, f"est_{m}"].values, c.loc[mask, f"sig_{m}"].values, anchor)
            c.loc[mask, f"est_{m}"], c.loc[mask, f"sig_{m}"] = v, sg
    return c


def product_bias(product: dict) -> float:
    seed = int(hashlib.sha256(product["id"].encode()).hexdigest()[:8], 16)
    rng = np.random.default_rng(seed)
    return BRAND_BIAS.get(product["brand"], 0.0) + float(rng.normal(0, 0.8))


def true_fit_probs(customers: pd.DataFrame, product: dict, size: dict, rng, unit_noise=True) -> np.ndarray:
    """(n, 3) probabilities [too_small, good, too_large] judged on the TRUE body."""
    n = len(customers)
    group = product["group"]
    bias = product_bias(product)
    log_not_small = np.zeros(n)
    log_not_large = np.zeros(n)
    prefs = customers["preference"].values
    for r in product["regions"]:
        spec = size["measurements"][r]
        actual = spec + (bias if r in CIRCUMFERENCE_REGIONS else 0.0)
        if unit_noise:
            actual = actual + rng.normal(0, 0.7, n)
        ease = actual - customers[r].values
        room = actual * product["stretch"] * STRETCH_COMFORT_FACTOR if r in CIRCUMFERENCE_REGIONS else 0.0
        off = customers["true_offset_upper" if r in UPPER_REGIONS else "true_offset_lower"].values
        lo = np.empty(n)
        hi = np.empty(n)
        for p in np.unique(prefs):
            mask = prefs == p
            lo[mask], hi[mask] = ease_window(group, r, p, 0.0, product["fit_type"],
                                             product["category"], product_design(product, r))
        if r not in ("sleeve", "inseam"):
            lo, hi = lo + off, hi + off
        tau = TAU["length"] if r in ("sleeve", "inseam") else TAU["shoulder"] if r == "shoulder" else TAU["circ"]
        w = REGION_WEIGHT[r]
        ps = 1 / (1 + np.exp(-((lo - (ease + room)) / tau)))
        pl = 1 / (1 + np.exp(-((ease - hi) / tau)))
        if r == "inseam":
            pl = pl * 0.35          # long hems are alterable in store
        log_not_small += np.log1p(-w * ps + 1e-9)
        log_not_large += np.log1p(-w * pl + 1e-9)
    p_small = 1 - np.exp(log_not_small)
    p_large = 1 - np.exp(log_not_large)
    tot = p_small + p_large
    scale = np.where(tot > 0.97, 0.97 / np.maximum(tot, 1e-9), 1.0)
    p_small, p_large = p_small * scale, p_large * scale
    return np.column_stack([p_small, 1 - p_small - p_large, p_large])


def sample_outcomes(probs: np.ndarray, rng) -> np.ndarray:
    u = rng.random(len(probs))
    return np.where(u < probs[:, 0], 0, np.where(u < probs[:, 0] + probs[:, 1], 1, 2))


def size_chart_choice(customers: pd.DataFrame, product: dict, rng=None, self_noise=3.0) -> np.ndarray:
    """Index of the size a shopper would pick from the product's size chart (primary measurement).

    AW-26 products carry the brand's own body chart per size (Pantaloons' real size chart);
    older demo products fall back to the generic grading."""
    cdef = CATEGORY_DEFS[product["category"]]
    primary = "waist" if cdef["group"] == "bottom" else "chest"
    own = customers[primary].values.astype(float)
    if rng is not None:
        own = own + rng.normal(0, self_noise, len(own))
    if all("chart" in s and primary in s["chart"] for s in product["sizes"]):
        grid = np.array([s["chart"][primary] for s in product["sizes"]])
    else:
        grid = np.array(SIZE_SYSTEMS[cdef["sizes"]][primary])
    return np.abs(own[:, None] - grid[None, :]).argmin(axis=1)


def eligible(customers: pd.DataFrame, product: dict) -> np.ndarray:
    """Shoppers whose primary measurement the product's size run covers (+- one grade step).

    Real shoppers don't buy a style that isn't made in their size; without this, ANSUR bodies
    beyond an Indian size run would be counted as misfits of every size."""
    cdef = CATEGORY_DEFS[product["category"]]
    primary = "waist" if cdef["group"] == "bottom" else "chest"
    if not all("chart" in s and primary in s["chart"] for s in product["sizes"]):
        return np.ones(len(customers), dtype=bool)
    grid = np.array([s["chart"][primary] for s in product["sizes"]])
    step = float(np.median(np.diff(grid))) if len(grid) > 1 else 5.0
    v = customers[primary].values
    return (v >= grid.min() - step) & (v <= grid.max() + step)


def _pool(customers: pd.DataFrame, product: dict) -> pd.DataFrame:
    pool = customers[customers.gender == product["gender"]]
    return pool[eligible(pool, product)]


def simulate_product_feedback(customers: pd.DataFrame, catalog: list[dict], rng, n_hist=300):
    """Historic self-selected purchases -> per-product fit-feedback rates (exposes brand bias)."""
    for p in catalog:
        if p.get("new_arrival"):
            p["fit_feedback"] = None
            continue
        pool = _pool(customers, p)
        hist = pool.sample(n=min(n_hist, len(pool)), random_state=int(rng.integers(1e9)))
        choice = size_chart_choice(hist, p, rng)
        outcomes = np.empty(len(hist), dtype=int)
        for i, s in enumerate(p["sizes"]):
            mask = choice == i
            if mask.any():
                outcomes[mask] = sample_outcomes(true_fit_probs(hist[mask], p, s, rng), rng)
        p["fit_feedback"] = {"n": int(len(hist)),
                             "too_small": round(float((outcomes == 0).mean()), 3),
                             "good": round(float((outcomes == 1).mean()), 3),
                             "too_large": round(float((outcomes == 2).mean()), 3)}
    return catalog


def self_selection_good_rate(customers: pd.DataFrame, catalog: list[dict], rng) -> float:
    """Good-fit rate when customers choose by size chart - compared to real-world ~0.71."""
    rates, n = [], 0
    for p in catalog:
        pool = _pool(customers, p)
        n += len(pool)
        choice = size_chart_choice(pool, p, rng)
        for i, s in enumerate(p["sizes"]):
            mask = choice == i
            if mask.any():
                rates.append(true_fit_probs(pool[mask], p, s, rng)[:, 1].sum())
    return float(np.sum(rates) / max(n, 1))


def build_training_rows(customers: pd.DataFrame, catalog: list[dict], rng, products_per_customer=12):
    """Every simulated customer 'tries' several products in every size; outcome sampled."""
    from .features import build_rows
    frames = []
    for p in catalog:
        pool = _pool(customers, p)
        if pool.empty:
            continue
        frac = min(1.0, products_per_customer / sum(1 for q in catalog if q["gender"] == p["gender"]))
        sub = pool.sample(frac=frac, random_state=int(rng.integers(1e9)))
        rows = build_rows(sub, p)
        probs = np.vstack([true_fit_probs(sub, p, s, rng) for s in p["sizes"]])
        rows["true_p_small"], rows["true_p_good"], rows["true_p_large"] = probs.T
        rows["label"] = sample_outcomes(probs, rng)
        rows["subject"] = np.tile(sub["subject"].values, len(p["sizes"]))
        frames.append(rows)
    return pd.concat(frames, ignore_index=True)


__all__ = ["make_customers", "true_fit_probs", "sample_outcomes", "size_chart_choice",
           "simulate_product_feedback", "self_selection_good_rate", "build_training_rows", "eligible", "SEED"]
