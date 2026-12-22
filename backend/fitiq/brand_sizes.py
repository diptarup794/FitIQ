"""'I wear M in Honey tops, 32 in SF Jeans' -> body measurement anchors for a new customer.

Every Pantaloons sub-brand publishes the body each of its sizes is designed for (AW-26 "Body measurements"
sheet), and its garments show how roomy or snug the brand actually cuts against that chart (aw26.brand_cuts).
So a size a customer already wears in a brand pins down their body:

    body ~= brand chart(size) + brand cut + fit feel x one size step

with an uncertainty that is tight for the measurement people choose that size by (chest for tops, waist for
bottoms) and looser for the rest. The anchors are fused with the photo / height-weight estimate by precision
weighting (services.fused_from_usual_size), so they move the mannequin, the fit map and every recommendation.
"""
from __future__ import annotations

from .fit_rules import CALIBRATION, SIZE_SYSTEMS

OTHER = "Any other brand"
PARTS = ("top", "bottom")
FEELS = {"snug": 0.35, "right": 0.0, "roomy": -0.35}      # snug -> the body is at the top end of the size
# cm: how precisely a size in a brand pins down each measurement
ANCHOR_SD = {"top": {"chest": 3.0, "waist": 5.0, "hip": 5.5, "shoulder": 3.5},
             "bottom": {"waist": 3.0, "hip": 4.0}}
OTHER_SD = 3.5                                             # generic chart: brand unknown, cut unknown
GENERIC = {("male", "top"): "m_top", ("male", "bottom"): "m_bottom", ("female", "top"): "w_top", ("female", "bottom"): "w_bottom"}
LETTERS = ["XXS", "XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL", "6XL"]


def _order(lab: str) -> float:
    if lab in LETTERS:
        return LETTERS.index(lab)
    try:
        return 100 + float(lab)
    except ValueError:
        return 1000


def _display(key: str) -> str:
    from .aw26 import brand_display
    return brand_display(key)


def _charts(gender: str, part: str) -> dict:
    """{display brand: {label: {chest, waist, hip, shoulder_across, inseam} cm}}"""
    raw = CALIBRATION.get("brand_size_charts", {}).get(f"{gender}_{part}", {})
    return {_display(k): v for k, v in raw.items()}


def brand_options(gender: str) -> list[dict]:
    """Brands (with their size labels) a customer can pick from, plus the generic 'any other brand'."""
    out = []
    names = sorted(set(_charts(gender, "top")) | set(_charts(gender, "bottom")))
    for b in names:
        e = {"brand": b}
        for part in PARTS:
            labs = list(_charts(gender, part).get(b, {}))
            # letter sizes first for tops, numbers first for bottoms
            letters = sorted([l for l in labs if l in LETTERS], key=_order)
            nums = sorted([l for l in labs if l not in LETTERS], key=_order)
            e[part] = letters + nums if part == "top" else nums + letters
        out.append(e)
    out.append({"brand": OTHER, **{part: SIZE_SYSTEMS[GENERIC[(gender, part)]]["labels"] for part in PARTS}})
    return out


def _step(chart: dict, m: str, size: str) -> float:
    """Size-to-size grading of measurement m around this size (cm)."""
    labs = sorted([l for l in chart if chart[l].get(m) is not None and (l in LETTERS) == (size in LETTERS)], key=_order)
    vals = [chart[l][m] for l in labs]
    diffs = [abs(b - a) for a, b in zip(vals, vals[1:]) if abs(b - a) > 0.1]
    return sorted(diffs)[len(diffs) // 2] if diffs else 5.0


def anchors(gender: str, entry: dict) -> dict:
    """One 'brand / part / size / feel' entry -> {measurement: (value cm, sd cm)} (empty if unknown)."""
    brand, part, size = entry.get("brand"), entry.get("part"), entry.get("size")
    feel = FEELS.get(entry.get("feel") or "right", 0.0)
    if part not in PARTS or not size:
        return {}
    out = {}
    if brand == OTHER or not brand:
        sysd = SIZE_SYSTEMS[GENERIC[(gender, part)]]
        if size not in sysd["labels"]:
            return {}
        i = sysd["labels"].index(size)
        for m in (("chest", "waist", "hip") if part == "top" else ("waist", "hip")):
            if m not in sysd:
                continue
            vals = sysd[m]
            step = abs(vals[min(i + 1, len(vals) - 1)] - vals[max(i - 1, 0)]) / 2 or 5.0
            sd = OTHER_SD if m == ("chest" if part == "top" else "waist") else ANCHOR_SD[part].get(m, 5.0) + 1
            out[m] = (vals[i] + feel * step, sd)
        return out
    chart = _charts(gender, part).get(brand, {})
    row = chart.get(size)
    if not row:
        return {}
    cut = CALIBRATION.get("brand_cut_cm", {}).get(f"{gender}_{part}", {}).get(brand, {})
    for m, sd in ANCHOR_SD[part].items():
        if m == "shoulder":
            v = row.get("shoulder_across")
            if v is None:
                continue
            v = v - CALIBRATION.get("shoulder_offset_cm", {}).get(gender, 0.0)
            out[m] = (v + feel * _step(chart, "shoulder_across", size), sd)
            continue
        v = row.get(m)
        if v is None:
            continue
        out[m] = (v + cut.get(m, 0.0) + feel * _step(chart, m, size), sd)
    return out


def entries_of(p: dict) -> list[dict]:
    """The customer's brand sizes, plus the older single 'usual size' per part as an any-brand entry."""
    out = [e for e in (p.get("brand_sizes") or []) if e.get("part") in PARTS and e.get("size")]
    have = {e["part"] for e in out}
    for part, size in (p.get("usual_sizes") or {}).items():
        if part in PARTS and size and part not in have:
            out.append({"brand": OTHER, "part": part, "size": size})
    return out


def clean(entries: list, gender: str) -> list[dict]:
    """Validate customer input against the brands / sizes we know (max 8 entries)."""
    opts = {o["brand"]: o for o in brand_options(gender)}
    out = []
    for e in entries or []:
        b, part, size = (e or {}).get("brand"), (e or {}).get("part"), str((e or {}).get("size") or "")
        if b in opts and part in PARTS and size in opts[b][part]:
            feel = e.get("feel") if e.get("feel") in FEELS else "right"
            if not any(x["brand"] == b and x["part"] == part for x in out):
                out.append({"brand": b, "part": part, "size": size, "feel": feel})
    return out[:8]
