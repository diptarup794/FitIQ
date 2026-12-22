"""Pantaloons AW-26 data -> FitIQ size charts, real garment catalogue and fit calibration.

Inputs (data/raw/AW-26 Meausrement required 1.xlsx):
  * "Garment measurements": one row per EAN (product x colour x size), garment specs in INCHES
    (full circumference): chest, waist, shoulder, hip, length / waist, hip, inseam, outseam.
  * "Body measurements": each brand's size chart, i.e. the body every size is designed for
    (inches): shoulder (across-shoulder), bust/chest, waist, hips, inseam, outseam.

Outputs (data/processed/):
  * aw26_products.json    - adult styles in FitIQ's product format (garment cm per size + the
                            brand's body chart per size), de-duplicated by garment spec;
  * fit_calibration.json  - Pantaloons house size charts (cm) + design ease by category and
                            fit type, used by fit_rules to centre the comfort windows;
  * reports/aw26_data_quality.json - what was cleaned, dropped and inferred.

Assumptions (the file has no fabric or fit-type columns), recorded on every product:
  * fit_type (slim / regular / relaxed / oversized) is inferred from how much room the garment
    has over its own size-chart body, relative to other styles in the same category;
  * fabric / stretch is inferred from category and room (a top smaller than the body it is
    made for must be a stretch knit).
No personal data is involved: rows are products and size charts only.
"""
from __future__ import annotations

import hashlib
import json
import re
from collections import Counter

import numpy as np
import pandas as pd

from .config import DATA_PROCESSED, DATA_RAW, REPORTS_DIR

IN = 2.54
GARMENT_FILE = DATA_RAW / "AW-26 Meausrement required 1.xlsx"
STANDARD_FILE = DATA_RAW / "AI_Standard_Body Measurement.xlsx"

# (World, AW-26 category) -> FitIQ category
CATEGORY_MAP = {
    ("MEN APPAREL", "Shirts"): "mens_shirt",
    ("MEN APPAREL", "T-Shirts"): "mens_tshirt",
    ("MEN APPAREL", "Kurtas"): "mens_kurta",
    ("MEN APPAREL", "Jeans"): "mens_jeans",
    ("MEN APPAREL", "Trousers"): "mens_chinos",
    ("WOMEN ETHNIC APPAREL", "Kurtas"): "womens_kurta",
    ("WOMEN WESTERN APPAREL", "Tops"): "womens_top",
    ("WOMEN ETHNIC APPAREL", "Tops"): "womens_top",
    ("WOMEN WESTERN APPAREL", "T-Shirts"): "womens_top",
    ("WOMEN WESTERN APPAREL", "Dresses"): "womens_dress",
    ("WOMEN ETHNIC APPAREL", "Dresses"): "womens_dress",
    ("WOMEN WESTERN APPAREL", "Jeans"): "womens_jeans",
}
CAT_INFO = {  # gender, group, chart kind, candidate fit regions (subset of fit_rules.CATEGORY_DEFS), noun
    "mens_shirt": ("male", "top_woven", "top", ["chest", "waist", "shoulder"], "Shirt"),
    "mens_tshirt": ("male", "top_knit", "top", ["chest", "shoulder"], "T-Shirt"),
    "mens_kurta": ("male", "top_woven", "top", ["chest", "shoulder"], "Kurta"),
    "mens_jeans": ("male", "bottom", "bottom", ["waist", "hip", "inseam"], "Jeans"),
    "mens_chinos": ("male", "bottom", "bottom", ["waist", "hip", "inseam"], "Trousers"),
    "womens_kurta": ("female", "top_woven", "top", ["chest", "waist", "hip", "shoulder"], "Kurta"),
    "womens_top": ("female", "top_knit", "top", ["chest", "waist", "shoulder"], "Top"),
    "womens_dress": ("female", "dress", "top", ["chest", "waist", "hip"], "Dress"),
    "womens_jeans": ("female", "bottom", "bottom", ["waist", "hip", "inseam"], "Jeans"),
}
PRIMARY_EASE = {"top": "chest", "bottom": "hip"}      # region used to infer fit type
PRIMARY_CHART = {"top": "chest", "bottom": "waist"}   # region a shopper picks a size by

LETTER_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL", "6XL"]
LABEL_FIX = {"XXL": "2XL", "XXXL": "3XL", "X2XL": "2XL"}
BRAND_DISPLAY = {"sf jeans": "SF Jeans", "7 alt": "7 Alt", "street 808": "Street 808",
                 "honey curvytude": "Honey Curvytude", "indus route": "Indus Route", "marigold lane": "Marigold Lane"}

# valid ranges in inches (adult); values outside are re-read as cm or treated as missing
VALID_IN = {"chest": (20, 70), "waist": (18, 70), "hip": (24, 75), "shoulder": (10, 30),
            "inseam": (20, 40), "length": (12, 65), "bust": (24, 70), "hips": (26, 75)}

FIT_QUANTILES = (0.20, 0.75, 0.93)   # <= q20 slim, <= q75 regular, <= q93 relaxed, else oversized

FABRICS_BY_CLASS = {  # fabric keys defined in catalog.FABRICS
    "mens_shirt": {"slim": "cotton_stretch", "default": "cotton_poplin"},
    "mens_kurta": {"default": "cotton_cambric"},
    "womens_kurta": {"slim": "viscose_elastane", "default": "rayon"},
    "mens_tshirt": {"slim": "rib_knit", "default": "cotton_jersey"},
    "mens_chinos": {"default": "cotton_twill"},
}
KNIT_LADDER = [("cotton_jersey", 0.12), ("rib_knit", 0.22), ("stretch_jersey", 0.35)]


def brand_key(b) -> str:
    return str(b).strip().lower()


def brand_display(b) -> str:
    k = brand_key(b)
    return BRAND_DISPLAY.get(k, str(b).strip().title())


def norm_label(s) -> str | None:
    s = str(s).strip().upper().replace(" ", "")
    s = LABEL_FIX.get(s, s)
    if s in LETTER_ORDER:
        return s
    if re.fullmatch(r"\d{2}", s):
        return s
    return None   # L/XL, S/M, FZ ... not usable for sizing


def label_order(s: str) -> float:
    return float(LETTER_ORDER.index(s)) if s in LETTER_ORDER else 100 + float(s)


def clean_inches(v, kind: str, log: Counter):
    """Return a value in INCHES or NaN; fixes rows typed in cm and blanks typed as 0."""
    if v is None or pd.isna(v):
        return np.nan
    v = float(v)
    lo, hi = VALID_IN[kind]
    if lo <= v <= hi:
        return v
    if v <= 1:
        log[f"{kind}: blank entered as 0"] += 1
        return np.nan
    if lo <= v / IN <= hi:
        log[f"{kind}: entered in cm, converted"] += 1
        return v / IN
    log[f"{kind}: out of range, dropped"] += 1
    return np.nan


def first_of(row, cols):
    for c in cols:
        if c in row and not pd.isna(row[c]):
            return row[c]
    return np.nan


# ------------------------------------------------------------------ body size charts
def load_body_charts(log: Counter) -> dict:
    """{(gender, kind): {brand_key: {label: {chest, waist, hip, shoulder_across, inseam} (cm)}}}"""
    b = pd.read_excel(GARMENT_FILE, sheet_name="Body measurements", dtype={"Size": str})
    b = b[b.Gender.isin(["Men", "Women"])]
    charts: dict = {}
    order = {"Topwear": 0, "Top+Bottom": 1, "Bottomwear": 0, "Innerwear": 2}
    for kind, cats in (("top", ["Topwear", "Top+Bottom"]), ("bottom", ["Bottomwear", "Top+Bottom"])):
        sub = b[b.Category.isin(cats)].copy()
        sub["_o"] = sub.Category.map(order)
        sub = sub.sort_values("_o", kind="stable")
        for _, r in sub.iterrows():
            lab = norm_label(r.Size)
            if lab is None:
                continue
            g = "male" if r.Gender == "Men" else "female"
            d = charts.setdefault((g, kind), {}).setdefault(brand_key(r.SubBrand), {})
            if lab in d:            # first (most specific) definition wins
                continue
            row = {"chest": clean_inches(r.Bust, "bust", log), "waist": clean_inches(r.Waist, "waist", log),
                   "hip": clean_inches(r.Hips, "hips", log), "shoulder_across": clean_inches(r.Shoulder, "shoulder", log),
                   "inseam": clean_inches(r["Inseam Length"], "inseam", log)}
            d[lab] = {k: (round(v * IN, 1) if not pd.isna(v) else None) for k, v in row.items()}
    return charts


def house_chart(charts: dict) -> dict:
    """Most common value across brands for every (gender, kind, label, measurement)."""
    out = {}
    for key, brands in charts.items():
        labels = sorted({lab for d in brands.values() for lab in d}, key=label_order)
        out[key] = {}
        for lab in labels:
            vals = {}
            for m in ("chest", "waist", "hip", "shoulder_across", "inseam"):
                xs = [d[lab][m] for d in brands.values() if lab in d and d[lab][m] is not None]
                if xs:
                    vals[m] = Counter(xs).most_common(1)[0][0]
            out[key][lab] = vals
    return out


def shoulder_offsets(house: dict) -> dict:
    """Across-shoulder (size chart) -> biacromial (ANSUR/FitIQ body model), per gender.

    For every chart size, find ANSUR people with that chest (+-3 cm); offset = chart
    across-shoulder minus their median biacromial breadth, averaged over sizes."""
    ansur = pd.read_pickle(DATA_PROCESSED / "ansur.pkl")
    out = {}
    for g in ("male", "female"):
        a = ansur[ansur.gender == g]
        diffs = []
        for lab, v in house[(g, "top")].items():
            if lab not in LETTER_ORDER or "chest" not in v or "shoulder_across" not in v:
                continue
            near = a[(a.chest - v["chest"]).abs() <= 3]
            if len(near) >= 30:
                diffs.append(v["shoulder_across"] - near.shoulder.median())
        out[g] = round(float(np.mean(diffs)), 2)
    return out


def chart_body(chart_row: dict, offset: float) -> dict:
    """Chart row -> body measurements comparable with FitIQ's body model."""
    out = {k: chart_row.get(k) for k in ("chest", "waist", "hip", "inseam")}
    if chart_row.get("shoulder_across") is not None:
        out["shoulder"] = round(chart_row["shoulder_across"] - offset, 1)
    return {k: v for k, v in out.items() if v is not None}


# ------------------------------------------------------------------ garments
def load_garments(log: Counter) -> pd.DataFrame:
    g = pd.read_excel(GARMENT_FILE, sheet_name="Garment measurements", dtype={"Size": str, "EAN": str})
    ren = {c: c.replace("Top wear (Garment)-", "T_").replace("Top Wear(Garment)-", "T2_")
           .replace("Top/Bottom Wear(Garment)-", "TB_").replace("Bottom Wear(Garment)-", "B2_")
           .replace("Bottom Wear (Garment)-", "B_") for c in g.columns}
    g = g.rename(columns=ren)
    log["rows_total"] = len(g)
    g = g[g.World != "KIDS APPAREL"]
    log["rows_adult"] = len(g)
    g["fitiq_category"] = [CATEGORY_MAP.get((w, c)) for w, c in zip(g.World, g.Category)]
    g = g[g.fitiq_category.notna()].copy()
    log["rows_in_fitiq_categories"] = len(g)
    g["label"] = g.Size.map(norm_label)
    log["rows_unusable_size_label"] = int(g.label.isna().sum())
    g = g[g.label.notna()]
    recs = []
    for _, r in g.iterrows():
        kind = CAT_INFO[r.fitiq_category][2]
        if kind == "top":
            raw = {"chest": r.get("T_Chest"), "waist": r.get("T_Waist"), "shoulder": r.get("T2_Shoulder"),
                   "hip": first_of(r, ["T_Hip", "T2_Hip", "TB_Hip"]), "length": r.get("T_Length")}
        else:
            raw = {"waist": r.get("B_Waist"), "hip": first_of(r, ["B_Hip", "B2_Hip", "TB_Hip"]),
                   "inseam": r.get("B_Inseam"), "length": r.get("B_Outseam")}
        rec = {"option": r["Option Name"], "brand": brand_display(r.Brand), "brand_key": brand_key(r.Brand),
               "category": r.fitiq_category, "aw26_category": r.Category, "world": r.World, "label": r.label,
               "ean": str(r.EAN), "image": r["1st Image Link"]}
        for k, v in raw.items():
            iv = clean_inches(v, k, log)
            rec[k] = round(iv * IN, 1) if not pd.isna(iv) else np.nan
        recs.append(rec)
    return pd.DataFrame(recs)


COLOUR_HEX = {"black": "#1f1f1f", "white": "#f2f2f2", "offwhite": "#ece6d6", "ecru": "#e8e0cc", "cream": "#efe6cf",
              "navy": "#26345a", "blue": "#4a6fa5", "indigo": "#2c3e66", "sky": "#8db8e0", "denim": "#4a6fa5",
              "grey": "#8a8d93", "gray": "#8a8d93", "charcoal": "#3d3f44", "silver": "#b8bcc2",
              "red": "#b5443e", "maroon": "#7a1f2b", "wine": "#6e1f35", "burgundy": "#6e1f35", "rust": "#b0532c",
              "pink": "#e58fae", "rose": "#d77a8f", "fuchsia": "#c2185b", "magenta": "#c2185b", "peach": "#f2b49a",
              "coral": "#e8735f", "orange": "#e07b39", "mustard": "#d4a017", "yellow": "#f3dc8a", "gold": "#c9a227",
              "green": "#2f7d4f", "olive": "#6b7a3a", "sage": "#9fb59a", "mint": "#a8d5c2", "teal": "#1f7a7a",
              "emerald": "#1d7a5b", "lime": "#a9c84b", "khaki": "#b9a27a", "beige": "#d8c8a8", "brown": "#7a5236",
              "tan": "#c09a6b", "camel": "#c19a6b", "stone": "#cfc6b4", "purple": "#6d4c8f", "lilac": "#b39ddb",
              "lavender": "#b9a7d9", "violet": "#7b5aa6", "mauve": "#b08ca0", "turquoise": "#3fb5b0", "aqua": "#5fc3c9",
              "terracotta": "#c0643e", "brick": "#a0442e", "plum": "#6a2c55", "multi": "#8b6fa8", "print": "#3e8e7e",
              "cloud": "#e9e6df", "egret": "#efebe1", "forest": "#2f4f3a", "coffee": "#6f4e37", "chicory": "#7a5c46",
              "omphalodes": "#a9c6e3", "dipper": "#3b4a6b", "stone": "#8fa9c9", "rinse": "#2c3e66", "ice": "#a9c3de",
              "cabernet": "#6e1f35", "cadmium": "#e3b72e", "capulet": "#6b7a3a", "chinois": "#2f6b4f", "jet": "#151515",
              "ecru": "#e8e0cc", "beige": "#d8c8a8", "night": "#2b2f3a", "windsurfer": "#7aa7c7", "flan": "#e9c98f"}


COLOUR_WORDS = set(COLOUR_HEX) | {
    "light", "dark", "deep", "pale", "bright", "medium", "mid", "ice", "rinse", "night", "forest", "cloud", "dancer",
    "jet", "egret", "chinois", "cadmium", "capulet", "vertiver", "vetiver", "horizon", "coffee", "chicory", "big", "dipper", "dress", "blues", "windsurfer", "burnt",
    "flan", "off", "bluish", "greenish", "pinkish", "dusty", "powder", "royal", "baby", "bottle", "sea", "sky", "ash",
    "snow", "milk", "ivory", "onyx", "ink", "smoke", "moss", "pine", "lemon", "berry", "cherry", "wine", "cabernet",
    "brick", "sand", "oat", "oatmeal", "taupe", "nude", "blush", "lilac", "orchid", "jade", "ocean", "steel", "slate",
    "graphite", "anthracite", "storm", "mist", "fog", "pearl", "frost", "dew", "rain", "tide", "wash", "acid", "vintage",
    "tinted", "raw", "tea", "rose", "salmon", "apricot", "melon", "sun", "sunset", "honey", "amber", "copper", "bronze",
    "chocolate", "mocha", "espresso", "walnut", "cedar", "hazel", "fawn", "biscuit", "toffee", "caramel", "butter",
    "vanilla", "candy", "bubble", "gum", "flamingo", "peony", "lotus", "iris", "omphalodes", "cobalt", "azure",
    "cerulean", "denim", "chambray", "petrol", "spruce", "fern", "leaf", "kiwi", "pista", "pistachio", "mint", "bean",
    "military", "army", "earth", "clay", "dune", "desert", "camo", "print", "printed", "check", "stripe", "striped",
    "and", "with", "multi", "colour", "color", "melange", "heather", "space", "neon", "pastel", "true", "classic"}


def pretty_colour(raw: str) -> str:
    """'CLOUDDANCER' -> 'Cloud Dancer' (greedy longest-match on colour words; else title case)."""
    w = raw.lower()
    out, i = [], 0
    while i < len(w):
        for j in range(len(w), i, -1):
            if w[i:j] in COLOUR_WORDS:
                out.append(w[i:j])
                i = j
                break
        else:
            return raw.title()
    return " ".join(x.capitalize() for x in out)


def colour_of(option: str) -> tuple[str, str | None]:
    m = re.match(r"^AW26[A-Z0-9]{7}\d{5}(.+)$", option)
    raw = (m.group(1) if m else option[-10:]).upper()
    hexv = None
    for k in sorted(COLOUR_HEX, key=len, reverse=True):
        if k.upper() in raw:
            hexv = COLOUR_HEX[k]
            break
    return pretty_colour(raw), hexv


def style_code(option: str) -> str:
    m = re.match(r"^(AW26[A-Z0-9]{7}\d{5})", option)
    return m.group(1) if m else option


def category_code(option: str) -> str:
    m = re.match(r"^AW26[A-Z0-9]{4}([A-Z0-9]{3})\d{5}", option)
    return m.group(1) if m else ""


def build_products(gar: pd.DataFrame, charts: dict, house: dict, offsets: dict, log: Counter):
    """Option-level rows -> one FitIQ product per unique garment spec (brand x category)."""
    products, seen = [], {}
    dropped = Counter()
    for option, d in gar.groupby("option", sort=True):
        cat = d.category.iloc[0]
        gender, group, kind, cand_regions, noun = CAT_INFO[cat]
        d = d.drop_duplicates("label").copy()
        d["_o"] = d.label.map(label_order)
        d = d.sort_values("_o")
        # regions = candidate regions present for >= 80% of sizes (primary region mandatory)
        regions = [r for r in cand_regions if d[r].notna().mean() >= 0.8]
        prim = PRIMARY_CHART[kind]
        if prim not in regions:
            dropped["no primary measurement"] += 1
            continue
        d = d.dropna(subset=regions)
        brand_chart = charts.get((gender, kind), {}).get(d.brand_key.iloc[0], {})
        hchart = house.get((gender, kind), {})
        sizes = []
        for _, r in d.iterrows():
            crow = brand_chart.get(r.label) or hchart.get(r.label)
            if not crow:
                dropped["size not in brand size chart"] += 1
                continue
            body = chart_body(crow, offsets[gender])
            if any(reg not in body for reg in regions):
                dropped["size chart lacks a fit region"] += 1
                continue
            meas = {reg: float(r[reg]) for reg in regions}
            if not pd.isna(r.length):
                meas["length"] = float(r.length)
            sizes.append({"label": r.label, "ean": r.ean, "measurements": meas,
                          "chart": {k: body[k] for k in body if k in regions or k == prim}})
        if len(sizes) < 3:
            dropped["fewer than 3 usable sizes"] += 1
            continue
        pv = [s["measurements"][prim] for s in sizes]
        if any(b < a - 0.5 for a, b in zip(pv, pv[1:])):
            dropped["sizes not increasing"] += 1
            continue
        for i, s in enumerate(sizes):
            s["index"] = i
        sig = (d.brand_key.iloc[0], cat, tuple((s["label"], tuple(sorted(s["measurements"].items()))) for s in sizes))
        if sig in seen:
            seen[sig]["n_colours"] += 1
            seen[sig]["colour_options"].append(option)
            continue
        colour, hexv = colour_of(option)
        p = {"id": option, "option": option, "style_code": style_code(option), "aw26_category": d.aw26_category.iloc[0],
             "aw26_category_code": category_code(option), "brand": d.brand.iloc[0], "category": cat,
             "gender": gender, "group": group, "regions": regions, "sizes": sizes, "colour": colour,
             "colour_hex": hexv, "image": d.image.iloc[0], "n_colours": 1, "colour_options": [option],
             "source": "AW-26"}
        seen[sig] = p
        products.append(p)
    log.update({f"dropped: {k}": v for k, v in dropped.items()})
    return products


def design_ease(p: dict) -> dict:
    out = {}
    for r in p["regions"]:
        v = [s["measurements"][r] - s["chart"][r] for s in p["sizes"] if r in s["chart"]]
        if v:
            out[r] = float(np.median(v))
    return out


def infer_fit_and_fabric(products: list[dict]) -> dict:
    """Fit type by room quantile within category; fabric/stretch by category and room."""
    from .catalog import FABRICS
    cal = {}
    by_cat: dict[str, list] = {}
    for p in products:
        p["design_ease"] = design_ease(p)
        by_cat.setdefault(p["category"], []).append(p)
    for cat, ps in by_cat.items():
        kind = CAT_INFO[cat][2]
        prim = PRIMARY_EASE[kind] if PRIMARY_EASE[kind] in ps[0]["regions"] else PRIMARY_CHART[kind]
        vals = np.array([p["design_ease"].get(prim, np.nan) for p in ps])
        q = np.nanquantile(vals, FIT_QUANTILES)
        for p, v in zip(ps, vals):
            # strict cuts so that ties at the typical room (common in graded blocks) count as regular
            p["fit_type"] = ("slim" if v < q[0] else "regular" if v <= q[1] else "relaxed" if v <= q[2] else "oversized")
            p["fit_type_inferred"] = True
            p["fabric"] = pick_fabric(p, FABRICS)
            p["stretch"] = FABRICS[p["fabric"]][0]
            p["fabric_inferred"] = True
        table = {}
        regions = sorted({r for p in ps for r in p["design_ease"]})
        for r in regions:
            table[r] = {}
            for ft in ("slim", "regular", "relaxed", "oversized"):
                xs = [p["design_ease"][r] for p in ps if p["fit_type"] == ft and r in p["design_ease"]]
                if xs:
                    table[r][ft] = round(float(np.median(xs)), 1)
            if "regular" not in table[r]:
                del table[r]
                continue
            # keep the slim < regular < relaxed < oversized order even for sparse buckets
            step = {"slim": -1, "relaxed": 1, "oversized": 2.5}
            for ft, k in step.items():
                if ft not in table[r]:
                    table[r][ft] = round(table[r]["regular"] + k * 3.0, 1)
        cal[cat] = {"design_ease": table, "fit_quantile_cuts_cm": [round(float(x), 1) for x in q], "primary_region": prim,
                    "n_products": len(ps),
                    "fit_type_counts": dict(Counter(p["fit_type"] for p in ps))}
    return cal


def pick_fabric(p: dict, fabrics: dict) -> str:
    cat, ft = p["category"], p["fit_type"]
    if cat in FABRICS_BY_CLASS:
        m = FABRICS_BY_CLASS[cat]
        return m.get(ft, m["default"])
    if cat in ("womens_jeans", "mens_jeans"):
        hip = p["design_ease"].get("hip", 5.0)
        if hip < 0:
            return "power_stretch_denim"
        return "rigid_denim" if ft in ("relaxed", "oversized") else "stretch_denim"
    # womens_top / womens_dress: a garment smaller than its own size-chart body must stretch
    chest_ease = p["design_ease"].get("chest", 5.0)
    if chest_ease >= 6:
        return "poly_crepe" if cat == "womens_dress" else "viscose_elastane"
    mid = p["sizes"][len(p["sizes"]) // 2]["measurements"]["chest"]
    need = max(0.0, (2.0 - chest_ease) / (0.35 * mid))
    for name, s in KNIT_LADDER:
        if s >= need:
            return name
    return KNIT_LADDER[-1][0]


def compare_standard_file(house: dict) -> dict:
    """Cross-check AW-26 men's chart with AI_Standard_Body Measurement.xlsx (cm block)."""
    if not STANDARD_FILE.exists():
        return {}
    s = pd.read_excel(STANDARD_FILE, header=None)
    rows = {str(r[0]).strip(): list(r[1:7]) for r in s.itertuples(index=False) if isinstance(r[0], str)}
    # the cm block is the second occurrence of each row name; take the last parsed values
    out = {}
    labels = ["XS", "S", "M", "L", "XL", "2XL"]
    names = {"Chest": "chest", "Fit to Waist": "waist", "Low Hip": "hip", "Across shoulder": "shoulder_across"}
    for nm, key in names.items():
        vals = rows.get(nm)
        if not vals:
            continue
        hv = [house[("male", "top")].get(lab, {}).get(key) for lab in labels]
        out[key] = {"standard_file_cm": [round(float(v), 1) for v in vals],
                    "aw26_house_cm": hv,
                    "max_abs_diff_cm": round(max(abs(float(a) - float(b)) for a, b in zip(vals, hv) if b is not None), 1)}
    return out


def new_arrival(pid: str, share=0.15) -> bool:
    return int(hashlib.sha256(pid.encode()).hexdigest()[:8], 16) / 0xFFFFFFFF < share


def brand_cuts(gar: pd.DataFrame, charts: dict) -> dict:
    """How roomy each brand cuts against its own size chart, relative to all brands in the same category (cm).

    For every garment: room = garment - the brand's chart body for that size; a brand's cut is its median room
    minus the category's median room, shrunk towards 0 for brands with few garments. Someone who wears size S in a
    brand that cuts +3 cm roomy is about 3 cm bigger than that brand's chart says for S.
    -> {"female_top": {"Honey": {"chest": 1.2, "n": 140}, ...}, ...}"""
    rows = []
    for _, r in gar.iterrows():
        g, _, kind = CAT_INFO[r.category][:3]
        ch = charts.get((g, kind), {}).get(r.brand_key, {}).get(r.label)
        if not ch:
            continue
        for m in (("chest", "waist") if kind == "top" else ("waist", "hip")):
            if not pd.isna(r[m]) and ch.get(m):
                rows.append((f"{g}_{kind}", r.brand, r.category, m, r[m] - ch[m]))
    if not rows:
        return {}
    d = pd.DataFrame(rows, columns=["key", "brand", "cat", "m", "room"])
    d["rel"] = d.room - d.groupby(["cat", "m"]).room.transform("median")
    out: dict = {}
    for (key, brand, m), x in d.groupby(["key", "brand", "m"]):
        n = len(x)
        v = float(np.clip(x.rel.median() * n / (n + 30), -6, 6))
        e = out.setdefault(key, {}).setdefault(brand, {"n": 0})
        e[m] = round(v, 1)
        e["n"] = max(e["n"], n)
    return out


def add_brand_cuts() -> dict:
    """Recompute brand cuts and store them in fit_calibration.json (no other output changes)."""
    log: Counter = Counter()
    cuts = brand_cuts(load_garments(log), load_body_charts(log))
    f = DATA_PROCESSED / "fit_calibration.json"
    cal = json.loads(f.read_text())
    cal["brand_cut_cm"] = cuts
    f.write_text(json.dumps(cal, indent=1))
    return cuts


def build() -> dict:
    log: Counter = Counter()
    charts = load_body_charts(log)
    house = house_chart(charts)
    offsets = shoulder_offsets(house)
    gar = load_garments(log)
    products = build_products(gar, charts, house, offsets, log)
    cal = infer_fit_and_fabric(products)
    for p in products:
        p["new_arrival"] = new_arrival(p["id"])
    size_charts = {f"{g}_{k}": {lab: {m: v for m, v in row.items()} for lab, row in d.items()}
                   for (g, k), d in house.items()}
    brand_charts = {f"{g}_{k}": {b: d for b, d in bd.items()} for (g, k), bd in charts.items()}
    calibration = {"source": GARMENT_FILE.name, "shoulder_offset_cm": offsets,
                   "house_size_charts": size_charts, "brand_size_charts": brand_charts, "categories": cal,
                   "brand_cut_cm": brand_cuts(gar, charts)}
    (DATA_PROCESSED / "fit_calibration.json").write_text(json.dumps(calibration, indent=1))
    (DATA_PROCESSED / "aw26_products.json").write_text(json.dumps(products, indent=1))
    quality = {
        "cleaning_log": dict(sorted(log.items())),
        "products": {"unique_garment_specs": len(products),
                     "colour_options_represented": int(sum(p["n_colours"] for p in products)),
                     "by_category": dict(Counter(p["category"] for p in products)),
                     "by_brand": dict(Counter(p["brand"] for p in products)),
                     "fit_type_inferred": dict(Counter(p["fit_type"] for p in products)),
                     "fabric_inferred": dict(Counter(p["fabric"] for p in products))},
        "shoulder_offset_cm (across-shoulder minus biacromial)": offsets,
        "men_chart_vs_AI_Standard_file": compare_standard_file(house),
        "design_ease_by_category_cm": {c: v["design_ease"] for c, v in cal.items()},
    }
    (REPORTS_DIR / "aw26_data_quality.json").write_text(json.dumps(quality, indent=2, default=float))
    return quality


if __name__ == "__main__":
    q = build()
    print(json.dumps({k: q[k] for k in ("cleaning_log", "products")}, indent=1))
