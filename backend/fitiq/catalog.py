"""Catalogue, stores and simulated inventory.

GARMENT DATA: products are real Pantaloons AW-26 styles (data/raw AW-26 measurement file):
brand, category, colour, image, EAN and per-size garment measurements are real; each size also
carries the brand's own body size chart. Fit type and fabric are NOT in that file and are
inferred (flagged `fit_type_inferred` / `fabric_inferred`). Prices are demo values and
inventory is SIMULATED, labelled as such everywhere it is shown.

The app shows 36 product slots (stable ids PF-xxx used by the demo, QR kit and tests), each
backed by a real AW-26 style; the models are trained on every usable adult AW-26 style.
"""
from __future__ import annotations

import json
import math

import numpy as np

from .config import DATA_PROCESSED, SEED
from .fit_rules import CATEGORY_DEFS, DESIGN_EASE, SIZE_SYSTEMS

FABRICS = {
    # name: (stretch fraction, composition, care)
    "cotton_oxford": (0.01, "100% cotton oxford", "Machine wash cold, iron medium"),
    "cotton_poplin": (0.01, "100% cotton poplin", "Machine wash cold, iron medium"),
    "cotton_stretch": (0.04, "97% cotton, 3% elastane", "Machine wash cold, do not tumble dry"),
    "linen_blend": (0.0, "55% linen, 45% cotton", "Gentle wash, may shrink up to 2%"),
    "cotton_jersey": (0.12, "100% cotton single jersey knit", "Machine wash cold, wash inside out"),
    "pique": (0.08, "100% cotton pique knit", "Machine wash cold"),
    "rigid_denim": (0.01, "100% cotton denim", "Wash inside out, cold"),
    "stretch_denim": (0.18, "98% cotton, 2% elastane denim", "Wash inside out, cold, do not tumble dry"),
    "power_stretch_denim": (0.28, "92% cotton, 6% polyester, 2% elastane", "Wash inside out, cold"),
    "cotton_twill": (0.03, "98% cotton, 2% elastane twill", "Machine wash cold"),
    "rayon": (0.01, "100% rayon", "Gentle hand wash, dry in shade"),
    "cotton_cambric": (0.0, "100% cotton cambric", "Gentle wash, dry in shade"),
    "viscose_elastane": (0.07, "95% viscose, 5% elastane", "Gentle wash"),
    "poly_crepe": (0.02, "100% polyester crepe", "Gentle wash, low iron"),
    "rib_knit": (0.22, "95% cotton, 5% elastane rib knit", "Machine wash cold"),
    "stretch_jersey": (0.35, "92% viscose, 8% elastane stretch jersey", "Gentle wash, dry flat"),
}

# Hidden "vanity sizing" deviation of each brand's real garments vs spec (cm on circumferences).
# The ML model is never told this - it must learn it from fit feedback.
BRAND_BIAS = {"Byford": 0.0, "Ajile": 1.8, "SF Jeans": -1.2, "Rangmanch": -2.2, "Akkriti": 0.6,
              "Honey": -0.8, "Annabelle": 1.0, "Pantaloons": 0.0, "Peregrine": 0.4, "People": -0.6,
              "7 Alt": 1.2, "Street 808": 1.5, "Indus Route": -0.4, "Marigold Lane": 0.5, "Dreamz": 0.8,
              "Honey Curvytude": -0.5}
# Demo slot brands that have no garments in the AW-26 file -> closest AW-26 brand
SLOT_BRAND_MAP = {"Byford": "Peregrine", "Pantaloons": "People"}
NOUN = {"mens_shirt": "Shirt", "mens_tshirt": "T-Shirt", "mens_kurta": "Kurta", "mens_jeans": "Jeans",
        "mens_chinos": "Trousers", "womens_kurta": "Kurta", "womens_top": "Top", "womens_dress": "Dress",
        "womens_jeans": "Jeans"}
FIT_LABEL = {"slim": "Slim Fit", "regular": "Regular Fit", "relaxed": "Relaxed Fit", "oversized": "Oversized"}

# (id, name, brand, category, fit_type, fabric, price, colour, colour_hex, tags, inseam, new_arrival)
PRODUCTS = [
    ("PF-MSH-001", "Slim Fit Oxford Shirt", "Byford", "mens_shirt", "slim", "cotton_oxford", 1799, "Sky Blue", "#8db8e0", ["formal", "office"], None, False),
    ("PF-MSH-002", "Regular Fit Oxford Shirt", "Byford", "mens_shirt", "regular", "cotton_oxford", 1699, "White", "#f2f2f2", ["formal", "office"], None, False),
    ("PF-MSH-003", "Stretch Slim Formal Shirt", "Byford", "mens_shirt", "slim", "cotton_stretch", 1999, "Navy", "#2b3a67", ["formal", "stretch"], None, False),
    ("PF-MSH-004", "Relaxed Linen Blend Shirt", "Byford", "mens_shirt", "relaxed", "linen_blend", 2299, "Sage", "#9fb59a", ["casual", "summer"], None, False),
    ("PF-MSH-005", "Checked Casual Shirt", "Pantaloons", "mens_shirt", "regular", "cotton_poplin", 1299, "Red Check", "#b5443e", ["casual"], None, False),
    ("PF-MSH-006", "Oversized Resort Shirt", "Ajile", "mens_shirt", "oversized", "rayon", 1499, "Tropical Print", "#3e8e7e", ["casual", "vacation"], None, True),
    ("PF-MTS-001", "Crew Neck Cotton Tee", "Ajile", "mens_tshirt", "regular", "cotton_jersey", 599, "Black", "#222222", ["casual", "basics"], None, False),
    ("PF-MTS-002", "Slim Fit Polo", "Byford", "mens_tshirt", "slim", "pique", 999, "Bottle Green", "#1f5c45", ["smart casual"], None, False),
    ("PF-MTS-003", "Oversized Graphic Tee", "Ajile", "mens_tshirt", "oversized", "cotton_jersey", 799, "Off White", "#ece6d6", ["streetwear"], None, False),
    ("PF-MTS-004", "Performance Training Tee", "Ajile", "mens_tshirt", "slim", "rib_knit", 899, "Charcoal", "#3d3f44", ["active"], None, False),
    ("PF-MKU-001", "Cotton Straight Kurta", "Rangmanch", "mens_kurta", "regular", "cotton_cambric", 1599, "Mustard", "#d4a017", ["ethnic", "festive"], None, False),
    ("PF-MKU-002", "Festive Silk-Look Kurta", "Rangmanch", "mens_kurta", "slim", "poly_crepe", 2499, "Maroon", "#7a1f2b", ["ethnic", "festive", "wedding"], None, False),
    ("PF-MJN-001", "Slim Tapered Stretch Jeans", "SF Jeans", "mens_jeans", "slim", "stretch_denim", 2199, "Mid Blue", "#4a6fa5", ["denim"], 79, False),
    ("PF-MJN-002", "Regular Straight Jeans", "SF Jeans", "mens_jeans", "regular", "rigid_denim", 1999, "Dark Indigo", "#26345a", ["denim"], 80, False),
    ("PF-MJN-003", "Relaxed Fit Jeans", "SF Jeans", "mens_jeans", "relaxed", "stretch_denim", 2099, "Light Wash", "#8fa9c9", ["denim"], 80, False),
    ("PF-MCH-001", "Slim Fit Stretch Chinos", "Byford", "mens_chinos", "slim", "cotton_twill", 1899, "Khaki", "#b9a27a", ["smart casual"], 78, False),
    ("PF-MCH-002", "Regular Formal Trousers", "Byford", "mens_chinos", "regular", "poly_crepe", 1999, "Charcoal", "#3b3b3b", ["formal", "office"], 80, False),
    ("PF-MCH-003", "Relaxed Pleated Trousers", "Pantaloons", "mens_chinos", "relaxed", "cotton_twill", 2199, "Stone", "#cfc6b4", ["smart casual"], 80, True),
    ("PF-WKU-001", "Straight Cotton Kurta", "Rangmanch", "womens_kurta", "regular", "cotton_cambric", 1299, "Indigo Print", "#3c4f8a", ["ethnic", "everyday"], None, False),
    ("PF-WKU-002", "A-Line Rayon Kurta", "Rangmanch", "womens_kurta", "relaxed", "rayon", 1199, "Coral", "#e8735f", ["ethnic", "everyday"], None, False),
    ("PF-WKU-003", "Fitted Festive Kurta", "Akkriti", "womens_kurta", "slim", "poly_crepe", 2299, "Emerald", "#1d7a5b", ["ethnic", "festive"], None, False),
    ("PF-WKU-004", "Anarkali Kurta", "Akkriti", "womens_kurta", "relaxed", "viscose_elastane", 2799, "Rani Pink", "#c2185b", ["ethnic", "festive", "wedding"], None, False),
    ("PF-WKU-005", "Straight Kurta with Pockets", "Akkriti", "womens_kurta", "regular", "rayon", 1499, "Olive", "#6b7a3a", ["ethnic", "office"], None, False),
    ("PF-WTP-001", "Ribbed Fitted Top", "Honey", "womens_top", "slim", "rib_knit", 799, "Lilac", "#b39ddb", ["casual"], None, False),
    ("PF-WTP-002", "Relaxed Boxy Tee", "Honey", "womens_top", "relaxed", "cotton_jersey", 699, "White", "#f4f4f4", ["casual", "basics"], None, False),
    ("PF-WTP-003", "Wrap Front Blouse", "Annabelle", "womens_top", "regular", "viscose_elastane", 1299, "Black", "#1f1f1f", ["office", "smart casual"], None, False),
    ("PF-WTP-004", "Oversized Shirt Top", "Honey", "womens_top", "oversized", "cotton_poplin", 1199, "Blue Stripe", "#7ea6d8", ["casual"], None, True),
    ("PF-WTP-005", "Puff Sleeve Top", "Annabelle", "womens_top", "regular", "poly_crepe", 999, "Butter Yellow", "#f3dc8a", ["casual", "party"], None, False),
    ("PF-WJN-001", "Skinny High Rise Jeans", "SF Jeans", "womens_jeans", "slim", "power_stretch_denim", 1999, "Mid Blue", "#5576a8", ["denim"], 74, False),
    ("PF-WJN-002", "Straight Fit Jeans", "SF Jeans", "womens_jeans", "regular", "stretch_denim", 1899, "Dark Blue", "#2c3e66", ["denim"], 76, False),
    ("PF-WJN-003", "Mom Fit Jeans", "Honey", "womens_jeans", "relaxed", "rigid_denim", 1799, "Light Blue", "#9db8d9", ["denim"], 72, False),
    ("PF-WJN-004", "Wide Leg Jeans", "Honey", "womens_jeans", "oversized", "rigid_denim", 2099, "Ecru", "#e8e0cc", ["denim"], 78, True),
    ("PF-WDR-001", "Fit & Flare Dress", "Annabelle", "womens_dress", "regular", "poly_crepe", 1999, "Navy Floral", "#34436e", ["party", "casual"], None, False),
    ("PF-WDR-002", "Bodycon Midi Dress", "Annabelle", "womens_dress", "slim", "rib_knit", 1699, "Black", "#151515", ["party"], None, False),
    ("PF-WDR-003", "Relaxed Shirt Dress", "Honey", "womens_dress", "relaxed", "cotton_poplin", 1799, "Mint", "#a8d5c2", ["casual", "office"], None, False),
    ("PF-WDR-004", "Tiered Maxi Dress", "Honey", "womens_dress", "oversized", "rayon", 2199, "Terracotta", "#c0643e", ["vacation"], None, False),
]

DESCRIPTIONS = {
    "slim": "Cut close to the body with tapered side seams for a sharp, tailored silhouette.",
    "regular": "Classic cut with comfortable room through the body - not too tight, not too loose.",
    "relaxed": "Generous, easy cut with extra room through the body for all-day comfort.",
    "oversized": "Deliberately roomy, drop-shoulder silhouette designed to be worn loose.",
}

STORES = [
    {"id": "ST-KOL-01", "name": "Pantaloons Salt Lake", "city": "Kolkata", "lat": 22.5867, "lon": 88.4171, "pickup": True},
    {"id": "ST-KOL-02", "name": "Pantaloons Park Street", "city": "Kolkata", "lat": 22.5530, "lon": 88.3520, "pickup": True},
    {"id": "ST-MUM-01", "name": "Pantaloons Lower Parel", "city": "Mumbai", "lat": 18.9937, "lon": 72.8262, "pickup": True},
    {"id": "ST-MUM-02", "name": "Pantaloons Andheri West", "city": "Mumbai", "lat": 19.1364, "lon": 72.8296, "pickup": True},
    {"id": "ST-BLR-01", "name": "Pantaloons Koramangala", "city": "Bengaluru", "lat": 12.9352, "lon": 77.6245, "pickup": True},
    {"id": "ST-DEL-01", "name": "Pantaloons Saket", "city": "Delhi", "lat": 28.5245, "lon": 77.2066, "pickup": True},
    {"id": "ST-HYD-01", "name": "Pantaloons Banjara Hills", "city": "Hyderabad", "lat": 17.4126, "lon": 78.4482, "pickup": True},
    {"id": "ST-PUN-01", "name": "Pantaloons Viman Nagar", "city": "Pune", "lat": 18.5679, "lon": 73.9143, "pickup": True},
]
ONLINE_WAREHOUSE = {"id": "WH-ONLINE", "name": "Pantaloons Online (pantaloons.com)", "city": "Online", "delivery_days": "2-4"}

CITY_COORDS = {"Kolkata": (22.5726, 88.3639), "Mumbai": (19.0760, 72.8777), "Bengaluru": (12.9716, 77.5946),
               "Delhi": (28.6139, 77.2090), "Hyderabad": (17.3850, 78.4867), "Pune": (18.5204, 73.8567)}


def build_size_specs(category: str, fit_type: str, inseam: float | None):
    """Generic graded specs (fallback when the AW-26 file is unavailable)."""
    cdef = CATEGORY_DEFS[category]
    sysd = SIZE_SYSTEMS[cdef["sizes"]]
    ease = DESIGN_EASE[cdef["group"]]
    sizes = []
    for i, label in enumerate(sysd["labels"]):
        meas = {}
        for region in cdef["regions"]:
            if region == "inseam":
                meas["inseam"] = float(inseam)
                continue
            meas[region] = round(sysd[region][i] + ease[region][fit_type], 1)
        sizes.append({"label": label, "index": i, "measurements": meas})
    return sizes


def _load_aw26() -> list[dict]:
    f = DATA_PROCESSED / "aw26_products.json"
    return json.loads(f.read_text()) if f.exists() else []


def _pick(cands: list[dict], brand: str, fit_type: str, used: set, used_colours: set = frozenset()):
    """Real AW-26 style for a demo slot: same category, prefer brand + fit, full size run, image."""
    cands = [c for c in cands if c["option"] not in used and c.get("image")]
    letters = lambda c: all(not s["label"].isdigit() for s in c["sizes"])  # noqa: E731
    want_letters = CATEGORY_DEFS[cands[0]["category"]]["group"] != "bottom" if cands else False
    # tops: prefer XS-2XL runs (what the demo + usual-size picker use); then full runs, popular styles
    pref = sorted(cands, key=lambda c: (want_letters and not letters(c), (c["category"], c["colour"]) in used_colours,
                                        -min(len(c["sizes"]), 6), -c["n_colours"], c["id"]))
    lab_ok = lambda c: not want_letters or letters(c)  # noqa: E731
    for cond in (lambda c: c["brand"] == brand and c["fit_type"] == fit_type and len(c["sizes"]) >= 5 and lab_ok(c),
                 lambda c: c["fit_type"] == fit_type and len(c["sizes"]) >= 5 and lab_ok(c),
                 lambda c: c["brand"] == brand and len(c["sizes"]) >= 5 and lab_ok(c),
                 lambda c: len(c["sizes"]) >= 5 and lab_ok(c),
                 lambda c: c["fit_type"] == fit_type and len(c["sizes"]) >= 5,
                 lambda c: len(c["sizes"]) >= 4,
                 lambda c: True):
        hit = next((c for c in pref if cond(c)), None)
        if hit:
            return hit
    return None


def _describe(p: dict, comp: str, care: str):
    p["fabric_composition"] = comp
    p["care"] = care
    p["description"] = (f"{p['short_name']} by {p['brand']} from the Pantaloons AW-26 range. "
                        f"{DESCRIPTIONS[p['fit_type']]} Fabric (assumed - not in the AW-26 measurement file): "
                        f"{comp.lower()}. Care: {care}.")


def build_catalog():
    """Full training catalogue (every usable AW-26 style); the 36 app slots are flagged `app`."""
    aw = _load_aw26()
    if not aw:
        return _legacy_catalog()
    by_cat: dict[str, list] = {}
    for p in aw:
        stretch, comp, care = FABRICS[p["fabric"]]
        p["stretch"] = stretch
        noun = "Polo" if p.get("aw26_category_code") == "PLO" else NOUN[p["category"]]
        p["short_name"] = f"{FIT_LABEL[p['fit_type']]} {noun}"
        p["name"] = f"{p['brand']} {p['short_name']}"
        p["category_label"] = CATEGORY_DEFS[p["category"]]["label"]
        p["_no_hex"] = not p.get("colour_hex")
        p["colour_hex"] = p.get("colour_hex") or "#8a8d93"
        p["tags"] = []
        p["price"] = None
        p["fit_feedback"] = None
        p["app"] = False
        p["eans"] = [s["ean"] for s in p["sizes"]]
        p["barcode"] = p["sizes"][len(p["sizes"]) // 2]["ean"]
        _describe(p, comp, care)
        by_cat.setdefault(p["category"], []).append(p)
    used: set = set()
    used_colours: set = set()
    for (pid, name, brand, cat, fit_type, fabric, price, colour, hexc, tags, inseam, new) in PRODUCTS:
        cands = by_cat.get(cat, [])
        want = SLOT_BRAND_MAP.get(brand, brand)
        if not any(c["brand"] == want for c in cands) and cands:
            want = max({c["brand"] for c in cands}, key=lambda b: sum(c["brand"] == b for c in cands))
        hit = _pick(cands, want, fit_type, used, used_colours)
        if hit is None:
            continue
        used.add(hit["option"])
        used_colours.add((hit["category"], hit["colour"]))
        hit["aw26_id"] = hit["option"]
        hit["id"] = pid
        hit["app"] = True
        hit["price"] = price
        hit["tags"] = tags
        hit["new_arrival"] = new
        if hit["_no_hex"]:
            hit["colour_hex"] = hexc
    for p in aw:
        p.pop("_no_hex", None)
        if p["price"] is None:
            p["price"] = 999
    return aw


def app_catalog(catalog: list[dict]) -> list[dict]:
    return [p for p in catalog if p.get("app")]


def _legacy_catalog():
    catalog = []
    for (pid, name, brand, cat, fit_type, fabric, price, colour, hexc, tags, inseam, new) in PRODUCTS:
        stretch, comp, care = FABRICS[fabric]
        cdef = CATEGORY_DEFS[cat]
        catalog.append({
            "id": pid, "name": f"{brand} {name}", "short_name": name, "brand": brand, "category": cat,
            "category_label": cdef["label"], "gender": cdef["gender"], "group": cdef["group"],
            "fit_type": fit_type, "fabric": fabric, "fabric_composition": comp, "stretch": stretch,
            "care": care, "price": price, "colour": colour, "colour_hex": hexc, "tags": tags,
            "new_arrival": new, "app": True,
            "description": f"{name} by {brand}. {DESCRIPTIONS[fit_type]} Made from {comp.lower()}. Care: {care}.",
            "regions": cdef["regions"],
            "sizes": build_size_specs(cat, fit_type, inseam),
            "fit_feedback": None,
        })
    return catalog


def build_inventory(catalog, demo_out_of_stock: list[tuple[str, str, str]] | None = None, seed=SEED):
    """SIMULATED stock: {product_id: {size: {location_id: qty}}}."""
    rng = np.random.default_rng(seed)
    inv = {}
    for p in catalog:
        inv[p["id"]] = {}
        for s in p["sizes"]:
            edge = s["index"] in (0, len(p["sizes"]) - 1)
            row = {}
            for st in STORES:
                lam = 1.2 if edge else 3.5
                row[st["id"]] = int(rng.poisson(lam)) if rng.random() > 0.12 else 0
            row[ONLINE_WAREHOUSE["id"]] = int(rng.poisson(6 if not edge else 2))
            inv[p["id"]][s["label"]] = row
    for pid, size, loc in (demo_out_of_stock or []):
        if pid in inv and size in inv[pid]:
            inv[pid][size][loc] = 0
    return inv


def haversine_km(a, b):
    lat1, lon1 = map(math.radians, a)
    lat2, lon2 = map(math.radians, b)
    d = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(d))


def save(catalog, inventory):
    (DATA_PROCESSED / "catalog.json").write_text(json.dumps(catalog, indent=1))
    (DATA_PROCESSED / "inventory.json").write_text(json.dumps(inventory, indent=1))


def ean13(body12: str) -> str:
    """Append the EAN-13 check digit."""
    total = sum(int(d) * (3 if i % 2 else 1) for i, d in enumerate(body12))
    return body12 + str((10 - total % 10) % 10)


def product_barcode(index: int) -> str:
    """DEMO barcodes: India GS1 prefix 890 + fictitious company code 7020 + 5-digit item number."""
    return ean13(f"8907020{index + 1:05d}")


def load_catalog():
    cat = json.loads((DATA_PROCESSED / "catalog.json").read_text())
    for i, p in enumerate(cat):
        p.setdefault("barcode", product_barcode(i))
    return cat


def load_inventory():
    return json.loads((DATA_PROCESSED / "inventory.json").read_text())
