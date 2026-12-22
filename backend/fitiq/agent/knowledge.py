"""Product Intelligence knowledge base: TF-IDF retrieval over catalog + policy documents."""
from __future__ import annotations

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import linear_kernel

POLICIES = [
    ("policy:returns", "Returns and exchanges", "Size exchanges are free within 30 days online or in any Pantaloons store "
     "with tags attached. Tell us how the item fitted (tight, loose, short, long) so FitIQ can improve your future "
     "recommendations. (Demo policy text.)"),
    ("policy:privacy", "Privacy of body data", "Photos are processed in memory and deleted immediately; only derived "
     "measurements are saved, and only with your consent. You can review, correct or delete your Fit Profile at any "
     "time. Store associates can see your profile only if you allowed store access. Body data is never used for "
     "marketing or unrelated profiling."),
    ("policy:capture", "How to take photos", "Use a plain background and good light. Wear fitted clothing. Place the "
     "phone at waist height 2-3 metres away, or ask a friend. Stand straight with feet hip-width apart and arms "
     "slightly away from the body (A-pose). Take front, side, back and 45-degree views. Your height is needed for scale."),
    ("policy:accuracy", "How accurate is FitIQ", "FitIQ estimates body measurements from photos with confidence "
     "ranges; it is not a tailor-grade scanner. Front and side photos give the tightest ranges, and every measurement "
     "shows how confident FitIQ is. You can always correct a measurement with a tape measure."),
    ("policy:alteration", "Alterations", "Trouser and jeans hems can be shortened in most stores. Sleeve and body "
     "alterations depend on the garment. (Demo policy text.)"),
]


class KnowledgeBase:
    def __init__(self, catalog):
        self.docs = []
        for p in catalog:
            pid = p["id"]
            chart = "; ".join(f"{s['label']}: " + ", ".join(f"{k} {v} cm" for k, v in s["measurements"].items())
                              for s in p["sizes"])
            fb = p.get("fit_feedback")
            fbtxt = (f"Shopper fit feedback from {fb['n']} purchases: {fb['too_small'] * 100:.0f}% said too small, "
                     f"{fb['good'] * 100:.0f}% good fit, {fb['too_large'] * 100:.0f}% too large."
                     if fb else "New arrival: no shopper fit feedback yet.")
            self.docs += [
                {"id": f"{pid}:description", "product_id": pid, "title": p["name"], "text": p["description"]},
                {"id": f"{pid}:fabric", "product_id": pid, "title": f"{p['name']} fabric & care",
                 "text": f"Fabric{' (assumed, not in the AW-26 measurement file)' if p.get('fabric_inferred') else ''}: {p['fabric_composition']}. Stretch: about {p['stretch'] * 100:.0f}%. Care: {p['care']}. "
                         f"Colour: {p['colour']}. Price: Rs {p['price']}."},
                {"id": f"{pid}:sizechart", "product_id": pid, "title": f"{p['name']} garment measurements",
                 "text": f"Garment measurements (cm) for {p['fit_type']} fit: {chart}"},
                {"id": f"{pid}:feedback", "product_id": pid, "title": f"{p['name']} fit feedback", "text": fbtxt},
            ]
        for did, title, text in POLICIES:
            self.docs.append({"id": did, "product_id": None, "title": title, "text": text})
        self.vec = TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True, stop_words="english")
        self.mat = self.vec.fit_transform([d["title"] + " " + d["text"] for d in self.docs])

    def search(self, query: str, product_id: str | None = None, k=4):
        sims = linear_kernel(self.vec.transform([query]), self.mat).ravel()
        for i, d in enumerate(self.docs):
            if product_id and d["product_id"] == product_id:
                sims[i] += 0.25
            elif d["product_id"] and product_id and d["product_id"] != product_id:
                sims[i] *= 0.3
        idx = sims.argsort()[::-1][:k]
        return [self.docs[i] | {"score": round(float(sims[i]), 3)} for i in idx if sims[i] > 0.02]
