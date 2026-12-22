"""Model 1/5 - Body measurement estimation & calibration.

Maps what a camera can observe (silhouette breadths from the front view, depths from the
side view, landmark-derived lengths, user-entered height) to tape-measured body
dimensions, with 80% prediction intervals.

Trained on ANSUR II (6,068 tape-measured people). Because a photo of a clothed person is
noisy, training features are *simulated observations*: true breadths/depths plus clothing
thickness and multiplicative camera/pose noise. The model therefore learns to correct the
systematic bias of clothing and the ellipse-vs-real-cross-section error - this is the
"measurement calibration model" from the plan.

Three variants, chosen automatically from what the user supplied:
  photo_fs : front + side views (breadths + depths)  - best
  photo_f  : front view only (breadths)
  basic    : height (+ optional weight) only          - fallback / "skip photos"
"""
from __future__ import annotations

import json
from dataclasses import dataclass

import joblib
import numpy as np
import pandas as pd
from catboost import CatBoostRegressor

from ..config import MEASUREMENTS, MODELS_DIR, SEED

QUANTILES = (0.1, 0.5, 0.9)

# BMI range the training people cover well (ANSUR 1st-99th percentile per gender) and how each measurement grows
# with weight at a fixed height outside it (girth ~ sqrt(volume); the waist takes most of the gain, the shoulder
# frame little, lengths none)
BMI_RANGE = {"male": (19.5, 38.2), "female": (18.8, 34.8)}
GIRTH_EXP = {"chest": 0.45, "waist": 0.6, "hip": 0.45, "thigh": 0.45, "neck": 0.35, "shoulder": 0.12}

FRONT_FEATS = ["f_chest_w", "f_waist_w", "f_hip_w", "f_shoulder_w", "arm_len", "troch_h", "acromial_h"]
SIDE_FEATS = ["s_chest_d", "s_waist_d", "s_hip_d"]
BASE_FEATS = ["height", "weight", "is_male"]

VARIANT_FEATS = {
    "photo_fs": BASE_FEATS + FRONT_FEATS + SIDE_FEATS,
    "photo_f": BASE_FEATS + FRONT_FEATS,
    "basic": BASE_FEATS,
}

# Noise model for what the CV pipeline observes (sigma as fraction / additive cm).
NOISE = {
    "breadth_rel": 0.035, "depth_rel": 0.045, "length_rel": 0.025,
    "cloth_breadth_cm": (0.5, 3.0), "cloth_depth_cm": (0.5, 3.5),
}


def simulate_observations(df: pd.DataFrame, rng: np.random.Generator, noise_scale: float = 1.0) -> pd.DataFrame:
    """Turn ground-truth ANSUR rows into what the photo pipeline would measure."""
    n = len(df)
    s = noise_scale

    def rel(sig):
        return 1 + rng.normal(0, sig * s, n)

    cb = rng.uniform(*NOISE["cloth_breadth_cm"], n) * (s > 0)
    cd = rng.uniform(*NOISE["cloth_depth_cm"], n) * (s > 0)
    obs = pd.DataFrame(index=df.index)
    obs["height"] = df["height"] + rng.normal(0, 1.0 * s, n)          # self-reported height
    w = df["weight"] + rng.normal(0, 1.5 * s, n)
    obs["weight"] = np.where(rng.random(n) < 0.35, np.nan, w)          # weight is optional
    obs["is_male"] = (df["gender"] == "male").astype(int)
    obs["f_chest_w"] = (df["chest_breadth"] + cb) * rel(NOISE["breadth_rel"])
    obs["f_waist_w"] = (df["waist_breadth"] + cb) * rel(NOISE["breadth_rel"])
    obs["f_hip_w"] = (df["hip_breadth"] + cb) * rel(NOISE["breadth_rel"])
    obs["f_shoulder_w"] = (df["deltoid_breadth"] + cb * 0.6) * rel(NOISE["breadth_rel"])
    obs["s_chest_d"] = (df["chest_depth"] + cd) * rel(NOISE["depth_rel"])
    obs["s_waist_d"] = (df["waist_depth"] + cd) * rel(NOISE["depth_rel"])
    obs["s_hip_d"] = (df["hip_depth"] + cd) * rel(NOISE["depth_rel"])
    obs["arm_len"] = (df["arm_upper"] + df["arm_lower"]) * rel(NOISE["length_rel"])
    obs["troch_h"] = df["troch_height"] * rel(NOISE["length_rel"])
    obs["acromial_h"] = df["acromial_height"] * rel(NOISE["length_rel"])
    return obs


KNOWN_SIZE_SD = 3.5   # cm: how precisely "I usually wear M" pins down the primary measurement


def fuse_known_size(value, sigma, anchor, anchor_sd=KNOWN_SIZE_SD):
    """Precision-weighted fusion of a body estimate with the measurement implied by a usual size."""
    value, sigma, anchor = np.asarray(value, float), np.asarray(sigma, float), np.asarray(anchor, float)
    w1, w2 = 1 / np.maximum(sigma, 0.3) ** 2, 1 / anchor_sd ** 2
    fused = (value * w1 + anchor * w2) / (w1 + w2)
    return fused, np.sqrt(1 / (w1 + w2))


def ellipse_circumference(breadth, depth):
    """Ramanujan approximation - the naive geometric baseline."""
    a, b = np.asarray(breadth) / 2, np.asarray(depth) / 2
    h = ((a - b) ** 2) / ((a + b) ** 2)
    return np.pi * (a + b) * (1 + 3 * h / (10 + np.sqrt(4 - 3 * h)))


@dataclass
class BodyEstimate:
    variant: str
    values: dict          # measurement -> median (cm)
    low: dict             # measurement -> 10th pct
    high: dict            # measurement -> 90th pct
    confidence: dict      # measurement -> 0..1
    sigma: dict           # measurement -> approx std (cm), used by fit model MC

    def to_dict(self):
        return {m: {"value": round(self.values[m], 1), "low": round(self.low[m], 1),
                    "high": round(self.high[m], 1), "sigma": round(self.sigma[m], 2),
                    "confidence": round(self.confidence[m], 2)} for m in self.values} | {"_variant": self.variant}


class BodyMeasurementModel:
    def __init__(self):
        self.models: dict[str, dict[str, CatBoostRegressor]] = {}
        self.ref_width: dict[str, dict[str, float]] = {}   # typical interval width per variant/target
        self.scale: dict[str, dict[str, float]] = {}       # conformal interval scale per variant/target

    # ------------------------------------------------------------------ training
    def fit(self, ansur: pd.DataFrame, augment: int = 4, iterations: int = 700, verbose=False):
        rng = np.random.default_rng(SEED)
        # hold out 15% of people for split-conformal calibration of the 80% intervals
        cal_idx = rng.random(len(ansur)) < 0.15
        cal, ansur = ansur[cal_idx].reset_index(drop=True), ansur[~cal_idx].reset_index(drop=True)
        X = pd.concat([simulate_observations(ansur, rng) for _ in range(augment)])
        Y = pd.concat([ansur[MEASUREMENTS]] * augment)
        Xc = pd.concat([simulate_observations(cal, rng) for _ in range(3)])
        Yc = pd.concat([cal[MEASUREMENTS]] * 3)
        qstr = ",".join(str(q) for q in QUANTILES)
        for variant, feats in VARIANT_FEATS.items():
            self.models[variant] = {}
            self.ref_width[variant] = {}
            self.scale[variant] = {}
            for target in MEASUREMENTS:
                m = CatBoostRegressor(loss_function=f"MultiQuantile:alpha={qstr}", iterations=iterations,
                                      depth=6, learning_rate=0.06, random_seed=SEED, verbose=verbose,
                                      thread_count=-1)
                m.fit(X[feats], Y[target])
                self.models[variant][target] = m
                pc = m.predict(Xc[feats])
                y = Yc[target].values
                lo_r = np.maximum(pc[:, 1] - pc[:, 0], 1e-3)
                hi_r = np.maximum(pc[:, 2] - pc[:, 1], 1e-3)
                score = np.maximum((pc[:, 1] - y) / lo_r, (y - pc[:, 1]) / hi_r)
                k = float(np.quantile(score, 0.80 * (1 + 1 / len(y))))
                self.scale[variant][target] = max(k, 0.5)
                self.ref_width[variant][target] = float(np.median(pc[:, 2] - pc[:, 0]) * k)
        return self

    # ------------------------------------------------------------------ inference
    def predict_frame(self, obs: pd.DataFrame, variant: str) -> dict[str, np.ndarray]:
        feats = VARIANT_FEATS[variant]
        out = {}
        for t in MEASUREMENTS:
            p = self.models[variant][t].predict(obs[feats])
            k = self.scale.get(variant, {}).get(t, 1.0)
            lo = p[:, 1] - k * np.maximum(p[:, 1] - p[:, 0], 0)
            hi = p[:, 1] + k * np.maximum(p[:, 2] - p[:, 1], 0)
            out[t] = np.column_stack([lo, p[:, 1], hi])
        return out

    def estimate(self, obs: dict, variant: str | None = None, quality: float = 1.0) -> BodyEstimate:
        """obs: dict of observed features (missing keys -> NaN). quality in (0,1] widens intervals."""
        if variant is None:
            has_side = all(obs.get(k) is not None for k in SIDE_FEATS)
            has_front = all(obs.get(k) is not None for k in FRONT_FEATS[:4])
            variant = "photo_fs" if (has_side and has_front) else "photo_f" if has_front else "basic"
        feats = VARIANT_FEATS[variant]
        obs = dict(obs)
        # Height + weight only, outside the build range the training people cover (ANSUR thins out beyond the
        # 1st / 99th BMI percentile, and tree models just repeat their edge values there): predict at the edge
        # and scale out with body-volume laws, so a 150 kg and a 200 kg customer do not get the same body.
        ratio = 1.0
        if variant == "basic" and obs.get("weight") and obs.get("height"):
            h2 = (float(obs["height"]) / 100) ** 2
            lo_b, hi_b = BMI_RANGE["male" if obs.get("is_male") else "female"]
            bmi = float(obs["weight"]) / h2
            if bmi > hi_b or bmi < lo_b:
                w_edge = float(np.clip(bmi, lo_b, hi_b)) * h2
                ratio = float(obs["weight"]) / w_edge
                obs["weight"] = w_edge
        row = pd.DataFrame([{f: (np.nan if obs.get(f) is None else float(obs[f])) for f in feats}])
        values, low, high, conf, sigma = {}, {}, {}, {}, {}
        widen = 1.0 / max(quality, 0.35)
        for t in MEASUREMENTS:
            q10, q50, q90 = self.models[variant][t].predict(row)[0]
            k = self.scale.get(variant, {}).get(t, 1.0)
            q10, q90 = min(q10, q50), max(q90, q50)
            if ratio != 1.0:
                f = ratio ** GIRTH_EXP.get(t, 0.0)
                q10, q50, q90 = q10 * f, q50 * f, q90 * f
                k *= 1 + 2 * abs(np.log(ratio))                 # extrapolated: say so in the interval
            half = (q90 - q10) / 2 * k * widen
            values[t], low[t], high[t] = float(q50), float(q50 - half), float(q50 + half)
            sigma[t] = float(half / 1.2816)                # 80% interval -> std
            rel_width = (2 * half) / max(q50, 1)
            conf[t] = float(np.clip(1 - rel_width / 0.25, 0.05, 0.99))
        return BodyEstimate(variant, values, low, high, conf, sigma)

    def save(self, path=None):
        joblib.dump({"models": self.models, "ref_width": self.ref_width, "scale": self.scale}, path or MODELS_DIR / "body_model.joblib")

    @classmethod
    def load(cls, path=None):
        obj = cls()
        d = joblib.load(path or MODELS_DIR / "body_model.joblib")
        obj.models, obj.ref_width, obj.scale = d["models"], d["ref_width"], d.get("scale", {})
        return obj


def evaluate(model: BodyMeasurementModel, test: pd.DataFrame) -> dict:
    """MAE (cm), interval coverage, naive-geometry baseline, subgroup fairness."""
    rng = np.random.default_rng(SEED + 1)
    obs = simulate_observations(test, rng)
    report = {"n_test": int(len(test)), "variants": {}, "baseline_ellipse": {}, "fairness": {}}
    for variant in VARIANT_FEATS:
        preds = model.predict_frame(obs, variant)
        vr = {}
        for t in MEASUREMENTS:
            p = preds[t]
            err = np.abs(p[:, 1] - test[t].values)
            vr[t] = {"mae_cm": round(float(err.mean()), 2),
                     "mape_pct": round(float((err / test[t].values).mean() * 100), 2),
                     "p90_abs_err_cm": round(float(np.percentile(err, 90)), 2),
                     "coverage_80": round(float(((test[t].values >= p[:, 0]) & (test[t].values <= p[:, 2])).mean()), 3)}
        report["variants"][variant] = vr
        if variant == "photo_fs":
            for col in ("gender", "race_group"):
                grp = {}
                for g, idx in test.groupby(col).groups.items():
                    if len(idx) < 25:
                        continue
                    mask = test.index.isin(idx)
                    grp[str(g)] = {t: round(float(np.abs(preds[t][mask, 1] - test[t].values[mask]).mean()), 2)
                                   for t in ("chest", "waist", "hip")} | {"n": int(mask.sum())}
                report["fairness"][col] = grp
    for t, (b, d) in {"chest": ("f_chest_w", "s_chest_d"), "waist": ("f_waist_w", "s_waist_d"),
                      "hip": ("f_hip_w", "s_hip_d")}.items():
        est = ellipse_circumference(obs[b], obs[d])
        report["baseline_ellipse"][t] = round(float(np.abs(est - test[t].values).mean()), 2)
    return report


if __name__ == "__main__":
    print(json.dumps(VARIANT_FEATS, indent=1))
