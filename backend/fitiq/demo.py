"""Demo scenario builder: demo profiles + simulated inventory with deliberate stock gaps.

Story beats this enables (see DEMO_SCRIPT.md):
  * hero product's recommended size is OUT of stock at the shopper's nearest store but
    available at another store in the city and online -> Inventory Agent;
  * a second product's recommended size is out of stock everywhere -> Alternative Finder;
  * demo profiles have fixed codes for the store-associate lookup.
"""
from __future__ import annotations

import time

import numpy as np
import pandas as pd

from . import auth, store
from .catalog import ONLINE_WAREHOUSE, build_inventory, load_catalog, save
from .config import DATA_PROCESSED, SEED
from .models.body import BodyMeasurementModel, simulate_observations

DEMO_PROFILES = [
    {"id": "FIT-DEMO1", "nickname": "Demo shopper - menswear", "gender": "male", "height": 172.0, "weight": 74.0,
     "preference": "regular", "city": "Kolkata", "target": {"chest": 98, "waist": 86},
     "hero": "PF-MSH-001", "hero_oos_store": "ST-KOL-02", "hero_alt_store": "ST-KOL-01", "global_oos": "PF-MSH-003"},
    {"id": "FIT-DEMO2", "nickname": "Demo shopper - womenswear", "gender": "female", "height": 160.0, "weight": 58.0,
     "preference": "relaxed", "city": "Mumbai", "target": {"chest": 90, "waist": 78},
     "hero": "PF-WKU-001", "hero_oos_store": "ST-MUM-02", "hero_alt_store": "ST-MUM-01", "global_oos": "PF-WKU-003"},
    # consent demo: store access OFF
    {"id": "FIT-DEMO3", "nickname": "Demo shopper - store access off", "gender": "male", "height": 180.0, "weight": 82.0,
     "preference": "slim", "city": "Kolkata", "target": {"chest": 104, "waist": 90}, "store_access": False},
    # no photos: height/weight estimate only (wider ranges)
    {"id": "FIT-DEMO4", "nickname": "Demo shopper - no photos", "gender": "female", "height": 155.0, "weight": 52.0,
     "preference": "regular", "city": "Pune", "target": {"chest": 86, "waist": 72}, "basic_only": True},
]


def _demo_measurements(body_model, spec):
    ansur = pd.read_pickle(DATA_PROCESSED / "ansur.pkl")
    a = ansur[ansur.gender == spec["gender"]]
    d = ((a.height - spec["height"]) / 6) ** 2 + ((a.chest - spec["target"]["chest"]) / 4) ** 2 + \
        ((a.waist - spec["target"]["waist"]) / 4) ** 2
    row = a.loc[[d.idxmin()]]
    obs = simulate_observations(row, np.random.default_rng(SEED)).iloc[0].to_dict()
    obs["height"], obs["weight"] = spec["height"], spec["weight"]
    return body_model.estimate(obs, variant="photo_fs", quality=0.88)


def build_demo(engine=None) -> dict:
    catalog = load_catalog()
    inv = build_inventory(catalog)
    save(catalog, inv)
    from .services import Engine
    eng = engine or Engine()
    eng.inventory = inv
    store.init()
    auth.init()
    auth.clear_grants()
    out = {}
    for spec in DEMO_PROFILES:
        est = (eng.body.estimate({"height": spec["height"], "weight": spec["weight"], "is_male": int(spec["gender"] == "male")}, variant="basic")
               if spec.get("basic_only") else _demo_measurements(eng.body, spec))
        p = {"id": spec["id"], "created": time.time(), "nickname": spec["nickname"], "gender": spec["gender"],
             "height": spec["height"], "weight": spec["weight"], "preference": spec["preference"], "city": spec["city"],
             "consent": {"processing": True, "store_access": spec.get("store_access", True), "training": True, "retain_images": False},
             "measurements": {}, "capture": None, "offsets": {"upper": None, "lower": None},
             "feedback": [], "history": [], "usual_sizes": {}, "demo": True}
        eng._apply_estimate(p, est, {"variant": "basic", "views_used": [], "quality": None} if spec.get("basic_only") else
                            {"variant": "photo_fs", "quality": 0.88, "views_used": ["angle45", "back", "front", "side"],
                             "consistency": {"mean_pct_error": 3.1}, "n_good": 4, "n_total": 4})
        store.delete_profile(spec["id"])
        store.save_profile(p, "demo_profile_created", {})
        acct = next(a for a in auth.DEMO_CUSTOMERS if a["profile_id"] == spec["id"])
        auth.register_customer(spec["id"], acct["name"], acct["phone"])
        if "hero" not in spec:
            continue
        hero_rec = eng.recommend(p, spec["hero"], explain=False, with_risk=False)["recommended"]
        inv[spec["hero"]][hero_rec][spec["hero_oos_store"]] = 0
        inv[spec["hero"]][hero_rec][spec["hero_alt_store"]] = 2
        inv[spec["hero"]][hero_rec][ONLINE_WAREHOUSE["id"]] = 6
        oos_rec = eng.recommend(p, spec["global_oos"], explain=False, with_risk=False)["recommended"]
        for loc in inv[spec["global_oos"]][oos_rec]:
            inv[spec["global_oos"]][oos_rec][loc] = 0
        out[spec["id"]] = {"hero": spec["hero"], "hero_size": hero_rec, "global_oos": spec["global_oos"],
                           "global_oos_size": oos_rec}
    save(catalog, inv)
    eng.inventory = inv
    eng.feedback_overrides.clear()
    return out


if __name__ == "__main__":
    print(build_demo())
