"""Business services: profiles, recommendations, explanations, inventory, alternatives, feedback.

Every number shown to a customer (measurements, probabilities, stock) comes from here -
the agent layer only orchestrates and phrases these structured outputs.
"""
from __future__ import annotations

import math
import copy
import time

import numpy as np
import pandas as pd

from . import store
from .catalog import CITY_COORDS, ONLINE_WAREHOUSE, STORES, haversine_km, load_catalog, load_inventory
from .config import FIT_PREFERENCES, MEASUREMENT_LABELS, MEASUREMENTS
from .fit_rules import CATEGORY_DEFS, SIZE_SYSTEMS, UPPER_REGIONS, is_flare, product_design, region_status
from .models.body import BodyMeasurementModel, fuse_known_size
from .models.simulator import USUAL_SIZE_GRID
from .models.features import build_rows
from .models.fit_model import FitModel, rules_proba
from .models.ranking import rank_sizes

# standard size-M forms (Indian size charts: women's M bust 89-94, waist 69-74, hip 94-99 cm; men's M chest
# 96-101, waist 81-86 cm; heights near Indian adult averages). Used for garments of the other gender.
STANDARD_BODY = {
    "female": {"height": 160.0, "label": "bust 91 \u00b7 waist 72 \u00b7 hip 97 cm, 160 cm tall",
               "m": {"chest": 91.0, "waist": 72.0, "hip": 97.0, "shoulder": 36.5, "sleeve": 55.0, "inseam": 73.0,
                     "neck": 33.0, "thigh": 55.0}},
    "male": {"height": 172.0, "label": "chest 98 \u00b7 waist 84 \u00b7 hip 97 cm, 172 cm tall",
             "m": {"chest": 98.0, "waist": 84.0, "hip": 97.0, "shoulder": 40.5, "sleeve": 60.0, "inseam": 79.0,
                   "neck": 38.5, "thigh": 55.0}},
}
from .models.return_risk import ReturnRiskModel, order_features

PRIOR_SD = 1.5            # matches simulator PERSONAL_SD
USER_ENTERED_SIGMA = 1.0  # cm, for a tape-measured value typed by the customer


# Garment production tolerance (cm) added to the body-estimate uncertainty when judging a zone.
GARMENT_TOL = 1.0
BORDERLINE_P = 0.25


def _phi(z: float) -> float:
    return 0.5 * (1 + math.erf(z / math.sqrt(2)))


def borderline(st: dict, body_sigma: float) -> dict:
    """Chance a zone is really outside its comfort range, given the uncertainty in the body estimate.
    A zone can be 'good' at the point estimate yet sit right on the tight/loose edge - flag those."""
    sd = math.hypot(body_sigma, GARMENT_TOL)
    lo, hi = st["window"]
    eff = st["ease"] + st["stretch_room"]
    p_tight = _phi((lo - eff) / sd)
    p_loose = 0.0 if st.get("flare") else 1 - _phi((hi - st["ease"]) / sd)
    display = st["status"]
    if display == "good":
        if p_tight >= BORDERLINE_P and p_tight >= p_loose:
            display = "snug"
        elif p_loose >= BORDERLINE_P:
            display = "roomy"
    return {"p_tight": round(p_tight, 3), "p_loose": round(p_loose, 3), "display": display}


def why_not(labels, rank, regions_by_size, best) -> list[dict]:
    """Explain the neighbouring sizes: why the next size down / up was not picked."""
    out = []
    sizes = rank["sizes"]
    rec = sizes[best]
    for j, side in ((best - 1, "small"), (best + 1, "large")):
        if j < 0 or j >= len(labels):
            continue
        s, regs = sizes[j], regions_by_size[j]
        if not regs:
            continue
        key = "p_too_small" if side == "small" else "p_too_large"
        pk = "p_tight" if side == "small" else "p_loose"
        z = max(regs, key=lambda r: r[pk])
        word = "tight" if side == "small" else "loose"
        all_ok = all(r["status"] == "good" for r in regs)
        room = z["ease"] + (z["stretch_room"] if side == "small" else 0)
        edge = z["window"][0] if side == "small" else z["window"][1]
        tail = (f" Overall, {s['label']} has a {round(s[key] * 100)}% chance of being too {side} vs {round(rec[key] * 100)}% for "
                f"{rec['label']}, and fits well {round(s['p_good'] * 100)}% vs {round(rec['p_good'] * 100)}%.")
        if all_ok and z[pk] < 0.15:
            text = (f"{s['label']} also keeps every zone within its comfort range and is a close alternative; "
                    f"{rec['label']} sits nearer the middle of the ranges." + tail)
        else:
            lead = (f"Every zone of {s['label']} is within its comfort range at your estimated measurements, but "
                    if all_ok else f"In {s['label']}, ")
            text = (f"{lead}{z['label'].lower()} would be {room_txt(room, z['region'])}"
                    f"{' even with stretch' if side == 'small' and z['stretch_room'] > 0.2 else ''}, close to the {word} limit "
                    f"({room_txt(edge, z['region'])}). Your {z['label'].lower()} estimate is {z['body']:.0f} ± {z['body_sigma']:.0f} cm, so there is a "
                    f"{round(z[pk] * 100)}% chance it feels {word} there." + tail)
        out.append({"size": s["label"], "side": side, "all_zones_in_range": all_ok, "zone": z["region"],
                    "p_zone": z[pk], "text": text})
    return out



def _n(x: float) -> str:
    v = abs(x)
    return "0" if v < 0.5 else f"{v:.0f}"


LENGTH_REGIONS = {"inseam", "length", "sleeve"}


def room_txt(ease: float, region: str | None = None) -> str:
    """Room = garment - body. Negative room is a stretch fit: the garment is smaller and the fabric gives.
    For lengths (inseam, sleeve) it reads as shorter / longer."""
    if region in LENGTH_REGIONS:
        return f"{_n(ease)} cm shorter" if ease < -0.5 else f"{_n(ease)} cm longer" if ease > 0.5 else "the right length"
    return f"{_n(ease)} cm smaller than you" if ease < -0.5 else f"+{_n(ease)} cm room"


def range_txt(lo: float, hi: float) -> str:
    if hi <= 0.5:
        return f"{_n(hi)} to {_n(lo)} cm smaller than you"
    if lo >= -0.5:
        return f"{_n(lo)} to {_n(hi)} cm of room"
    return f"{_n(lo)} cm smaller to {_n(hi)} cm of room"


class Engine:
    def __init__(self):
        self.body = BodyMeasurementModel.load()
        try:
            self.fit = FitModel.load()
            self.fit_ok = True
        except Exception:
            self.fit, self.fit_ok = None, False
        try:
            self.rr = ReturnRiskModel.load()
        except Exception:
            self.rr = None
        self.catalog = load_catalog()
        self._vision = {}
        self.by_id = {p["id"]: p for p in self.catalog}
        self.inventory = load_inventory()
        self.stores = {s["id"]: s for s in STORES}
        self.feedback_overrides: dict[str, dict] = {}

    # ------------------------------------------------------------------ profiles
    def new_profile(self, gender, height, weight=None, preference="regular", city="Kolkata", nickname=None,
                    consent=None) -> dict:
        consent = consent or {}
        if not consent.get("processing"):
            raise ValueError("Explicit consent to process body measurements is required.")
        p = {"id": store.new_code(), "created": time.time(), "nickname": (nickname or "Guest")[:40],
             "gender": gender, "height": float(height), "weight": float(weight) if weight else None,
             "preference": preference if preference in FIT_PREFERENCES else "regular", "city": city,
             "consent": {"processing": True, "store_access": bool(consent.get("store_access", True)),
                         "training": bool(consent.get("training", False)), "retain_images": False},
             "measurements": {}, "capture": None, "offsets": {"upper": None, "lower": None},
             "feedback": [], "known_sizes": []}
        self.estimate_basic(p, save=False)
        store.save_profile(p, "profile_created", {"consent": p["consent"]})
        return p

    def estimate_basic(self, p, save=True):
        est = self.body.estimate({"height": p["height"], "weight": p.get("weight"),
                                  "is_male": int(p["gender"] == "male")}, variant="basic")
        self._apply_estimate(p, est, {"variant": "basic", "views_used": [], "quality": None})
        if save:
            store.save_profile(p, "measurements_estimated", {"variant": "basic"})
        return p

    def estimate_from_photos(self, p, obs: dict, quality: float, info: dict):
        obs = dict(obs)
        obs.update({"height": p["height"], "weight": p.get("weight"), "is_male": int(p["gender"] == "male")})
        est = self.body.estimate(obs, quality=max(quality, 0.35))
        self._apply_estimate(p, est, {"variant": est.variant, "quality": round(quality, 2), **info})
        store.save_profile(p, "measurements_estimated", {"variant": est.variant, "views": info.get("views_used")})
        return p

    def _apply_estimate(self, p, est, capture):
        d = est.to_dict()
        d.pop("_variant", None)
        for m, v in d.items():
            prev = p["measurements"].get(m)
            if prev and prev.get("source") == "user":
                continue           # never overwrite a customer-confirmed value
            p["measurements"][m] = v | {"source": "photo" if capture["variant"] != "basic" else "estimate"}
        p["capture"] = capture

    def correct_measurements(self, p, corrections: dict):
        changed = {}
        for m, val in corrections.items():
            if m not in MEASUREMENTS or val is None:
                continue
            val = float(val)
            cur = p["measurements"].get(m, {})
            lo, hi = cur.get("low", val - 30), cur.get("high", val + 30)
            p["measurements"][m] = {"value": round(val, 1), "low": round(val - 1.3, 1), "high": round(val + 1.3, 1),
                                    "sigma": USER_ENTERED_SIGMA, "confidence": 0.95, "source": "user",
                                    "previous": cur.get("value")}
            changed[m] = {"from": cur.get("value"), "to": val,
                          "outside_estimate_range": bool(val < lo - 3 or val > hi + 3)}
        store.save_profile(p, "measurements_corrected", changed)
        return changed

    def fused_from_usual_size(self, p) -> dict:
        """Sizes the customer already wears ('M in Honey tops', '32 in SF Jeans', or just 'usually M') ->
        precision-weighted fusion with the photo / height-weight estimate, measurement by measurement."""
        from . import brand_sizes
        entries = brand_sizes.entries_of(p)
        if not entries:
            return {}
        per_part = {part: sum(1 for e in entries if e["part"] == part) for part in brand_sizes.PARTS}
        acc: dict = {}
        for e in entries:
            # several brands for one part reflect the same person's taste: their errors are shared, so each one
            # counts a little less than an independent measurement would
            k = per_part[e["part"]] ** 0.35
            for m, (anchor, sd) in brand_sizes.anchors(p["gender"], e).items():
                acc.setdefault(m, []).append((anchor, sd * k))
        out = {}
        for m, anchors in acc.items():
            mm = p["measurements"].get(m)
            if not mm or mm.get("source") == "user":
                continue
            v, s = mm["value"], mm["sigma"]
            for anchor, sd in anchors:
                v, s = fuse_known_size(v, s, anchor, sd)
            out[m] = (float(v), float(s))
        return out

    def measurement_confidence(self, p) -> float:
        c = [p["measurements"][m]["confidence"] for m in ("chest", "waist", "hip") if m in p["measurements"]]
        return float(np.mean(c)) if c else 0.5

    def _customer_frame(self, p) -> pd.DataFrame:
        row = {"gender": p["gender"], "preference": p.get("preference", "regular"),
               "capture_mode": (p.get("capture") or {}).get("variant", "basic"), "subject": 0}
        user_count = sum(1 for m in p["measurements"].values() if m.get("source") == "user")
        if user_count >= 3:
            row["capture_mode"] = "photo_fs"
        for m in MEASUREMENTS:
            mm = p["measurements"].get(m)
            row[f"est_{m}"] = mm["value"] if mm else np.nan
            row[f"sig_{m}"] = mm["sigma"] if mm else 4.0
        for m, (val, sig) in self.fused_from_usual_size(p).items():
            row[f"est_{m}"], row[f"sig_{m}"] = val, sig
        for k in ("upper", "lower"):
            o = (p.get("offsets") or {}).get(k)
            row[f"offset_{k}"] = o["mean"] if o else np.nan
        return pd.DataFrame([row])

    # ------------------------------------------------------------------ recommendations
    def _product(self, pid):
        p = self.by_id.get(pid)
        if not p:
            raise KeyError(pid)
        if pid in self.feedback_overrides:
            p = copy.deepcopy(p)
            p["fit_feedback"] = self.feedback_overrides[pid]
        return p

    def _probs(self, rows):
        if self.fit_ok:
            try:
                return self.fit.predict_proba(rows), "ml"
            except Exception:
                pass
        return rules_proba(rows), "rules_fallback"

    def recommend(self, profile, pid, explain=True, with_risk=True) -> dict:
        product = self._product(pid)
        cust = self._customer_frame(profile)
        rows = build_rows(cust, product)
        probs, engine = self._probs(rows)
        labels = [s["label"] for s in product["sizes"]]
        rank = rank_sizes(labels, probs, self.measurement_confidence(profile))
        rank["engine"] = engine
        rank["cold_start"] = product.get("fit_feedback") is None
        best = rank["recommended_index"]
        regions_by_size = []
        for s in product["sizes"]:
            regs = []
            for r in product["regions"]:
                body = cust.iloc[0].get(f"est_{r}")
                if body is None or pd.isna(body):
                    continue
                body = round(float(body), 1)
                off_key = "upper" if r in UPPER_REGIONS else "lower"
                off = ((profile.get("offsets") or {}).get(off_key) or {}).get("mean", 0.0)
                g = s["measurements"][r]
                st = region_status(product["group"], r, g - body, product["stretch"], g,
                                   profile.get("preference", "regular"), off, product["fit_type"],
                                   product["category"], product_design(product, r), is_flare(product, r))
                sig = float(cust.iloc[0][f"sig_{r}"])
                st.update({"label": MEASUREMENT_LABELS.get(r, r), "garment": g, "body": body,
                           "body_sigma": round(sig, 2)})
                st.update(borderline(st, sig))
                regs.append(st)
            regions_by_size.append(regs)
        rank["regions"] = regions_by_size[best]
        rank["why_not"] = why_not(labels, rank, regions_by_size, best)
        rank["regions_by_size"] = {labels[i]: regions_by_size[i] for i in range(len(labels))}
        if explain and engine == "ml":
            try:
                rank["drivers"] = self.fit.explain(rows.iloc[[best]])[0]
            except Exception:
                rank["drivers"] = []
        if with_risk and self.rr is not None:
            try:
                n = len(labels)
                first = rows.iloc[[0]]
                P3 = probs.reshape(1, n, 3)
                X = pd.concat([order_features(first, P3, np.array([i]), np.array([best]), product) for i in range(n)],
                              ignore_index=True)
                risk = self.rr.predict(X)
                for i, sz in enumerate(rank["sizes"]):
                    sz["return_risk"] = round(float(risk[i]), 3)
            except Exception:
                pass
        rank["summary"] = self.summarize(product, rank, profile)
        rank["product_id"] = pid
        return rank

    def summarize(self, product, rank, profile) -> str:
        size = rank["recommended"]
        pg = round(rank["p_good"] * 100)
        issues = [r for r in rank["regions"] if r.get("display", r["status"]) != "good"]
        good = [r for r in rank["regions"] if r.get("display", r["status"]) == "good" and not r.get("flare")]
        warn = rank.get("fit_warning")
        if warn:
            side = {"runs_small": "tight", "runs_large": "loose"}.get(warn)
            zones = [r for r in rank["regions"] if r.get("display", r["status"]) in (side or "", "snug" if side == "tight" else "roomy")] \
                if side else issues
            where = f" at the {' and '.join(r['label'].lower() for r in zones[:2])}" if zones else ""
            if warn == "runs_small":
                lead = (f"Even the largest size of the {product['short_name']}, {size}, is likely to feel tight{where} "
                        f"for you ({pg}% likely to fit well).")
            elif warn == "runs_large":
                lead = (f"Even the smallest size of the {product['short_name']}, {size}, is likely to feel loose{where} "
                        f"for you ({pg}% likely to fit well).")
            else:
                lead = (f"No size in the {product['short_name']} is a confident fit for you. {size} is the closest "
                        f"({pg}% likely to fit well){', but check the fit' + where if where else ''}.")
            return lead + " A different cut or fit may suit you better."
        parts = [f"Size {size} is your best fit in the {product['short_name']} ({pg}% likely to fit well)."]
        if good:
            g = good[0]
            pref = profile.get("preference", "regular")
            cut = f"this {product['fit_type']}-fit cut" + (f" and your {pref} fit preference" if pref != "regular" else "")
            if g["ease"] < -0.5:
                parts.append(f"{g['label']} is a stretch fit: the garment is {_n(g['ease'])} cm smaller than your "
                             f"{g['body']:.0f} cm and the fabric stretches to fit. That is inside the comfortable range for "
                             f"{cut} ({range_txt(*g['window'])}).")
            else:
                parts.append(f"{g['label']} has {room_txt(g['ease'])} over your {g['body']:.0f} cm, inside the comfortable "
                             f"range for {cut} ({range_txt(*g['window'])}).")
        for r in issues[:2]:
            word = {"tight": "may feel tight", "loose": "may feel loose", "short": "may be slightly short",
                    "long": "may be slightly long", "snug": "is close to the snug edge",
                    "roomy": "is close to the roomy edge"}[r.get("display", r["status"])]
            parts.append(f"{r['label']} {word} ({room_txt(r['ease'], r['region'])}).")
        flared = [r["label"].lower() for r in rank["regions"] if r.get("flare")]
        if flared:
            parts.append(f"It is an A-line cut that flares from the bust, so the {' and '.join(flared)} hang free "
                         f"rather than sitting close to you.")
        if product["stretch"] >= 0.03:
            parts.append(f"The fabric has about {product['stretch'] * 100:.0f}% stretch"
                         + (", which is what makes the closer fit comfortable." if good and good[0]["ease"] < -0.5 else ", which adds comfort."))
        if rank.get("alternate"):
            a = rank["alternate"]
            parts.append(f"Between sizes? {a['label']} is a close second ({round(a['p_good'] * 100)}%), {a['reason']}.")
        parts += self._brand_note(product, size, profile)
        if rank.get("cold_start"):
            parts.append("This is a new arrival, so the recommendation uses garment measurements and fabric only (no shopper feedback yet).")
        return " ".join(parts)

    def _brand_note(self, product, size, profile) -> list[str]:
        """How the sizes the customer wears in other brands fed this recommendation."""
        from . import brand_sizes as bs
        from .fit_rules import CALIBRATION
        part = "bottom" if product["group"] == "bottom" else "top"
        mine = [e for e in bs.entries_of(profile) if e["part"] == part]
        if not mine:
            return []
        out = []
        same = next((e for e in mine if e["brand"] == product.get("brand")), None)
        if same:
            if same["size"] == size:
                out.append(f"That matches the {same['size']} you usually wear in {same['brand']}.")
            else:
                labels = [s["label"] for s in product["sizes"]]
                if same["size"] in labels:
                    bigger = labels.index(size) > labels.index(same["size"])
                    out.append(f"You usually wear {same['size']} in {same['brand']}, but this {product['fit_type']}-fit style runs "
                               f"{'small' if bigger else 'large'} for you, so {size} is the better pick.")
        others = [e for e in mine if e is not same]
        if others:
            def desc(e):
                if e["brand"] == bs.OTHER:
                    return f"usually {e['size']}"
                m = "chest" if part == "top" else "waist"
                cut = CALIBRATION.get("brand_cut_cm", {}).get(f"{profile['gender']}_{part}", {}).get(e["brand"], {}).get(m, 0)
                lean = f", a brand that cuts about {abs(cut):.0f} cm {'roomy' if cut > 0 else 'snug'}" if abs(cut) >= 1.5 else ""
                return f"{e['size']} in {e['brand']}{lean}"
            out.append("Also based on the sizes you wear: " + "; ".join(desc(e) for e in others[:3]) + ".")
        return out

    def standard_fit(self, product) -> dict:
        """Size-by-size fit of the garment on the standard size-M form of its own gender (shown when the shopper's
        Fit Profile is for the other gender): same rules as the personal fit, against fixed body measurements."""
        body = STANDARD_BODY[product["gender"]]
        by_size = {}
        for s in product["sizes"]:
            regs = []
            for r in product["regions"]:
                if r not in body["m"] or r not in s["measurements"]:
                    continue
                g = s["measurements"][r]
                st = region_status(product["group"], r, g - body["m"][r], product["stretch"], g, "regular", 0.0,
                                   product["fit_type"], product["category"], product_design(product, r),
                                   is_flare(product, r))
                st.update({"label": MEASUREMENT_LABELS.get(r, r), "garment": g, "body": body["m"][r]})
                regs.append(st)
            by_size[s["label"]] = regs
        return body | {"gender": product["gender"], "regions_by_size": by_size}

    def size_forms(self, product) -> dict:
        """For the "On you" picture: a standard body graded to each size of the garment (the size system's body
        measurements for that size, the rest from the standard form), and how that size fits it. The picture of a
        product in size X on the size-X body is made once and shared by every shopper whose size is X."""
        std = STANDARD_BODY[product["gender"]]
        system = SIZE_SYSTEMS.get(CATEGORY_DEFS.get(product["category"], {}).get("sizes"), {})
        labels = system.get("labels", [])
        out = {}
        for s in product["sizes"]:
            m = dict(std["m"])
            if s["label"] in labels:
                i = labels.index(s["label"])
                m.update({k: float(v[i]) for k, v in system.items() if k != "labels" and k in m})
            regs = []
            for r in product["regions"]:
                if r not in m or r not in s["measurements"]:
                    continue
                g = s["measurements"][r]
                st = region_status(product["group"], r, g - m[r], product["stretch"], g, "regular", 0.0,
                                   product["fit_type"], product["category"], product_design(product, r),
                                   is_flare(product, r))
                regs.append({"region": r, "status": st.get("display") or st["status"], "ease": st["ease"],
                             "flare": st.get("flare", False)})
            out[s["label"]] = {"height": std["height"], "m": m, "regions": regs}
        return out

    def recommend_many(self, profile, products) -> dict[str, dict]:
        """Fast batch recommendation for catalog badges."""
        cust = self._customer_frame(profile)
        frames, index = [], []
        for p in products:
            prod = self._product(p["id"])
            rows = build_rows(cust, prod)
            frames.append(rows)
            index.append((p["id"], [s["label"] for s in prod["sizes"]]))
        allrows = pd.concat(frames, ignore_index=True)
        probs, _ = self._probs(allrows)
        out, k = {}, 0
        conf = self.measurement_confidence(profile)
        for pid, labels in index:
            n = len(labels)
            r = rank_sizes(labels, probs[k:k + n], conf)
            k += n
            out[pid] = {"size": r["recommended"], "p_good": r["p_good"], "confidence": r["confidence"],
                        "tendency": r["tendency"], "fit_warning": r.get("fit_warning")}
        return out

    # ------------------------------------------------------------------ inventory
    def stock(self, pid, size, city=None) -> dict:
        inv = self.inventory.get(pid, {}).get(size, {})
        here = CITY_COORDS.get(city or "", None)
        stores = []
        for sid, s in self.stores.items():
            d = haversine_km(here, (s["lat"], s["lon"])) if here else None
            stores.append({"store_id": sid, "name": s["name"], "city": s["city"], "qty": int(inv.get(sid, 0)),
                           "distance_km": round(d, 1) if d is not None else None, "pickup": s["pickup"]})
        stores.sort(key=lambda x: (x["distance_km"] is None, x["distance_km"] or 0))
        online = int(inv.get(ONLINE_WAREHOUSE["id"], 0))
        nearby = [s for s in stores if s["distance_km"] is not None and s["distance_km"] < 60]
        nearest_with = next((s for s in stores if s["qty"] > 0), None)
        return {"product_id": pid, "size": size, "simulated": True, "online_qty": online,
                "online_delivery_days": ONLINE_WAREHOUSE["delivery_days"], "stores": stores,
                "in_stock_nearby": any(s["qty"] > 0 for s in nearby),
                "nearest_in_stock": nearest_with, "nearby": nearby,
                "available_anywhere": online > 0 or nearest_with is not None}

    def reserve(self, profile, pid, size, location) -> dict:
        inv = self.inventory.get(pid, {}).get(size, {})
        if inv.get(location, 0) <= 0:
            return {"ok": False, "reason": "No stock at that location."}
        inv[location] -= 1
        channel = "online" if location == ONLINE_WAREHOUSE["id"] else "store_pickup"
        store.log_order(profile["id"], pid, size, channel, location)
        profile.setdefault("history", []).append({"product_id": pid, "size": size, "channel": channel,
                                                  "location": location, "ts": time.time()})
        store.save_profile(profile, "order_placed", {"product_id": pid, "size": size, "channel": channel})
        name = self.stores[location]["name"] if location in self.stores else ONLINE_WAREHOUSE["name"]
        return {"ok": True, "channel": channel, "location_name": name, "remaining": inv[location]}

    # ------------------------------------------------------------------ alternatives
    def alternatives(self, profile, pid, city=None, k=3) -> list[dict]:
        base = self._product(pid)
        cands = [p for p in self.catalog if p["id"] != pid and p["gender"] == base["gender"]
                 and (p["category"] == base["category"] or p["group"] == base["group"])]
        recs = self.recommend_many(profile, cands)
        out = []
        for p in cands:
            r = recs[p["id"]]
            st = self.stock(p["id"], r["size"], city)
            if not st["available_anywhere"]:
                continue
            sim = (0.35 * (p["category"] == base["category"]) + 0.2 * (p["fit_type"] == base["fit_type"])
                   + 0.1 * (p["fabric"] == base["fabric"]) + 0.1 * len(set(p["tags"]) & set(base["tags"]))
                   + 0.15 * (1 - min(abs(p["price"] - base["price"]) / base["price"], 1)))
            score = 0.55 * r["p_good"] + 0.45 * sim + (0.05 if st["in_stock_nearby"] else 0)
            why = []
            if p["category"] == base["category"]:
                why.append("same category")
            if p["fit_type"] == base["fit_type"]:
                why.append(f"same {p['fit_type']} cut")
            why.append(f"size {r['size']} is {round(r['p_good'] * 100)}% likely to fit")
            why.append("in stock nearby" if st["in_stock_nearby"] else "available online")
            out.append({"product": self.card(p), "size": r["size"], "p_good": r["p_good"], "score": round(score, 3),
                        "in_stock_nearby": st["in_stock_nearby"], "online_qty": st["online_qty"], "why": why})
        out.sort(key=lambda x: -x["score"])
        return out[:k]

    def card(self, p) -> dict:
        keys = ("id", "name", "short_name", "brand", "category", "category_label", "gender", "fit_type", "price",
                "colour", "colour_hex", "tags", "new_arrival", "fabric_composition", "stretch", "group", "barcode")
        out = {k: p[k] for k in keys}
        for k in ("image", "eans", "aw26_id", "fabric_inferred", "fit_type_inferred", "source"):
            if k in p:
                out[k] = p[k]
        v = self.vision(p)
        if v:
            out["vision"] = {k: v[k] for k in ("photo", "fabric", "printed", "swatch_cm", "colour_hex")}
        return out

    def vision(self, p, compute=False):
        """Cached photo analysis (fabric tile, true colour, fit-map anchors) for AW-26 products."""
        from . import garment_vision
        if p["id"] not in self._vision or (compute and self._vision[p["id"]] is None):
            self._vision[p["id"]] = garment_vision.summary(p, compute=compute)
        return self._vision[p["id"]]

    # ------------------------------------------------------------------ feedback
    def apply_feedback(self, profile, pid, size, overall: str, regions: dict | None, channel="online") -> dict:
        """Bayesian update of the customer's personal comfort offsets from a fit outcome."""
        product = self._product(pid)
        before = self.recommend(profile, pid, explain=False, with_risk=False)
        regions = {k: v for k, v in (regions or {}).items() if k in product["regions"] and v}
        if not regions and overall in ("too_small", "too_large"):
            primary = "waist" if product["group"] == "bottom" else "chest"
            regions = {primary: "tight" if overall == "too_small" else "loose"}
        if not regions and overall == "good":
            primary = "waist" if product["group"] == "bottom" else "chest"
            regions = {primary: "good"}
        sidx = next(i for i, s in enumerate(product["sizes"]) if s["label"] == size)
        size_regions = {r["region"]: r for r in before["regions_by_size"][size]}
        updates = {}
        for r, verdict in regions.items():
            st = size_regions.get(r)
            if not st:
                continue
            key = "upper" if r in UPPER_REGIONS else "lower"
            cur = (profile.get("offsets") or {}).get(key) or {"mean": 0.0, "var": PRIOR_SD ** 2, "n": 0}
            lo, hi = st["window"]
            base_lo, base_hi = lo - cur["mean"], hi - cur["mean"]      # window without personal offset
            eff = st["ease"] + st["stretch_room"]
            if verdict in ("tight", "short"):
                obs, ov = eff - base_lo + 1.0, 3.0 ** 2
                obs = max(obs, cur["mean"] + 2.0)
            elif verdict in ("loose", "long"):
                obs, ov = st["ease"] - base_hi - 1.0, 3.0 ** 2
                obs = min(obs, cur["mean"] - 2.0)
            else:
                obs, ov = float(np.clip(cur["mean"], st["ease"] - base_hi, eff - base_lo)), 2.5 ** 2
            if r in ("sleeve", "inseam"):
                continue                                         # length issues don't change girth comfort
            prec = 1 / cur["var"] + 1 / ov
            mean = (cur["mean"] / cur["var"] + obs / ov) / prec
            new = {"mean": round(float(np.clip(mean, -6, 6)), 2), "var": round(float(1 / prec), 3), "n": cur["n"] + 1}
            profile.setdefault("offsets", {})[key] = new
            updates[key] = {"from": round(cur["mean"], 2), "to": new["mean"], "region": r, "verdict": verdict}
        entry = {"product_id": pid, "size": size, "overall": overall, "regions": regions, "channel": channel,
                 "ts": time.time(), "predicted_p_good": before["sizes"][sidx]["p_good"]}
        profile.setdefault("feedback", []).append(entry)
        store.save_profile(profile, "fit_feedback", {"product_id": pid, "size": size, "updates": updates})
        if profile.get("consent", {}).get("training"):
            store.log_outcome(profile["id"], pid, size, overall, regions, channel,
                              {"p_small": before["sizes"][sidx]["p_too_small"], "p_good": before["sizes"][sidx]["p_good"],
                               "p_large": before["sizes"][sidx]["p_too_large"]})
        after = self.recommend(profile, pid, explain=False, with_risk=False)
        return {"updates": updates, "logged_for_training": bool(profile.get("consent", {}).get("training")),
                "before": {"size": before["recommended"], "p_good": before["p_good"],
                           "sizes": before["sizes"]},
                "after": {"size": after["recommended"], "p_good": after["p_good"], "sizes": after["sizes"]}}

    def refresh_product_intelligence(self) -> dict:
        """Governed refresh: blend consented outcomes into product fit-feedback rates (Bayesian)."""
        outs = store.outcomes(5000)
        agg: dict[str, dict] = {}
        for o in outs:
            a = agg.setdefault(o["product_id"], {"too_small": 0, "good": 0, "too_large": 0})
            if o["overall"] in a:
                a[o["overall"]] += 1
        changed = {}
        for pid, a in agg.items():
            p = self.by_id.get(pid)
            if not p:
                continue
            prior = p.get("fit_feedback") or {"n": 0, "too_small": 0.2, "good": 0.6, "too_large": 0.2}
            n0 = max(prior["n"], 20)
            n1 = sum(a.values())
            new = {"n": int(prior["n"] + n1)}
            for c in ("too_small", "good", "too_large"):
                new[c] = round((prior[c] * n0 + a[c]) / (n0 + n1), 3)
            self.feedback_overrides[pid] = new
            changed[pid] = {"before": prior, "after": new, "new_outcomes": n1}
        return {"products_updated": len(changed), "details": changed, "outcomes_used": len(outs)}

    def product_insights(self) -> list[dict]:
        out = []
        for p in self.catalog:
            fb = self.feedback_overrides.get(p["id"]) or p.get("fit_feedback")
            if not fb:
                out.append({"id": p["id"], "name": p["name"], "brand": p["brand"], "status": "cold_start", "n": 0})
                continue
            skew = fb["too_small"] - fb["too_large"]
            status = "runs_small" if skew > 0.08 else "runs_large" if skew < -0.08 else "true_to_size"
            out.append({"id": p["id"], "name": p["name"], "brand": p["brand"], "status": status, "n": fb["n"],
                        "too_small": fb["too_small"], "good": fb["good"], "too_large": fb["too_large"]})
        return out
