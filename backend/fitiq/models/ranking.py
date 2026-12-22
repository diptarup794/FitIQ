"""Model 3 - Size ranking & confidence-aware recommendation."""
from __future__ import annotations

import numpy as np

CONF_HIGH = 0.70
CONF_MED = 0.50
NO_FIT = 0.20   # below this best p_good, no size in the range is a real fit


def nearest_when_none_fit(probs: np.ndarray) -> tuple[int, str]:
    """When every size is unlikely to fit, argmax(p_good) is noise between near-zero values and can point the
    wrong way (a shopper above the range getting a *smaller* size). Pick the size where 'too small' gives way
    to 'too large' instead: the largest size if all are too small, the smallest if all are too large."""
    ps, pl = probs[:, 0], probs[:, 2]
    n = len(probs)
    cross = [i for i in range(n) if ps[i] <= pl[i]]
    if not cross:
        return n - 1, "runs_small"           # every size too small for this shopper
    if cross[0] == 0 and ps[0] < pl[0]:
        return 0, "runs_large"               # every size too large
    i = cross[0]
    if i == n - 1:
        return i, "runs_small"
    return i, "no_good_size"                 # falls between sizes / conflicting zones


def rank_sizes(labels: list[str], probs: np.ndarray, measurement_confidence: float = 1.0) -> dict:
    """probs: (n_sizes, 3) [too_small, good, too_large] in size order."""
    pg = probs[:, 1]
    best = int(np.argmax(pg))
    fit_warning = None
    if pg[best] < NO_FIT:
        best, fit_warning = nearest_when_none_fit(probs)
    ranked = sorted(range(len(labels)), key=lambda i: -pg[i])
    if fit_warning:
        ranked.remove(best); ranked.insert(0, best)
    # alternate: best neighbour if it is close
    alt = None
    neigh = [i for i in (best - 1, best + 1) if 0 <= i < len(labels)]
    if neigh and not fit_warning:
        j = max(neigh, key=lambda i: pg[i])
        if pg[j] >= pg[best] - 0.15 and pg[j] >= 0.25:
            alt = j
    margin = float(pg[best] - (pg[ranked[1]] if len(ranked) > 1 else 0))
    score = float(pg[best]) * (0.75 + 0.25 * measurement_confidence)
    level = "high" if score >= CONF_HIGH and margin >= 0.10 else "medium" if score >= CONF_MED else "low"
    ps, pl = probs[best, 0], probs[best, 2]
    if ps > 0.2 and ps > pl * 1.5:
        tendency = "snug"
    elif pl > 0.2 and pl > ps * 1.5:
        tendency = "roomy"
    else:
        tendency = "true_to_size"
    if fit_warning:
        level = "low"
        tendency = {"runs_small": "snug", "runs_large": "roomy"}.get(fit_warning, tendency)
    out = {
        "recommended": labels[best],
        "recommended_index": best,
        "p_good": round(float(pg[best]), 3),
        "confidence": level,
        "confidence_score": round(score, 3),
        "margin": round(margin, 3),
        "between_sizes": bool(alt is not None and abs(pg[alt] - pg[best]) < 0.08),
        "tendency": tendency,
        "alternate": None,
        "fit_warning": fit_warning,
        "sizes": [{"label": labels[i], "index": i, "p_too_small": round(float(probs[i, 0]), 3),
                   "p_good": round(float(probs[i, 1]), 3), "p_too_large": round(float(probs[i, 2]), 3),
                   "rank": ranked.index(i) + 1} for i in range(len(labels))],
    }
    if alt is not None:
        out["alternate"] = {"label": labels[alt], "p_good": round(float(pg[alt]), 3),
                            "reason": "size up for a more relaxed feel" if alt > best else "size down for a closer fit"}
    return out
