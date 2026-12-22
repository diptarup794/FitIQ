"""Step 6 - end-to-end smoke test of the API + agent (no server needed)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from fastapi.testclient import TestClient  # noqa: E402

from fitiq.api import app  # noqa: E402

anon = TestClient(app)


def client_for(path, body):
    tok = anon.post(path, json=body).json()["token"]
    return TestClient(app, headers={"Authorization": f"Bearer {tok}"})


admin = client_for("/api/auth/admin", {"admin_id": "ADMIN01", "password": "admin@123"})
admin.post("/api/demo/reset")
c = client_for("/api/auth/customer", {"name": "Aarav", "phone": "9000000001"})        # customer FIT-DEMO1
staff = client_for("/api/auth/staff", {"emp_id": "EMP1002", "pin": "1234"})
ok = 0
total = 0


def check(name, cond, detail=""):
    global ok, total
    total += 1
    print(("PASS " if cond else "FAIL ") + name + (f"  - {detail}" if detail else ""))
    ok += bool(cond)
    return cond


h = c.get("/api/health").json()
check("health", h["ok"] and h["fit_model"] and h["return_model"])
check("demo reset (admin only)", c.post("/api/demo/reset").status_code == 403 and admin.post("/api/demo/reset").status_code == 200)
check("customer login by name + phone", anon.post("/api/auth/customer", json={"name": "aarav sen", "phone": "+91 90000 00001"}).status_code == 200)
check("wrong name rejected", anon.post("/api/auth/customer", json={"name": "Someone", "phone": "9000000001"}).status_code == 401)
check("customer can't read another profile", c.get("/api/profiles/FIT-DEMO2").status_code == 403)
check("guest can't read profiles", anon.get("/api/profiles/FIT-DEMO1").status_code == 401)
check("customer can't open admin / store", c.get("/api/admin/usage").status_code == 403 and c.get("/api/store/lookup", params={"code": "FIT-DEMO2"}).status_code == 403)
f = staff.post("/api/store/find", json={"name": "Meera", "phone": "9000000002", "product_id": "PF-WKU-001"})
check("staff finds customer by name + phone", f.status_code == 200 and f.json()["profile"]["account"]["phone_masked"] == "******0002")
check("typed Fit ID blocked when customer disabled Fit-ID look-up", staff.get("/api/store/lookup", params={"code": "FIT-DEMO3"}).status_code == 403)
r3 = staff.post("/api/store/find", json={"name": "Rohan", "phone": "9000000003", "product_id": "PF-MSH-001"})
check("name + mobile given in person grants access", r3.status_code == 200 and r3.json()["access"]["method"] == "name_phone")
check("in-person grant covers follow-up actions (trial feedback)",
      staff.post("/api/profiles/FIT-DEMO3/feedback", json={"product_id": "PF-MSH-001", "size": "L", "overall": "good", "channel": "store"}).status_code == 200)
from fitiq import auth as _auth
staff2 = client_for("/api/auth/staff", {"emp_id": "EMP2001", "pin": "1234"})
check("signed profile QR grants access", staff2.get("/api/store/lookup", params={"code": "FIT-DEMO3", "sig": _auth.profile_sig("FIT-DEMO3")}).json().get("access", {}).get("method") == "qr")
check("forged QR signature rejected", staff2.get("/api/store/lookup", params={"code": "FIT-DEMO1", "sig": "0000000000000000"}).status_code == 403)
check("customer can fetch only own signed QR", c.get("/api/qr/profile/FIT-DEMO1").status_code == 200 and c.get("/api/qr/profile/FIT-DEMO2").status_code == 403)
check("staff can't open admin", staff.get("/api/admin/usage").status_code == 403)
check("admin usage dashboard", admin.get("/api/admin/usage").json()["totals"].get("login", 0) > 0)
cat = c.get("/api/catalog", params={"profile_id": "FIT-DEMO1"}).json()["products"]
check("catalog personalised", all(p["fit"] for p in cat), f"{len(cat)} products")
d = c.get("/api/products/PF-MSH-001", params={"profile_id": "FIT-DEMO1"}).json()
r = d["recommendation"]
check("recommendation", r["recommended"] and 0 <= r["p_good"] <= 1, f"{r['recommended']} p_good={r['p_good']}")
check("probabilities sum to 1", all(abs(s["p_too_small"] + s["p_good"] + s["p_too_large"] - 1) < 0.01 for s in r["sizes"]))
rr = {s["label"]: s["return_risk"] for s in r["sizes"]}
check("return risk lowest near recommended size", rr[r["recommended"]] <= min(rr.values()) + 0.05, str(rr))
check("drivers human-readable", all("_" not in x["label"] for x in r["drivers"]), str([x["label"] for x in r["drivers"]]))

# consent is enforced
bad = anon.post("/api/profiles", json={"gender": "male", "height": 175, "consent_processing": False, "name": "T", "phone": "9000000088"})
check("consent required", bad.status_code == 400)
p = anon.post("/api/profiles", json={"gender": "female", "height": 158, "weight": 55, "consent_processing": True,
                                     "consent_training": True, "city": "Pune", "name": "Smoke Test", "phone": "9000000077"}).json()
c2 = TestClient(app, headers={"Authorization": f"Bearer {p['session']['token']}"})
check("profile created (basic estimate)", p["capture"]["variant"] == "basic" and "chest" in p["measurements"])
before = c2.get(f"/api/products/PF-WTP-003", params={"profile_id": p["id"]}).json()["recommendation"]
p2 = c2.patch(f"/api/profiles/{p['id']}", json={"usual_sizes": {"top": "S"}}).json()
check("usual size fused", "chest" in p2["fused"], str(p2["fused"]))
pb = c2.patch(f"/api/profiles/{p['id']}", json={"brand_sizes": [{"brand": "Honey", "part": "top", "size": "M", "feel": "snug"},
                                                                {"brand": "SF Jeans", "part": "bottom", "size": "30"},
                                                                {"brand": "Unknown", "part": "top", "size": "M"}]}).json()
check("brand sizes saved (unknown brand dropped) and fused",
      len(pb["brand_sizes"]) == 2 and {"chest", "waist", "hip"} <= set(pb["fused"]), str(pb["brand_sizes"]))
check("brand options in meta", any(o["brand"] == "Honey" for o in anon.get("/api/meta").json()["brand_options"]["female"]))
p3 = c2.patch(f"/api/profiles/{p['id']}", json={"corrections": {"chest": 86}}).json()
check("measurement correction", p3["measurements"]["chest"]["source"] == "user")
fb = c2.post(f"/api/profiles/{p['id']}/feedback", json={"product_id": "PF-WTP-003", "size": before["recommended"],
                                                         "overall": "too_small", "regions": {"chest": "tight"}}).json()
check("feedback shifts offset upward", fb["updates"]["upper"]["to"] > fb["updates"]["upper"]["from"], str(fb["updates"]))
check("feedback lowers P(good) of tried size or changes rec",
      fb["after"]["size"] != fb["before"]["size"] or fb["after"]["p_good"] <= fb["before"]["p_good"] + 1e-6)
# store mode consent
c2.patch(f"/api/profiles/{p['id']}", json={"consent_store_access": False})
check("store access blocked without consent", staff.get("/api/store/lookup", params={"code": p["id"]}).status_code == 403)
s = staff.get("/api/store/lookup", params={"code": "FIT-DEMO1", "product_id": "PF-MSH-001", "store_id": "ST-KOL-02"}).json()
check("store lookup", s["recommendation"]["recommended"] == r["recommended"])
check("delete profile", c2.delete(f"/api/profiles/{p['id']}").status_code == 200 and admin.get(f"/api/profiles/{p['id']}").status_code == 404)

# agent flows
def chat(msg, pid="FIT-DEMO1", prod="PF-MSH-001", city="Kolkata"):
    return c.post("/api/agent/chat", json={"message": msg, "profile_id": pid, "product_id": prod, "city": city}).json()

a = chat("What size should I get?")
check("agent: find size", len(a["response"]) > 40 and a["intent"] == "find_size" and any(t["agent"] == "Fit Prediction Agent" for t in a["trace"]), a["response"][:90])
a = chat("Can I get this in a store near me?")
check("agent: stock", "stock" in a["response"] and a["intent"] == "stock_check" and any("Inventory" in t["agent"] for t in a["trace"]), a["response"][-160:])
a = chat("Is it available in store?", prod="PF-MSH-003")
check("agent: out of stock -> alternatives", "Similar options" in a["response"] and any("Alternative" in t["agent"] for t in a["trace"]), a["response"][-140:])
a = chat("Why this size?")
check("agent: explain", a["intent"] == "explain_fit" and "drove" in a["response"], a["response"][-120:])
a = chat("What is the fabric?")
check("agent: product question (RAG)", "cotton" in a["response"].lower(), a["response"])
a = chat("My chest is 40 inches")
check("agent: measurement needs confirmation", a["intent"] == "measurement_update" and any(cd["type"] == "confirm_measurement" for cd in a["cards"]), a["response"][:120])
a = chat("What size should I get?", pid=None)
check("agent: no profile -> body scan agent", any(cd.get("action") == "create_profile" for cd in a["cards"]))
a = chat("The M was slightly tight around the chest")
check("agent: feedback", a["intent"] == "feedback" and any(cd["type"] == "feedback_update" for cd in a["cards"]), a["response"][:160])
admin.post("/api/demo/reset")
m = admin.get("/api/admin/metrics").json()
check("admin metrics", m["fit"] and m["body"] and m["realworld"])
print(f"\n{ok}/{total} checks passed")
sys.exit(0 if ok == total else 1)
