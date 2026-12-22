"""FitIQ multi-agent shopping assistant (LangGraph).

  router ──► profile_gate ──┬─► body_scan_agent ───────────────────────────────┐
                            ├─► measurement_agent ─────────────────────────────┤
                            ├─► product_intel_agent ───────────────────────────┤
                            ├─► feedback_agent ────────────────────────────────┤
                            └─► fit_agent ─► confidence_gate ─┬─► inventory_agent ─┬─► alternative_agent ─┤
                                                              │                    └───────────────────────┤
                                                              ├─► product_intel_agent (explain) ───────────┤
                                                              └─► alternative_agent ───────────────────────┤
                                                                                                    respond ◄┘
Agents call tools (ML models, inventory, knowledge base). The LLM never produces measurements,
probabilities or stock - those come only from tool outputs.
"""
from __future__ import annotations

import re
import time
from typing import Any, TypedDict

from langgraph.graph import END, StateGraph

from . import llm
from .knowledge import KnowledgeBase

REGION_WORDS = {
    "chest": ["chest", "bust", "upper body"], "waist": ["waist", "tummy", "stomach", "belly", "waistband"],
    "hip": ["hip", "hips", "seat", "butt", "bum"], "shoulder": ["shoulder", "shoulders"],
    "sleeve": ["sleeve", "sleeves", "arm", "arms"], "thigh": ["thigh", "thighs"],
    "inseam": ["inseam", "leg length", "legs", "hem"],
}
TIGHT = r"\b(tight|snug|small|short|squeez|pinch|restrict|narrow|tang|chhota|chota)"
LOOSE = r"\b(loose|baggy|big|large|long|roomy|wide|sagg|dheela|dhila|bada)"
GOOD = r"\b(perfect|fits? (well|great|perfectly|nicely)|good fit|just right|spot on)"
QUESTION = r"^\s*(will|would|is it|does it|how|why|what|should|can|could|kya|kaunsa|konsa|kyun|kyon)\b"
SIZE_TOKEN = r"(xxs|xs|s|m|l|xl|xxl|3xl|2[6-9]|3[0-9]|40)"
SHOTS = {"back": "back", "side": "side", "front": "front", "close": "detail", "zoom": "detail", "detail": "detail",
         "portrait": "portrait", "face": "portrait", "full": "full", "whole": "full"}
PII = [(re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+"), "[email]"), (re.compile(r"(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)"), "[phone]")]
INJECTION = re.compile(r"(ignore (all |the )?(previous|above) (instructions|rules)|system prompt|you are now|act as|jailbreak)", re.I)


def mask_pii(text: str) -> str:
    for rx, tag in PII:
        text = rx.sub(tag, text)
    return text


def split_clauses(message: str) -> list[str]:
    """Split a compound question into at most two clauses ('which size and is it in a store near me?')."""
    parts = re.split(r"\?\s+|\s*(?:,\s*)?\b(?:and also|and|also|plus|aur)\s+(?=(?:is|are|can|could|will|would|what|which|why|how|do|does|show|reserve|book|where|kya)\b)",
                     message.strip(), flags=re.I)
    parts = [p.strip(" ?,.") for p in parts if p and len(p.strip(" ?,.")) > 2]
    return parts[:2] or [message]



class S(TypedDict, total=False):
    message: str
    profile_id: str | None
    product_id: str | None
    city: str | None
    intent: str
    entities: dict
    profile: dict | None
    rec: dict | None
    stock: dict | None
    alts: list | None
    answer_parts: list
    cards: list
    trace: list
    needs_profile: bool
    response: str
    actions: list
    forced: tuple


def _t(state, agent, tool, summary, t0):
    state.setdefault("trace", []).append({"agent": agent, "tool": tool, "summary": summary,
                                          "ms": round((time.time() - t0) * 1000)})


def parse(message: str, product_ctx: dict | None) -> tuple[str, dict]:
    m = message.lower().strip()
    ent: dict[str, Any] = {}
    meas = re.findall(r"(chest|bust|waist|hips?|seat|shoulders?|sleeve|inseam|neck|thigh)\s*(?:is|=|:|of|measures|size)?\s*"
                      r"(?:about|around)?\s*(\d{2,3}(?:\.\d)?)\s*(cm|in|inch|inches|\")?", m)
    if meas and re.search(r"\b(my|i am|i'm|measured)\b", m):
        corr = {}
        for reg, val, unit in meas:
            key = {"bust": "chest", "hips": "hip", "seat": "hip", "shoulders": "shoulder"}.get(reg, reg)
            v = float(val)
            if unit in ("in", "inch", "inches", '"') or (not unit and key in ("chest", "waist", "hip") and v < 56):
                v = round(v * 2.54, 1)
                ent.setdefault("assumed_inches", []).append(key)
            corr[key] = v
        ent["corrections"] = corr
        return "measurement_update", ent
    for city in ("kolkata", "mumbai", "bengaluru", "bangalore", "delhi", "hyderabad", "pune"):
        if city in m:
            ent["city"] = "Bengaluru" if city == "bangalore" else city.capitalize()
    sz = re.search(r"(?:\b(?:size|the|an?|in|about|for|try)\s+|^)" + SIZE_TOKEN + r"\b(?!'|’)", m)
    if sz:
        ent["size"] = sz.group(1).upper()
    is_q = bool(re.search(QUESTION, m)) or m.endswith("?")
    regions = {}
    for reg, words in REGION_WORDS.items():
        if any(re.search(rf"\b{w}\b", m) for w in words):
            regions[reg] = None
    past = re.search(r"\b(was|were|felt|feels|is a bit|is too|it's|its|tried|bought|returned|exchanged|slightly|bit|tha|thi|laga|lagi)\b", m)
    if (re.search(TIGHT, m) or re.search(LOOSE, m) or re.search(GOOD, m)) and past and not (is_q and not past):
        verdict = "tight" if re.search(TIGHT, m) else "loose" if re.search(LOOSE, m) else "good"
        if verdict == "tight" and re.search(r"\bshort\b", m):
            verdict = "short"
        if verdict == "loose" and re.search(r"\blong\b", m):
            verdict = "long"
        ent["regions"] = {r: verdict for r in regions} if regions else {}
        ent["overall"] = {"tight": "too_small", "short": "too_small", "loose": "too_large", "long": "too_large"}.get(verdict, "good")
        return "feedback", ent
    if re.search(r"\b(show|turn|rotate|view|see|look at|zoom|go to|dikhao)\b", m) or re.search(r"\b(fit ?map|heat ?map|wardrobe|almirah)\b", m):
        shot = next((v for k, v in SHOTS.items() if re.search(rf"\b{k}", m)), None)
        if re.search(r"\b(fit ?map|heat ?map|where.*(tight|loose))\b", m):
            ent["fitmap"] = True
        if re.search(r"\b(wardrobe|almirah|more clothes|other clothes|everything else|rest of)\b", m):
            ent["wardrobe"] = "right" if re.search(r"\bright\b", m) else "left"
        if shot and not re.search(r"\b(photo|picture|selfie)\b", m):
            ent["shot"] = shot
        if ent.get("fitmap") or ent.get("wardrobe") or ent.get("shot"):
            return "showroom_control", ent
    if re.search(r"\b(reserve|book|hold it|keep it for me|buy it|buy this|order it|order this|add (it )?to (my )?(bag|cart)|le lo|rakh do)\b", m):
        return "reserve", ent
    if re.search(r"\b(photo|picture|scan|camera|selfie|take (a )?pic|capture)\b", m):
        return "scan_help", ent
    if re.search(r"\b(privacy|delete my|my data|consent)\b", m):
        return "product_question", ent | {"topic": "privacy"}
    if re.search(r"\b(store|stock|available|availability|pick ?up|near me|nearby|deliver|delivery|buy|reserve|milega|dukaan|store mein)\b", m):
        return "stock_check", ent
    if re.search(r"\b(alternatives?|similar|something else|other options?|instead|out of stock|another|dusra|doosra|aur dikhao)\b", m):
        return "alternatives", ent
    if re.search(r"\b(fabric|material|wash|care|stretch|shrink|cotton|linen|price|cost|colour|color|return|exchange|accura|kapda|kitne ka|daam)", m):
        return "product_question", ent
    if re.search(r"\b(why|explain|how (will|would|does) it fit|will it fit|tight|loose|room|kyun|kyon)\b", m):
        return "explain_fit", ent
    if re.fullmatch(r"(hi|hello|hey|hii+|namaste|yo|good (morning|afternoon|evening)|thanks|thank you|ok|okay)[!. ]*( tapu)?[!. ]*", m):
        return "help", ent
    if re.search(r"\b(size|fit|fits|fitting|recommend|which|what should|kaunsa|konsa|naap)\b", m) or (product_ctx and len(m.split()) <= 4):
        return "find_size", ent
    return "help", ent


THREAD_TTL = 3600


class FitAgent:
    def __init__(self, engine):
        self.e = engine
        self.kb = KnowledgeBase(engine.catalog)
        self.graph = self._build()
        self.threads: dict[str, dict] = {}

    # ------------------------------------------------------------------ nodes
    def router(self, s: S) -> S:
        t0 = time.time()
        prod = self.e.by_id.get(s.get("product_id") or "")
        intent, ent = s.get("forced") or parse(s["message"], prod)
        s["intent"], s["entities"] = intent, ent
        if ent.get("city"):
            s["city"] = ent["city"]
        s["profile"] = self.e_get(s.get("profile_id"))
        s["answer_parts"], s["cards"], s["actions"] = [], [], []
        _t(s, "Router", "intent_classifier", f"intent={intent} entities={ {k: v for k, v in ent.items() if k != 'regions'} }", t0)
        return s

    def e_get(self, pid):
        from .. import store
        return store.get_profile(pid) if pid else None

    def profile_gate(self, s: S) -> S:
        needs = s["intent"] in ("find_size", "explain_fit", "stock_check", "alternatives", "feedback", "measurement_update", "reserve")
        s["needs_profile"] = needs and not s.get("profile")
        return s

    def route_after_gate(self, s: S) -> str:
        if s["intent"] == "scan_help" or s.get("needs_profile"):
            return "body_scan_agent"
        if s["intent"] == "measurement_update":
            return "measurement_agent"
        if s["intent"] == "product_question":
            return "product_intel_agent"
        if s["intent"] == "feedback":
            return "feedback_agent"
        if s["intent"] in ("help", "showroom_control", "out_of_scope"):
            return "respond"
        if not s.get("product_id"):
            return "browse_agent"
        return "fit_agent"

    def body_scan_agent(self, s: S) -> S:
        t0 = time.time()
        doc = next(d for d in self.kb.docs if d["id"] == "policy:capture")
        if s.get("needs_profile"):
            s["answer_parts"].append("To recommend a size, I first need your **Fit Profile**. It takes about a minute: "
                                     "enter your height and upload 2-4 photos (front, side, back, 45 degrees), or skip photos "
                                     "and I'll estimate from height and weight with wider confidence ranges.")
            s["cards"].append({"type": "cta", "action": "create_profile", "label": "Create my Fit Profile"})
        else:
            s["answer_parts"].append("**Photo tips:** " + doc["text"])
            p = s.get("profile")
            if p and (p.get("capture") or {}).get("variant") == "basic":
                s["cards"].append({"type": "cta", "action": "add_photos", "label": "Add photos to sharpen my measurements"})
        _t(s, "Body Scan Agent", "capture_guide", "guided capture instructions" + (" + profile CTA" if s.get("needs_profile") else ""), t0)
        return s

    def measurement_agent(self, s: S) -> S:
        t0 = time.time()
        p = s["profile"]
        corr = s["entities"]["corrections"]
        rows = []
        for m, v in corr.items():
            cur = p["measurements"].get(m, {})
            rows.append({"measurement": m, "current": cur.get("value"), "low": cur.get("low"), "high": cur.get("high"),
                         "proposed": v, "outside_range": bool(cur and (v < cur["low"] - 3 or v > cur["high"] + 3))})
        txt = "I can update your profile with: " + ", ".join(
            f"**{r['measurement']} {r['proposed']} cm** (currently {r['current']} cm)" for r in rows) + "."
        if s["entities"].get("assumed_inches"):
            txt += " I assumed inches for " + ", ".join(s["entities"]["assumed_inches"]) + " and converted to cm."
        if any(r["outside_range"] for r in rows):
            txt += " One value is well outside our photo estimate - please double-check with a tape measure."
        txt += " Please confirm before I change your profile."
        s["answer_parts"].append(txt)
        s["cards"].append({"type": "confirm_measurement", "corrections": corr, "rows": rows})
        _t(s, "Measurement Agent", "propose_correction", f"{corr} (awaiting user confirmation)", t0)
        return s

    def browse_agent(self, s: S) -> S:
        t0 = time.time()
        p = s["profile"]
        prods = [q for q in self.e.catalog if q["gender"] == p["gender"]]
        recs = self.e.recommend_many(p, prods)
        top = sorted(prods, key=lambda q: -recs[q["id"]]["p_good"])[:4]
        s["answer_parts"].append("Open any product and I'll compare every size for you. Here are the items most likely to fit you well right now:")
        s["cards"].append({"type": "picks", "items": [{"product": self.e.card(q), **recs[q["id"]]} for q in top]})
        _t(s, "Fit Prediction Agent", "fit_model.batch_predict", f"scored {len(prods)} products x all sizes", t0)
        return s

    def fit_agent(self, s: S) -> S:
        t0 = time.time()
        rec = self.e.recommend(s["profile"], s["product_id"])
        s["rec"] = rec
        _t(s, "Fit Prediction Agent", f"fit_model.predict[{rec['engine']}]",
           f"recommended {rec['recommended']} p_good={rec['p_good']} confidence={rec['confidence']}", t0)
        return s

    def confidence_gate(self, s: S) -> S:
        rec = s["rec"]
        if rec["confidence"] == "low":
            s["cards"].append({"type": "cta", "action": "review_measurements", "label": "Review my measurements"})
            s.setdefault("trace", []).append({"agent": "Confidence Gate", "tool": "policy", "ms": 0,
                                              "summary": "confidence LOW -> ask to confirm measurements / add photos"})
        else:
            s.setdefault("trace", []).append({"agent": "Confidence Gate", "tool": "policy", "ms": 0,
                                              "summary": f"confidence {rec['confidence']} -> proceed"})
        return s

    def route_after_conf(self, s: S) -> str:
        if s["intent"] == "explain_fit":
            return "product_intel_agent"
        if s["intent"] == "alternatives":
            return "alternative_agent"
        return "inventory_agent"

    def inventory_agent(self, s: S) -> S:
        t0 = time.time()
        size = s["entities"].get("size") or s["rec"]["recommended"]
        st = self.e.stock(s["product_id"], size, s.get("city") or (s["profile"] or {}).get("city"))
        s["stock"] = st
        _t(s, "Inventory & Fulfilment Agent", "inventory.lookup",
           f"size {size}: nearby={st['in_stock_nearby']} online={st['online_qty']} (simulated)", t0)
        return s

    def route_after_inventory(self, s: S) -> str:
        st = s["stock"]
        if s["intent"] == "reserve":
            return "respond"
        if not st["in_stock_nearby"] or s["rec"]["confidence"] == "low":
            return "alternative_agent"
        return "respond"

    def alternative_agent(self, s: S) -> S:
        t0 = time.time()
        alts = self.e.alternatives(s["profile"], s["product_id"], s.get("city") or s["profile"].get("city"))
        s["alts"] = alts
        _t(s, "Alternative Finder Agent", "catalog.similar+fit_model",
           f"{len(alts)} alternatives: " + ", ".join(f"{a['product']['id']}({a['size']},{a['p_good']})" for a in alts), t0)
        return s

    def product_intel_agent(self, s: S) -> S:
        t0 = time.time()
        q = s["message"]
        if s["entities"].get("topic") == "privacy":
            q = "privacy body data delete consent"
        hits = self.kb.search(q, s.get("product_id"))
        s["cards"].append({"type": "sources", "items": [{"id": h["id"], "title": h["title"]} for h in hits[:3]]})
        asked = s["entities"].get("size")
        rec = s.get("rec")
        if s["intent"] == "explain_fit" and rec and asked and asked != rec["recommended"]:
            sz = next((x for x in rec["sizes"] if x["label"] == asked), None)
            if sz:
                best = next(x for x in rec["sizes"] if x["label"] == rec["recommended"])
                txt = (f"Size **{asked}** is {round(sz['p_good'] * 100)}% likely to fit you well, versus "
                       f"{round(best['p_good'] * 100)}% for your best size **{rec['recommended']}**.")
                wn = next((w for w in rec.get("why_not", []) if w["size"] == asked), None)
                if wn:
                    txt += " " + wn["text"]
                elif sz["p_too_small"] > sz["p_too_large"]:
                    txt += f" The main risk is it feeling too small ({round(sz['p_too_small'] * 100)}%)."
                else:
                    txt += f" The main risk is it feeling too big ({round(sz['p_too_large'] * 100)}%)."
                s["answer_parts"].append(txt)
                s["cards"].append({"type": "recommendation", "rec": self._slim_rec(rec)})
            else:
                s["answer_parts"].append(f"This product doesn't come in size {asked}.")
        elif s["intent"] == "explain_fit" and rec:
            s["answer_parts"].append(rec["summary"])
            drivers = [d for d in rec.get("drivers", []) if d["feature"] not in ("size_index",)][:3]
            if drivers:
                s["answer_parts"].append("**What drove this:** " + "; ".join(
                    f"{d['label']} (pushes {d['direction']})" for d in drivers) + ".")
            s["cards"].append({"type": "recommendation", "rec": self._slim_rec(rec)})
        else:
            m = s["message"].lower()
            prod = self.e.by_id.get(s.get("product_id") or "")
            ans = None
            if prod and s["entities"].get("topic") != "privacy":
                if re.search(r"fabric|material|cotton|linen", m):
                    ans = f"The {prod['short_name']} is made of **{prod['fabric_composition']}**."
                    if prod.get("fabric_inferred"):
                        ans = (f"The AW-26 measurement file doesn't list fabric for the {prod['short_name']}; "
                               f"from its cut and measurements it is most likely **{prod['fabric_composition']}**.")
                elif re.search(r"stretch", m):
                    ans = (f"It has about **{prod['stretch'] * 100:.0f}% stretch**"
                           + (" - comfortable give, and FitIQ accounts for it in your size." if prod["stretch"] >= 0.03 else " - essentially no stretch, so size choice matters more."))
                elif re.search(r"wash|care|shrink", m):
                    ans = f"Care: **{prod['care']}**."
                elif re.search(r"price|cost", m):
                    ans = f"The {prod['short_name']} is **Rs {prod['price']}**."
                elif re.search(r"colou?r", m):
                    ans = f"This one is **{prod['colour']}**."
            if not ans and hits:
                h = hits[0]
                ans = f"**{h['title']}:** {h['text']}"
            s["answer_parts"].append(ans or "I couldn't find that in the product information. Try asking about fabric, care, stretch, fit or returns.")
        _t(s, "Product Intelligence Agent", "rag.search", f"retrieved {[h['id'] for h in hits[:3]]}", t0)
        return s

    def feedback_agent(self, s: S) -> S:
        t0 = time.time()
        p = s["profile"]
        pid = s.get("product_id")
        ent = s["entities"]
        if not pid:
            hist = p.get("history") or []
            pid = hist[-1]["product_id"] if hist else None
        if not pid:
            s["answer_parts"].append("Which product is this feedback about? Open it (or scan its QR code) and tell me again.")
            _t(s, "Feedback & Profile Agent", "none", "no product context", t0)
            return s
        size = ent.get("size")
        if not size:
            hist = [h for h in (p.get("history") or []) if h["product_id"] == pid]
            size = hist[-1]["size"] if hist else self.e.recommend(p, pid, explain=False, with_risk=False)["recommended"]
        res = self.e.apply_feedback(p, pid, size, ent["overall"], ent.get("regions"), channel="assistant")
        s["profile"] = self.e_get(p["id"])
        upd = res["updates"]
        txt = f"Thanks - I've recorded that size **{size}** felt **{ent['overall'].replace('_', ' ')}**"
        if ent.get("regions"):
            txt += " (" + ", ".join(f"{r}: {v}" for r, v in ent["regions"].items()) + ")"
        txt += "."
        if upd:
            for k, u in upd.items():
                txt += (f" Your {k}-body comfort preference moved from {u['from']:+.1f} to {u['to']:+.1f} cm of extra room.")
        if res["before"]["size"] != res["after"]["size"]:
            txt += f" For this product I'd now recommend **{res['after']['size']}** instead of {res['before']['size']}."
        else:
            txt += f" My recommendation stays **{res['after']['size']}**, now with {round(res['after']['p_good'] * 100)}% fit confidence."
        if res["logged_for_training"]:
            txt += " The outcome is logged (with your consent) to improve future models."
        s["answer_parts"].append(txt)
        s["cards"].append({"type": "feedback_update", **res, "product_id": pid, "size": size})
        _t(s, "Feedback & Profile Agent", "profile.bayesian_update", f"{upd}", t0)
        return s

    def _slim_rec(self, rec):
        return {k: rec[k] for k in ("product_id", "recommended", "p_good", "confidence", "alternate", "tendency",
                                    "sizes", "regions", "cold_start", "between_sizes")}

    def _actions(self, s: S) -> None:
        """What Tapu should DO in the 3D showroom (the frontend executes these)."""
        acts, ent, rec, it = s["actions"], s.get("entities") or {}, s.get("rec"), s["intent"]
        size = ent.get("size") or (rec or {}).get("recommended")
        if rec and size and it in ("find_size", "explain_fit", "stock_check", "reserve", "alternatives"):
            acts.append({"type": "set_size", "size": size})
        if rec and it == "explain_fit":
            acts.append({"type": "show_fitmap"})
        if it == "showroom_control":
            if ent.get("fitmap"):
                acts.append({"type": "show_fitmap"})
            if ent.get("shot"):
                acts.append({"type": "camera", "shot": ent["shot"]})
            if ent.get("wardrobe"):
                acts.append({"type": "open_wardrobe", "side": ent["wardrobe"]})
        if s.get("alts"):
            acts.append({"type": "offer_swap", "items": [{"id": a["product"]["id"], "name": a["product"]["name"], "size": a["size"],
                                                           "p_good": a["p_good"]} for a in s["alts"][:2]]})

    def respond(self, s: S) -> S:
        t0 = time.time()
        parts = s.get("answer_parts", [])
        rec, st, alts = s.get("rec"), s.get("stock"), s.get("alts")
        s.setdefault("actions", [])
        if s["intent"] == "showroom_control":
            ent = s["entities"]
            bits = []
            if ent.get("shot"):
                bits.append({"back": "the back view", "side": "the side view", "front": "the front view", "detail": "a close-up",
                             "portrait": "a portrait view", "full": "the full look"}[ent["shot"]])
            if ent.get("fitmap"):
                bits.append("the fit map (green fits, amber is close to tight, blue is close to loose)")
            if ent.get("wardrobe"):
                bits.append(f"the {ent['wardrobe']} wardrobe - tap any garment to try it on")
            parts.append("Here's " + " and ".join(bits) + ".")
        if s["intent"] == "out_of_scope":
            parts.append("I'm your Pantaloons fit stylist, so I can only help with sizes, fit, fabrics, stock and your Fit Profile. "
                         "Try **\"What size should I get?\"** or **\"Is it in a store near me?\"**")
        if s["intent"] == "reserve" and rec and st:
            size = st["size"]
            opts = [{"location": x["store_id"], "label": f"{x['name']} ({x['distance_km']} km)", "qty": x["qty"]}
                    for x in st.get("nearby", []) if x["qty"] > 0][:2]
            nx = st.get("nearest_in_stock")
            if not opts and nx:
                opts.append({"location": nx["store_id"], "label": f"{nx['name']}, {nx['city']}", "qty": nx["qty"]})
            if st["online_qty"]:
                opts.append({"location": "WH-ONLINE", "label": f"Online delivery ({st['online_delivery_days']} days)", "qty": st["online_qty"]})
            prod = self.e.by_id.get(s["product_id"])
            if opts:
                parts.append(f"I can reserve **{prod['short_name']}** in size **{size}** for you "
                             f"({round(next(x['p_good'] for x in rec['sizes'] if x['label'] == size) * 100)}% fit). "
                             + (f"Heads-up: your best size is **{rec['recommended']}**. " if size != rec["recommended"] else "")
                             + "Pick where, and confirm - I won't place anything without your OK.")
                s["cards"].append({"type": "confirm_reserve", "product_id": s["product_id"], "size": size, "options": opts})
            else:
                parts.append(f"Size **{size}** is out of stock everywhere right now, so I can't reserve it.")
            st = None   # the confirm card replaces the stock summary
        if rec and s["intent"] in ("find_size", "stock_check", "alternatives"):
            if s["intent"] == "find_size":
                parts.append(rec["summary"])
            else:
                parts.append(f"Your best size is **{rec['recommended']}** ({round(rec['p_good'] * 100)}% likely to fit well).")
            if rec["confidence"] == "low":
                parts.append("My confidence is **low** - please confirm your key measurements or add photos so I can be sure.")
            s["cards"].append({"type": "recommendation", "rec": self._slim_rec(rec)})
        if st:
            size = st["size"]
            near = st["nearest_in_stock"]
            if st["in_stock_nearby"]:
                ns = next(x for x in st["nearby"] if x["qty"] > 0)
                closest = st["nearby"][0]
                prefix = (f"Size **{size}** is sold out at your nearest store, {closest['name']}, but "
                          if closest["qty"] == 0 else f"Size **{size}** ")
                parts.append(prefix + f"is in stock at **{ns['name']}** ({ns['qty']} left, {ns['distance_km']} km away) "
                             f"for pickup today" + (f", and {st['online_qty']} are available online ({st['online_delivery_days']} day delivery)."
                                                    if st["online_qty"] else "."))
            elif near:
                parts.append(f"Size **{size}** isn't available at stores near you. Nearest stock: **{near['name']}, {near['city']}**"
                             + (f"; {st['online_qty']} available online with {st['online_delivery_days']} day delivery." if st["online_qty"] else "."))
            elif st["online_qty"]:
                parts.append(f"Size **{size}** is out of stock in stores but **{st['online_qty']} are available online** ({st['online_delivery_days']} day delivery).")
            else:
                parts.append(f"Size **{size}** is currently out of stock everywhere.")
            s["cards"].append({"type": "stock", "stock": {k: st[k] for k in ("size", "online_qty", "online_delivery_days", "in_stock_nearby", "simulated")}
                               | {"stores": st["stores"][:4], "product_id": st["product_id"]}})
        if alts is not None:
            if alts:
                parts.append("Similar options likely to fit you that are available: " + "; ".join(
                    f"**{a['product']['name']}** in {a['size']} ({round(a['p_good'] * 100)}%)" for a in alts) + ".")
                s["cards"].append({"type": "alternatives", "items": alts})
            else:
                parts.append("I couldn't find a close alternative in stock right now.")
        self._actions(s)
        if s["intent"] == "help" and not parts:
            parts.append("I'm FitIQ, your fit assistant. Ask me things like **\"What size should I get?\"**, "
                         "**\"Can I get this in a store near me?\"**, **\"Why this size?\"**, **\"What's the fabric?\"** "
                         "or tell me how something fitted, e.g. **\"the M was slightly tight around the chest\"**.")
        draft = "\n\n".join(parts)
        text, meta = llm.polish(draft, mask_pii(INJECTION.sub("", s["message"])))
        s["response"] = text
        _t(s, "Responder", "grounded_template" + ("+llm" if meta.get("llm") == "used" else ""), f"llm={meta.get('llm')}", t0)
        return s

    # ------------------------------------------------------------------ graph
    def _build(self):
        g = StateGraph(S)
        for name in ("router", "profile_gate", "body_scan_agent", "measurement_agent", "browse_agent", "fit_agent",
                     "confidence_gate", "inventory_agent", "alternative_agent", "product_intel_agent",
                     "feedback_agent", "respond"):
            g.add_node(name, getattr(self, name))
        g.set_entry_point("router")
        g.add_edge("router", "profile_gate")
        g.add_conditional_edges("profile_gate", self.route_after_gate,
                                ["body_scan_agent", "measurement_agent", "product_intel_agent", "feedback_agent",
                                 "browse_agent", "fit_agent", "respond"])
        g.add_edge("fit_agent", "confidence_gate")
        g.add_conditional_edges("confidence_gate", self.route_after_conf,
                                ["product_intel_agent", "alternative_agent", "inventory_agent"])
        g.add_conditional_edges("inventory_agent", self.route_after_inventory, ["alternative_agent", "respond"])
        for n in ("body_scan_agent", "measurement_agent", "browse_agent", "alternative_agent",
                  "product_intel_agent", "feedback_agent"):
            g.add_edge(n, "respond")
        g.add_edge("respond", END)
        return g.compile()

    # ------------------------------------------------------------------ memory (short-term, per conversation)
    def _mem(self, key):
        now = time.time()
        for k in [k for k, v in self.threads.items() if now - v["ts"] > THREAD_TTL]:
            self.threads.pop(k, None)
        if key and key not in self.threads and len(self.threads) > 2000:
            self.threads.pop(next(iter(self.threads)))
        return self.threads.setdefault(key, {"ts": now}) if key else {"ts": now}

    def _follow_up(self, clause: str, mem: dict):
        """Resolve short follow-ups against the conversation: 'what about L?', 'and in Mumbai?', 'reserve it'."""
        m = clause.lower().strip(" ?.!")
        if len(m.split()) > 6 or not mem.get("intent"):
            return None
        sz = re.fullmatch(r"(?:(?:and |but |ok |okay )?(?:what about|how about|and|in|try|size|for)\s+)?(?:size\s+)?" + SIZE_TOKEN + r"(?:\s+instead)?", m)
        if sz:
            return "explain_fit", {"size": sz.group(1).upper()}
        cty = re.fullmatch(r"(?:and |what about |how about |in )*(kolkata|mumbai|bengaluru|bangalore|delhi|hyderabad|pune)", m)
        if cty:
            c = cty.group(1)
            return "stock_check", {"city": "Bengaluru" if c == "bangalore" else c.capitalize(), **({"size": mem["size"]} if mem.get("size") else {})}
        return None

    def chat(self, message: str, profile_id=None, product_id=None, city=None, thread=None) -> dict:
        t0 = time.time()
        message = message[:500]
        mem = self._mem(thread)
        product_id = product_id or mem.get("product_id")
        city = city or mem.get("city")
        if mem.get("product_id") and product_id != mem.get("product_id"):
            mem.pop("size", None)
        clauses = split_clauses(message)
        merged = {"response": [], "cards": [], "actions": [], "trace": [], "intents": []}
        out = {}
        for k, clause in enumerate(clauses):
            prod = self.e.by_id.get(product_id or "")
            step = re.search(r"\b(next size up|one size up|size up|a size (bigger|larger)|bigger size|larger size|next size down|one size down|size down|a size smaller|smaller size)\b", clause.lower())
            if step and prod:
                labels = [x["label"] for x in prod["sizes"]]
                base = mem.get("size") if mem.get("size") in labels else None
                if not base and profile_id:
                    p = self.e_get(profile_id)
                    base = self.e.recommend(p, product_id, explain=False, with_risk=False)["recommended"] if p else None
                if base:
                    j = labels.index(base) + (1 if re.search(r"up|bigger|larger", step.group(1)) else -1)
                    if 0 <= j < len(labels):
                        clause = f"what about {labels[j]}"
            forced = self._follow_up(clause, mem if mem.get("intent") else {**mem, "intent": "find_size"})
            if forced and forced[1].get("size") is None and mem.get("size") and forced[0] == "stock_check":
                forced[1]["size"] = mem["size"]
            if not forced:
                it, ent = parse(clause, prod)
                if it == "help" and len(clause.split()) > 3 and not re.search(r"\b(hi|hello|hey|help|namaste|thanks|thank you)\b", clause.lower()):
                    it = "out_of_scope"
                if it in ("stock_check", "reserve", "alternatives") and not ent.get("size") and mem.get("size") and mem.get("product_id") == product_id:
                    ent["size"] = mem["size"]
                forced = (it, ent)
            if k and forced[0] in merged["intents"]:
                continue
            out = self.graph.invoke({"message": clause, "profile_id": profile_id, "product_id": product_id,
                                     "city": city, "trace": [], "forced": forced})
            if len(clauses) > 1:
                merged["trace"].append({"agent": "Planner", "tool": "split_intents", "ms": 0, "summary": f"clause {k + 1}/{len(clauses)}: {clause!r}"})
            have = {c["type"] for c in merged["cards"]}
            new_cards = [c for c in out.get("cards", []) if c["type"] not in have]
            merged["intents"].append(out.get("intent"))
            if k == 0 or new_cards or not out.get("cards"):
                merged["response"].append(out.get("response", ""))
            merged["cards"] += new_cards
            merged["actions"] += [a for a in out.get("actions", []) if a not in merged["actions"]]
            merged["trace"] += out.get("trace", [])
            city = out.get("city") or city
            rec = out.get("rec")
            mem.update({"ts": time.time(), "intent": out.get("intent"), "product_id": product_id, "city": city})
            used = (out.get("entities") or {}).get("size") or (rec or {}).get("recommended")
            if used:
                mem["size"] = used
        return {"response": "\n\n".join(r for r in merged["response"] if r), "intent": (merged["intents"] or ["help"])[0],
                "intents": merged["intents"], "cards": merged["cards"], "actions": merged["actions"],
                "trace": merged["trace"], "city": city, "ms": round((time.time() - t0) * 1000),
                "llm_configured": llm.configured(), "memory": {k: v for k, v in mem.items() if k in ("product_id", "size", "city", "intent")}}
