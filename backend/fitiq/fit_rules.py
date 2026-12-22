"""Physics-informed garment fit rules shared by the simulator, ML features and explanations.

Ease = garment measurement - body measurement (cm). Each garment group has a comfortable
ease window per body region for a *regular* fit preference; customer preference shifts it.
These windows are the cold-start prior. The ML model learns corrections on top of them
(brand/product deviations, stretch, personal offsets, measurement uncertainty).
"""
from __future__ import annotations

import json

CATEGORY_DEFS = {
    #  key              gender    group        regions used for fit                     size system
    "mens_shirt":    {"gender": "male", "group": "top_woven", "regions": ["chest", "waist", "shoulder", "sleeve"], "sizes": "m_top", "label": "Shirts"},
    "mens_tshirt":   {"gender": "male", "group": "top_knit", "regions": ["chest", "shoulder"], "sizes": "m_top", "label": "T-Shirts & Polos"},
    "mens_kurta":    {"gender": "male", "group": "top_woven", "regions": ["chest", "shoulder", "sleeve"], "sizes": "m_top", "label": "Kurtas"},
    "mens_jeans":    {"gender": "male", "group": "bottom", "regions": ["waist", "hip", "thigh", "inseam"], "sizes": "m_bottom", "label": "Jeans"},
    "mens_chinos":   {"gender": "male", "group": "bottom", "regions": ["waist", "hip", "thigh", "inseam"], "sizes": "m_bottom", "label": "Chinos & Trousers"},
    "womens_kurta":  {"gender": "female", "group": "top_woven", "regions": ["chest", "waist", "hip", "shoulder"], "sizes": "w_top", "label": "Kurtas"},
    "womens_top":    {"gender": "female", "group": "top_knit", "regions": ["chest", "waist", "shoulder"], "sizes": "w_top", "label": "Tops"},
    "womens_jeans":  {"gender": "female", "group": "bottom", "regions": ["waist", "hip", "thigh", "inseam"], "sizes": "w_bottom", "label": "Jeans"},
    "womens_dress":  {"gender": "female", "group": "dress", "regions": ["chest", "waist", "hip"], "sizes": "w_top", "label": "Dresses"},
}

# Body measurements each size is graded for (cm). Shoulder = biacromial (bone) breadth.
# Circumference grading derived from ANSUR II regressions on the primary measurement
# (chest for tops, waist for bottoms) - i.e. graded the way a brand grades from a body survey.
SIZE_SYSTEMS = {
    "m_top": {
        "labels": ["XS", "S", "M", "L", "XL", "2XL", "3XL"],
        "chest": [86, 91, 97, 103, 109, 115, 121], "waist": [71.5, 77, 84, 91, 97.5, 104.5, 111],
        "hip": [87.5, 91, 95.5, 100, 104, 108.5, 113],
        "shoulder": [38.5, 39.5, 40.5, 41.5, 42.5, 43.5, 44.5], "sleeve": [57.5, 58, 58.5, 59, 59.5, 60, 60.5],
    },
    "m_bottom": {
        "labels": ["28", "30", "32", "34", "36", "38", "40"],
        "waist": [74, 79, 84, 89, 94, 99, 104], "hip": [90, 93, 96, 99, 102, 105, 108],
        "thigh": [54, 56, 58, 60.5, 62.5, 64.5, 67],
    },
    "w_top": {
        "labels": ["XS", "S", "M", "L", "XL", "2XL", "3XL"],
        "chest": [80, 85, 90, 96, 102, 108, 114], "waist": [71, 76, 81.5, 87.5, 93.5, 99.5, 106],
        "hip": [92, 95.5, 99, 103, 107, 111, 115.5],
        "shoulder": [34, 35, 35.8, 36.5, 37.3, 38, 39], "sleeve": [52.5, 53, 53.5, 54, 54.5, 55, 55.5],
    },
    "w_bottom": {
        "labels": ["26", "28", "30", "32", "34", "36", "38"],
        "waist": [68, 73, 78, 83, 88, 93, 98], "hip": [91, 94, 97, 100, 103.5, 106.5, 109.5],
        "thigh": [54, 56, 58, 60.5, 62.5, 64.5, 66.5],
    },
}

# Design ease the garment is cut with, by garment fit type (cm, added to graded body size).
DESIGN_EASE = {
    "top_woven": {"chest": {"slim": 9, "regular": 13, "relaxed": 18, "oversized": 26},
                  "waist": {"slim": 8, "regular": 14, "relaxed": 20, "oversized": 28},
                  "hip": {"slim": 6, "regular": 10, "relaxed": 14, "oversized": 20},
                  "shoulder": {"slim": 3, "regular": 4.5, "relaxed": 5.5, "oversized": 9},
                  "sleeve": {"slim": 3, "regular": 3, "relaxed": 3.5, "oversized": 2}},
    "top_knit": {"chest": {"slim": 4, "regular": 8, "relaxed": 13, "oversized": 22},
                 "waist": {"slim": 4, "regular": 10, "relaxed": 16, "oversized": 24},
                 "hip": {"slim": 4, "regular": 8, "relaxed": 12, "oversized": 18},
                 "shoulder": {"slim": 2.5, "regular": 4, "relaxed": 5, "oversized": 9},
                 "sleeve": {"slim": 0, "regular": 0, "relaxed": 0, "oversized": 0}},
    "bottom": {"waist": {"slim": 1, "regular": 1.5, "relaxed": 2.5, "oversized": 3.5},
               "hip": {"slim": 4, "regular": 7, "relaxed": 10, "oversized": 14},
               "thigh": {"slim": 5, "regular": 8, "relaxed": 11, "oversized": 15}},
    "dress": {"chest": {"slim": 5, "regular": 7, "relaxed": 11, "oversized": 18},
              "waist": {"slim": 3, "regular": 5, "relaxed": 9, "oversized": 16},
              "hip": {"slim": 8, "regular": 12, "relaxed": 16, "oversized": 24}},
}

# Comfortable ease window (lo, hi) for a REGULAR-preference customer.
EASE_WINDOWS = {
    "top_woven": {"chest": (6, 19), "waist": (2, 32), "hip": (2, 26), "shoulder": (0.5, 8.5), "sleeve": (-2.5, 8)},
    "top_knit": {"chest": (1.5, 14), "waist": (-1, 32), "hip": (0, 28), "shoulder": (-0.5, 8), "sleeve": (-50, 50)},
    "bottom": {"waist": (-3.5, 5), "hip": (0, 12), "thigh": (0, 14), "inseam": (-13, 3)},
    "dress": {"chest": (2.5, 14), "waist": (0, 12), "hip": (2, 22)},
}

# How customer preference shifts the window (cm), by region class.
PREF_SHIFT = {
    "circ_top": {"slim": -3, "regular": 0, "relaxed": 4, "oversized": 10},
    "shoulder": {"slim": -1, "regular": 0, "relaxed": 1.5, "oversized": 5},
    "circ_bottom": {"slim": -1.5, "regular": 0, "relaxed": 2, "oversized": 3.5},
    "length": {"slim": 0, "regular": 0, "relaxed": 0, "oversized": 0},
}

CIRCUMFERENCE_REGIONS = {"chest", "waist", "hip", "thigh"}
ALL_REGIONS = ["chest", "waist", "hip", "shoulder", "sleeve", "thigh", "inseam"]
UPPER_REGIONS = {"chest", "shoulder", "sleeve"}

# Region importance when combining per-region fit into an overall verdict.
REGION_WEIGHT = {"chest": 1.0, "waist": 0.75, "hip": 0.85, "shoulder": 0.7, "sleeve": 0.3, "thigh": 0.55, "inseam": 0.3}

STRETCH_COMFORT_FACTOR = 0.35   # fraction of fabric stretch usable as comfortable extra room


def region_class(group: str, region: str) -> str:
    if region in ("sleeve", "inseam"):
        return "length"
    if region == "shoulder":
        return "shoulder"
    return "circ_bottom" if group == "bottom" else "circ_top"


DESIGN_ACCEPTANCE = 0.85   # how much of a garment's intended style (slim/oversized) the wearer accepts
PREFERENCE_WEIGHT = 0.6    # how strongly the wearer's own preference shifts the window


# --------------------------------------------------------------------------- Pantaloons AW-26 calibration
# Built by fitiq.aw26 from the AW-26 garment + body-measurement file. When present:
#   * SIZE_SYSTEMS take Pantaloons' house size chart (cm) instead of the ANSUR-derived grading
#     (sleeve / thigh are not in the chart and keep the ANSUR values);
#   * comfort windows are re-centred on the room Pantaloons designs into a REGULAR garment of
#     that category, and each product's own design room shifts its window.
CALIBRATION: dict = {}
CATEGORY_DESIGN: dict = {}
_SYS_KEYS = {"m_top": "male_top", "m_bottom": "male_bottom", "w_top": "female_top", "w_bottom": "female_bottom"}
_CHART_FIELDS = {"chest": "chest", "waist": "waist", "hip": "hip", "shoulder": "shoulder_across"}


def _load_calibration():
    from .config import DATA_PROCESSED
    f = DATA_PROCESSED / "fit_calibration.json"
    if not f.exists():
        return
    cal = json.loads(f.read_text())
    CALIBRATION.update(cal)
    for cat, v in cal.get("categories", {}).items():
        CATEGORY_DESIGN[cat] = v.get("design_ease", {})
    for key, ck in _SYS_KEYS.items():
        chart = cal.get("house_size_charts", {}).get(ck, {})
        sysd = SIZE_SYSTEMS[key]
        gender = "male" if key.startswith("m_") else "female"
        off = cal.get("shoulder_offset_cm", {}).get(gender, 0.0)
        for field, cfield in _CHART_FIELDS.items():
            if field not in sysd:
                continue
            for i, lab in enumerate(sysd["labels"]):
                v = (chart.get(lab) or {}).get(cfield)
                if v is not None:
                    sysd[field][i] = round(v - off, 1) if field == "shoulder" else v
        sysd["source"] = "Pantaloons AW-26 house size chart"


_load_calibration()


def _design_shift(group: str, region: str, fit_type: str, category: str | None, design: float | None) -> float:
    """How far this garment's intended room moves the comfort window (cm)."""
    de_group = DESIGN_EASE[group].get(region)
    cat_tab = CATEGORY_DESIGN.get(category or "", {}).get(region)
    if cat_tab:
        # re-centre on Pantaloons' regular room for this category, then accept most of this
        # product's own deviation from it (slim / oversized / ankle-length is intended, not a misfit)
        lo, hi = EASE_WINDOWS[group][region]
        ref = de_group["regular"] if de_group else (lo + hi) / 2
        own = design if design is not None else cat_tab.get(fit_type, cat_tab["regular"])
        return (cat_tab["regular"] - ref) + DESIGN_ACCEPTANCE * (own - cat_tab["regular"])
    if de_group:
        return DESIGN_ACCEPTANCE * (de_group[fit_type] - de_group["regular"])
    return 0.0


def ease_window(group: str, region: str, preference: str = "regular", personal_offset: float = 0.0,
                fit_type: str = "regular", category: str | None = None, design: float | None = None):
    """Comfortable ease window for this wearer in this garment.

    Centred on the garment's intended style (an oversized tee is *meant* to be loose),
    shifted by the wearer's general preference and their personal comfort offset.
    With AW-26 calibration the centre follows Pantaloons' own design room for the category
    and the product's measured room (`design`).
    """
    lo, hi = EASE_WINDOWS[group][region]
    shift = PREFERENCE_WEIGHT * PREF_SHIFT[region_class(group, region)][preference]
    shift += _design_shift(group, region, fit_type, category, design)
    if region not in ("sleeve", "inseam"):
        shift += personal_offset
    return lo + shift, hi + shift


def product_design(product: dict, region: str):
    return (product.get("design_ease") or {}).get(region)


# A-line / anarkali panels: below the bust the garment is cut to swing free, so its waist / hip
# measurement is flare, not room around the body. Thresholds sit well above the room any fitted or
# relaxed women's top, kurta or dress in AW-26 is cut with (<= 24 cm), and well below the A-line
# kurtas (30-58 cm). Men's shirts are excluded: their straight-cut waist room (25-37 cm) is ordinary.
FLARE_MIN = {"waist": 28.0, "hip": 35.0}


def is_flare(product: dict, region: str) -> bool:
    if product.get("gender") != "female" or product.get("group") == "bottom" or region not in FLARE_MIN:
        return False
    d = product_design(product, region)
    return d is not None and d >= FLARE_MIN[region]


def region_status(group: str, region: str, ease: float, stretch: float, garment: float,
                  preference: str = "regular", personal_offset: float = 0.0, fit_type: str = "regular",
                  category: str | None = None, design: float | None = None, flare: bool = False) -> dict:
    """Deterministic, explainable per-region verdict (used for explanations + rule baseline).
    flare=True: the zone is a flared panel - it can only fail by being too tight on the body."""
    lo, hi = ease_window(group, region, preference, personal_offset, fit_type, category, design)
    stretch_room = garment * stretch * STRETCH_COMFORT_FACTOR if region in CIRCUMFERENCE_REGIONS else 0.0
    eff = ease + stretch_room
    if flare:
        lo, hi = min(lo, 4.0), max(hi, ease + 1.0)
    if eff < lo:
        status = "tight" if region in CIRCUMFERENCE_REGIONS or region == "shoulder" else "short"
    elif ease > hi:
        status = "loose" if region in CIRCUMFERENCE_REGIONS or region == "shoulder" else "long"
    else:
        status = "good"
    mid = (lo + hi) / 2
    return {"region": region, "ease": round(ease, 1), "stretch_room": round(stretch_room, 1),
            "window": [round(lo, 1), round(hi, 1)], "status": status, "flare": flare,
            "position": round((ease + stretch_room / 2 - mid) / max((hi - lo) / 2, 1e-6), 2)}
