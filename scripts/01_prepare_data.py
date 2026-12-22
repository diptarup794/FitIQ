"""Step 1 - clean the public datasets into analysis-ready tables.

* ANSUR II (US Army anthropometric survey 2012, public domain): 6,068 people with
  tape-measured body dimensions -> body-measurement model + shopper simulator.
* RentTheRunway & ModCloth (McAuley lab, UCSD; Misra et al. RecSys 2018): real
  customer fit feedback (small / fit / large) -> real-outcome fit model.

PII handling: usernames, review text and review summaries are dropped; user ids are
salted-hashed. Nothing personally identifying is written to data/processed.
"""
import gzip
import hashlib
import json
import re
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from fitiq.config import DATA_RAW, DATA_PROCESSED  # noqa: E402

SALT = "fitiq-hackathon"


def hash_id(x) -> str:
    return hashlib.sha256(f"{SALT}:{x}".encode()).hexdigest()[:12]


# ----------------------------------------------------------------------------- ANSUR
def prepare_ansur() -> pd.DataFrame:
    frames = []
    for fname, gender in (("ansur_male.csv", "male"), ("ansur_female.csv", "female")):
        df = pd.read_csv(DATA_RAW / fname, encoding="latin-1")
        df.columns = [c.lower() for c in df.columns]
        df["gender"] = gender
        frames.append(df)
    a = pd.concat(frames, ignore_index=True)
    mm = {  # ANSUR field (mm) -> our name (cm)
        "stature": "height",
        "chestcircumference": "chest", "chestbreadth": "chest_breadth", "chestdepth": "chest_depth",
        "waistcircumference": "waist", "waistbreadth": "waist_breadth", "waistdepth": "waist_depth",
        "buttockcircumference": "hip", "hipbreadth": "hip_breadth", "buttockdepth": "hip_depth",
        "biacromialbreadth": "shoulder", "bideltoidbreadth": "deltoid_breadth",
        "sleeveoutseam": "sleeve", "crotchheight": "inseam",
        "neckcircumferencebase": "neck", "thighcircumference": "thigh",
        "acromialheight": "acromial_height", "waistheightomphalion": "waist_height",
        "chestheight": "chest_height", "buttockheight": "hip_height",
        "shoulderelbowlength": "upper_arm", "span": "span",
        "trochanterionheight": "troch_height", "acromionradialelength": "arm_upper",
        "radialestylionlength": "arm_lower",
    }
    out = pd.DataFrame({new: a[old] / 10.0 for old, new in mm.items()})
    out["weight"] = a["weightkg"] / 10.0
    out["gender"] = a["gender"]
    out["age"] = a["age"]
    out["race_group"] = a["dodrace"].map({1: "White", 2: "Black", 3: "Hispanic", 4: "Asian",
                                          5: "Native American", 6: "Pacific Islander", 8: "Other"}).fillna("Other")
    out = out.dropna().reset_index(drop=True)
    out["subject"] = np.arange(len(out))
    return out


# ----------------------------------------------------------------------------- RTR / ModCloth
def _height_cm(s):
    if not isinstance(s, str):
        return np.nan
    m = re.match(r"\s*(\d+)\s*(?:'|ft)\s*(\d+)?", s)
    if not m:
        return np.nan
    ft, inch = int(m.group(1)), int(m.group(2) or 0)
    return round((ft * 12 + inch) * 2.54, 1)


def _num(s):
    try:
        return float(re.sub(r"[^\d.]", "", str(s)))
    except ValueError:
        return np.nan


CUP_ORDER = {"aa": 0, "a": 1, "b": 2, "c": 3, "d": 4, "dd": 5, "d+": 5, "ddd/e": 6, "dddd/f": 7,
             "f": 7, "g": 8, "h": 9, "i": 10, "j": 11, "k": 12}


def _read_jsonl_gz(path):
    with gzip.open(path, "rt") as fh:
        for line in fh:
            yield json.loads(line)


def prepare_rtr() -> pd.DataFrame:
    rows = []
    for r in _read_jsonl_gz(DATA_RAW / "rtr.json.gz"):
        bust = str(r.get("bust size") or "")
        m = re.match(r"(\d+)([a-z+/]+)", bust)
        rows.append({
            "source": "rtr",
            "user": hash_id(r.get("user_id")),
            "item": "rtr_" + str(r.get("item_id")),
            "fit": {"fit": "good", "small": "too_small", "large": "too_large"}.get(r.get("fit")),
            "size": _num(r.get("size")),
            "height": _height_cm(r.get("height")),
            "weight": _num(r.get("weight")) * 0.4536 if r.get("weight") else np.nan,
            "bust_band": float(m.group(1)) if m else np.nan,
            "cup": CUP_ORDER.get(m.group(2), np.nan) if m else np.nan,
            "body_type": r.get("body type") or "unknown",
            "category": r.get("category") or "unknown",
            "occasion": r.get("rented for") or "unknown",
            "age": _num(r.get("age")),
            "rating": _num(r.get("rating")),
            "date": pd.to_datetime(r.get("review_date"), errors="coerce"),
        })
    df = pd.DataFrame(rows)
    df.loc[(df.age < 15) | (df.age > 90), "age"] = np.nan
    return df.dropna(subset=["fit", "size"])


def prepare_modcloth() -> pd.DataFrame:
    rows = []
    for r in _read_jsonl_gz(DATA_RAW / "modcloth.json.gz"):
        rows.append({
            "source": "modcloth",
            "user": hash_id(r.get("user_id")),           # user_name is deliberately NOT kept
            "item": "mc_" + str(r.get("item_id")),
            "fit": {"fit": "good", "small": "too_small", "large": "too_large"}.get(r.get("fit")),
            "size": _num(r.get("size")),
            "height": _height_cm(r.get("height")),
            "bust_band": _num(r.get("bra size")),
            "cup": CUP_ORDER.get(str(r.get("cup size") or "").lower(), np.nan),
            "waist_in": _num(r.get("waist")),
            "hips_in": _num(r.get("hips")),
            "length_fb": r.get("length") or "unknown",
            "category": r.get("category") or "unknown",
            "quality": _num(r.get("quality")),
        })
    df = pd.DataFrame(rows)
    return df.dropna(subset=["fit", "size"])


def main():
    ansur = prepare_ansur()
    ansur.to_pickle(DATA_PROCESSED / "ansur.pkl")
    print(f"ANSUR II: {len(ansur):,} subjects  ({(ansur.gender == 'male').sum():,} male / "
          f"{(ansur.gender == 'female').sum():,} female)")

    rtr = prepare_rtr()
    rtr.to_pickle(DATA_PROCESSED / "rtr.pkl")
    print(f"RentTheRunway: {len(rtr):,} fit outcomes, {rtr.user.nunique():,} users, "
          f"{rtr.item.nunique():,} items | {rtr.fit.value_counts(normalize=True).round(3).to_dict()}")

    mc = prepare_modcloth()
    mc.to_pickle(DATA_PROCESSED / "modcloth.pkl")
    print(f"ModCloth: {len(mc):,} fit outcomes, {mc.user.nunique():,} users, "
          f"{mc.item.nunique():,} items | {mc.fit.value_counts(normalize=True).round(3).to_dict()}")


if __name__ == "__main__":
    main()
