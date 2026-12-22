"""FitIQ REST API (FastAPI). Run: uvicorn fitiq.api:app --port 8000 (from backend/)."""
from __future__ import annotations

import io
import json
import os
import time
from typing import Optional

import qrcode
from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import brand_sizes
from . import auth, store
from .auth import require, session_dep
from .agent import llm
from .agent.graph import FitAgent
from .catalog import CITY_COORDS, ONLINE_WAREHOUSE, STORES
from .config import FIT_PREFERENCES, FRONTEND_DIST, MEASUREMENT_LABELS, MEASUREMENTS, REPORTS_DIR
from .fit_rules import CATEGORY_DEFS, SIZE_SYSTEMS
from .services import Engine

app = FastAPI(title="Pantaloons FitIQ", version="1.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

store.init()
auth.init()
auth.seed_simulated_usage()
ENGINE = Engine()
AGENT = FitAgent(ENGINE)
MAX_UPLOAD = 15 * 1024 * 1024


@app.middleware("http")
async def timing(request: Request, call_next):
    t0 = time.time()
    resp = await call_next(request)
    route = request.scope.get("route")
    path = getattr(route, "path", request.url.path)
    if path.startswith("/api") and not path.startswith("/api/qr"):
        auth.record_latency(f"{request.method} {path}", (time.time() - t0) * 1000, resp.status_code)
    return resp


NO_ACCESS_MSG = ("This customer hasn't enabled look-up by Fit ID. Ask them to show the QR on their Fit Profile, "
                 "or to tell you their name and mobile number.")


def _profile(pid: str, sess: dict | None = None, staff_ok: bool = False) -> dict:
    """Load a profile and enforce who may see it: the owner, admins, or (store endpoints) staff with consent."""
    s = require(sess)
    p = store.get_profile(pid)
    if not p:
        raise HTTPException(404, "Fit Profile not found")
    if s["role"] == "admin":
        return p
    if s["role"] == "customer":
        if s["subject"] != p["id"]:
            raise HTTPException(403, "You can only access your own Fit Profile.")
        return p
    if s["role"] == "staff" and staff_ok:
        if p.get("consent", {}).get("store_access") or auth.active_grant(s["subject"], p["id"]):
            return p
        raise HTTPException(403, NO_ACCESS_MSG)
    raise HTTPException(403, "Your account doesn't have access to this.")


def _public(p: dict) -> dict:
    out = dict(p)
    out["usual_sizes"] = p.get("usual_sizes") or {}
    out["brand_sizes"] = p.get("brand_sizes") or []
    out["fused"] = {m: {"value": round(v, 1), "sigma": round(s, 2)} for m, (v, s) in ENGINE.fused_from_usual_size(p).items()}
    out["measurement_confidence"] = round(ENGINE.measurement_confidence(p), 2)
    ident = auth.customer_identity(p["id"]) or {}
    out["account"] = {"name": ident.get("name"), "phone_masked": ident.get("phone_masked")}
    return out


# ---------------------------------------------------------------------------- meta
@app.get("/api/health")
def health():
    return {"ok": True, "fit_model": ENGINE.fit_ok, "return_model": ENGINE.rr is not None,
            "llm_configured": llm.configured(), **store.counts()}


@app.get("/api/meta")
def meta():
    return {"stores": STORES, "online": ONLINE_WAREHOUSE, "cities": list(CITY_COORDS), "preferences": FIT_PREFERENCES,
            "measurements": MEASUREMENTS, "measurement_labels": MEASUREMENT_LABELS,
            "categories": {k: v["label"] for k, v in CATEGORY_DEFS.items()},
            "usual_size_labels": {"male": {"top": SIZE_SYSTEMS["m_top"]["labels"], "bottom": SIZE_SYSTEMS["m_bottom"]["labels"]},
                                  "female": {"top": SIZE_SYSTEMS["w_top"]["labels"], "bottom": SIZE_SYSTEMS["w_bottom"]["labels"]}},
            "brand_options": {g: brand_sizes.brand_options(g) for g in ("male", "female")},
            "brand_feels": list(brand_sizes.FEELS),
            "demo_profiles": ["FIT-DEMO1", "FIT-DEMO2"], "inventory_simulated": True}


# ---------------------------------------------------------------------------- auth
class CustomerLogin(BaseModel):
    name: str
    phone: str


class StaffLogin(BaseModel):
    emp_id: str
    pin: str


class AdminLogin(BaseModel):
    admin_id: str
    password: str


@app.post("/api/auth/customer")
def login_customer(body: CustomerLogin):
    return auth.login_customer(body.name, body.phone)


@app.post("/api/auth/staff")
def login_staff(body: StaffLogin):
    return auth.login_staff(body.emp_id, body.pin, "staff")


@app.post("/api/auth/admin")
def login_admin(body: AdminLogin):
    return auth.login_staff(body.admin_id, body.password, "admin")


@app.get("/api/auth/me")
def me(sess=Depends(session_dep)):
    s = require(sess)
    out = {k: s[k] for k in ("role", "subject", "name", "store_id")}
    if s["role"] == "staff":
        out["store"] = ENGINE.stores.get(s["store_id"])
    return out


@app.post("/api/auth/logout")
def logout(request: Request):
    hdr = request.headers.get("authorization", "")
    if hdr.lower().startswith("bearer "):
        auth.logout(hdr.split(" ", 1)[1])
    return {"ok": True}


@app.get("/api/auth/demo-accounts")
def demo_accounts():
    """Dummy credentials shown on the login page (demo build only)."""
    return {"customers": [{k: c[k] for k in ("name", "phone", "profile_id")} for c in auth.DEMO_CUSTOMERS],
            "staff": [{"emp_id": s["id"], "pin": s["pin"], "store": ENGINE.stores[s["store_id"]]["name"]} for s in auth.DEMO_STAFF],
            "admins": [{"admin_id": a["id"], "password": a["password"]} for a in auth.DEMO_ADMINS]}


# ---------------------------------------------------------------------------- catalog
@app.get("/api/catalog")
def catalog(profile_id: Optional[str] = None, gender: Optional[str] = None, sess=Depends(session_dep)):
    prods = ENGINE.catalog
    p = _profile(profile_id, sess, staff_ok=True) if profile_id else None
    if gender:
        prods = [q for q in prods if q["gender"] == gender]
    recs = ENGINE.recommend_many(p, prods) if p else {}
    return {"products": [ENGINE.card(q) | {"fit": recs.get(q["id"])} for q in prods]}


@app.get("/api/products/{pid}")
def product(pid: str, profile_id: Optional[str] = None, city: Optional[str] = None, sess=Depends(session_dep)):
    if pid not in ENGINE.by_id:
        raise HTTPException(404, "Product not found")
    prod = ENGINE._product(pid)
    p = _profile(profile_id, sess, staff_ok=True) if profile_id else None
    rec = ENGINE.recommend(p, pid) if p else None
    if rec:
        auth.log_event(sess["role"], sess["subject"], "recommendation", {"product_id": pid, "engine": rec["engine"]})
    city = city or (p or {}).get("city")
    stock = {s["label"]: ENGINE.stock(pid, s["label"], city) for s in prod["sizes"]}
    vision = ENGINE.vision(prod, compute=True)
    standard = ENGINE.standard_fit(prod) if (not p or p.get("gender") != prod["gender"]) else None
    return {"product": prod | {"vision": vision}, "recommendation": rec, "stock": stock, "city": city, "standard": standard,
            "forms": ENGINE.size_forms(prod)}


# Real AW-26 catalogue photo + extracted fabric tile (served same-origin so WebGL can use them).
# Public catalogue imagery: no session needed; only products in the catalogue are served.
@app.get("/api/products/{pid}/photo")
def product_photo(pid: str):
    from . import garment_vision
    prod = ENGINE.by_id.get(pid)
    f = garment_vision.image_path(prod) if prod else None
    if not f:
        raise HTTPException(404, "No photo")
    return FileResponse(f, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400"})


@app.get("/api/products/{pid}/stand.webp")
def product_stand(pid: str, size: str | None = None):
    from . import tryon
    f = tryon.stand_image(pid, size) if pid in ENGINE.by_id else None
    if not f:
        raise HTTPException(404, "Not ready")
    return FileResponse(f, media_type="image/webp", headers={"Cache-Control": "no-cache"})


@app.get("/api/products/{pid}/hanger.png")
def product_hanger(pid: str):
    from . import tryon
    prod = ENGINE.by_id.get(pid)
    f = tryon.hanger_image(prod) if prod else None
    if not f:
        raise HTTPException(404, "Not ready")
    return FileResponse(f, media_type="image/png", headers={"Cache-Control": "no-cache"})


@app.on_event("startup")
def _warm_tryon():
    from . import tryon
    tryon.POOL.warm()                                    # load the try-on model once, in the background


# Photo-real look on the mannequin: the browser posts its render of the mannequin in the chosen size; a local
# try-on model dresses it in the real catalogue garment (see tryon.py). Signed-in shoppers only.
@app.post("/api/tryon")
async def tryon_request(file: UploadFile = File(...), product_id: str = Form(...), size: str = Form(...),
                        sig: str = Form(...), prefetch: bool = Form(False),
                        v1: UploadFile | None = File(None), v2: UploadFile | None = File(None), v3: UploadFile | None = File(None),
                        id0: UploadFile | None = File(None), id1: UploadFile | None = File(None),
                        id2: UploadFile | None = File(None), id3: UploadFile | None = File(None), joints: str = Form(""),
                        sess=Depends(session_dep)):
    from . import garment_vision, tryon
    require(sess)
    prod = ENGINE.by_id.get(product_id)
    if not prod or size not in {s["label"] for s in prod["sizes"]}:
        raise HTTPException(404, "Product or size not found")
    data = await file.read(tryon.MAX_BYTES + 1)
    views = None
    shots, ids = [file, v1, v2, v3], [id0, id1, id2, id3]
    if all(shots) and all(ids):                          # four views + their id pictures (Gemini engine)
        views = [(data if i == 0 else await shots[i].read(tryon.MAX_BYTES + 1), await ids[i].read(tryon.MAX_BYTES + 1)) for i in range(4)]
    jl = None
    if joints and len(joints) < 20000:
        try:
            jl = [{str(k): [float(v[0]), float(v[1])] for k, v in d.items()} for d in json.loads(joints)][:4]
        except (ValueError, TypeError, IndexError, AttributeError):
            jl = None
    try:
        return tryon.request(prod, size, data, sig, garment_vision.image_path(prod), prefetch, views, jl)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/api/tryon/{key}.v{view}.seg.png")
def tryon_view_seg(key: str, view: int):
    from . import tryon
    f = tryon.file_for(key, seg=True, view=view)
    if not f:
        raise HTTPException(404, "Not ready")
    return FileResponse(f, media_type="image/png", headers={"Cache-Control": "private, max-age=86400"})


@app.get("/api/tryon/{key}.v{view}.jpg")
def tryon_view_image(key: str, view: int):
    from . import tryon
    f = tryon.file_for(key, view=view)
    if not f:
        raise HTTPException(404, "Not ready")
    return FileResponse(f, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})


@app.get("/api/tryon/{key}.seg.png")
def tryon_seg(key: str):
    from . import tryon
    f = tryon.file_for(key, seg=True)
    if not f:
        raise HTTPException(404, "Not ready")
    return FileResponse(f, media_type="image/png", headers={"Cache-Control": "private, max-age=86400"})


class RedoBody(BaseModel):
    product_id: str
    seed: int = 42
    background: bool = False                 # repaint behind the shoppers' own requests (the picture stays up meanwhile)


# review tool: paint one picture of the "On you" library again with another seed (admins only)
@app.post("/api/admin/tryon/{key}/redo")
def tryon_redo(key: str, body: RedoBody, sess=Depends(session_dep)):
    from . import tryon
    require(sess, "admin")
    prod = ENGINE.by_id.get(body.product_id)
    if not prod:
        raise HTTPException(404, "Product not found")
    return tryon.redo(prod, key, body.seed, body.background)


@app.get("/api/tryon-lookup/{pid}/{size}")
def tryon_lookup(pid: str, size: str, sess=Depends(session_dep)):
    from . import tryon
    require(sess)
    if pid not in ENGINE.by_id:
        raise HTTPException(404, "Product not found")
    return tryon.lookup(pid, size)


@app.get("/api/tryon/{key}.hd.webp")
def tryon_hd(key: str):
    from . import tryon
    f = tryon.hd_cutout(key) if key.isalnum() else None
    if not f:
        raise HTTPException(404, "Not ready")
    return FileResponse(f, media_type="image/webp", headers={"Cache-Control": "no-cache"})


@app.get("/api/tryon/{key}.matte.png")
def tryon_matte(key: str):
    from . import tryon
    f = tryon.file_for(key, matte=True)
    if not f:
        raise HTTPException(404, "Not ready")
    return FileResponse(f, media_type="image/png", headers={"Cache-Control": "no-cache"})


@app.get("/api/tryon/{key}.jpg")
def tryon_image(key: str):
    from . import tryon
    f = tryon.file_for(key)
    if not f:
        raise HTTPException(404, "Not ready")
    return FileResponse(f, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})


@app.get("/api/tryon/{key}")
def tryon_status(key: str, sess=Depends(session_dep)):
    from . import tryon
    require(sess)
    if not key.isalnum():
        raise HTTPException(404, "Not found")
    return tryon.status(key)


@app.get("/api/products/{pid}/fabric.png")
def product_fabric(pid: str):
    from . import garment_vision
    prod = ENGINE.by_id.get(pid)
    f = garment_vision.tile_path(prod) if prod else None
    if not f:
        raise HTTPException(404, "No fabric tile")
    return FileResponse(f, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


@app.get("/api/products/{pid}/front.png")
def product_front(pid: str):
    from . import garment_vision
    prod = ENGINE.by_id.get(pid)
    f = garment_vision.front_path(prod) if prod else None
    if not f:
        raise HTTPException(404, "No front cut-out")
    return FileResponse(f, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


@app.get("/api/products/{pid}/alternatives")
def alternatives(pid: str, profile_id: str, city: Optional[str] = None, sess=Depends(session_dep)):
    p = _profile(profile_id, sess, staff_ok=True)
    return {"items": ENGINE.alternatives(p, pid, city or p.get("city"))}


# ---------------------------------------------------------------------------- profiles
class ProfileIn(BaseModel):
    gender: str = Field(pattern="^(male|female)$")
    height: float = Field(ge=120, le=220)
    weight: Optional[float] = Field(default=None, ge=30, le=200)
    preference: str = "regular"
    city: str = "Kolkata"
    nickname: Optional[str] = None
    consent_processing: bool
    consent_store_access: bool = True
    consent_training: bool = False
    brand_sizes: Optional[list[dict]] = None
    name: str
    phone: str


@app.post("/api/profiles")
def create_profile(body: ProfileIn):
    """Customer sign-up: creates the Fit Profile and the name + phone login."""
    if len(auth.norm_phone(body.phone)) != 10:
        raise HTTPException(400, "Please enter a 10-digit mobile number.")
    if auth.find_customer(body.name, body.phone) or _phone_taken(body.phone):
        raise HTTPException(409, "This phone number already has a Fit Profile - please sign in instead.")
    try:
        p = ENGINE.new_profile(body.gender, body.height, body.weight, body.preference, body.city,
                               body.nickname or body.name.split()[0],
                               {"processing": body.consent_processing, "store_access": body.consent_store_access,
                                "training": body.consent_training})
    except ValueError as e:
        raise HTTPException(400, str(e))
    if body.brand_sizes:
        p["brand_sizes"] = brand_sizes.clean(body.brand_sizes, body.gender)
        store.save_profile(p, "brand_sizes_set", {"brand_sizes": p["brand_sizes"]})
    auth.register_customer(p["id"], body.name, body.phone)
    sess = auth.session_for_new_customer(p["id"], body.name.strip())
    auth.log_event("customer", p["id"], "profile_created", {"variant": "basic"})
    return {**_public(p), "session": sess}


def _phone_taken(phone):
    from .store import _conn, _lock
    with _lock, _conn() as c:
        return c.execute("SELECT 1 FROM customer_index WHERE phone_hash=?", (auth.phone_hash(phone),)).fetchone() is not None


@app.get("/api/profiles/{pid}")
def get_profile(pid: str, sess=Depends(session_dep)):
    return _public(_profile(pid, sess))


class ProfilePatch(BaseModel):
    preference: Optional[str] = None
    city: Optional[str] = None
    nickname: Optional[str] = None
    weight: Optional[float] = None
    usual_sizes: Optional[dict] = None
    brand_sizes: Optional[list[dict]] = None
    consent_store_access: Optional[bool] = None
    consent_training: Optional[bool] = None
    corrections: Optional[dict] = None


@app.patch("/api/profiles/{pid}")
def patch_profile(pid: str, body: ProfilePatch, sess=Depends(session_dep)):
    p = _profile(pid, sess)
    changes = {}
    if body.preference and body.preference in FIT_PREFERENCES:
        changes["preference"] = [p.get("preference"), body.preference]
        p["preference"] = body.preference
    if body.city:
        p["city"] = body.city
    if body.nickname is not None:
        p["nickname"] = body.nickname[:40]
    if body.weight:
        p["weight"] = body.weight
    if body.usual_sizes is not None:
        p["usual_sizes"] = {k: v for k, v in body.usual_sizes.items() if k in ("top", "bottom") and v}
        changes["usual_sizes"] = p["usual_sizes"]
    if body.brand_sizes is not None:
        p["brand_sizes"] = brand_sizes.clean(body.brand_sizes, p["gender"])
        changes["brand_sizes"] = p["brand_sizes"]
    if body.consent_store_access is not None:
        p["consent"]["store_access"] = body.consent_store_access
        changes["store_access"] = body.consent_store_access
    if body.consent_training is not None:
        p["consent"]["training"] = body.consent_training
        changes["training"] = body.consent_training
    store.save_profile(p, "profile_updated", changes)
    if body.corrections:
        ENGINE.correct_measurements(p, body.corrections)
    return _public(store.get_profile(pid))


@app.delete("/api/profiles/{pid}")
def delete_profile(pid: str, sess=Depends(session_dep)):
    _profile(pid, sess)
    store.delete_profile(pid)
    auth.unregister_customer(pid)
    return {"deleted": True, "id": pid}


@app.get("/api/profiles/{pid}/audit")
def audit(pid: str, sess=Depends(session_dep)):
    _profile(pid, sess)
    return {"events": store.audit_log(pid)}


# ---------------------------------------------------------------------------- body scan
@app.post("/api/cv/face")
async def cv_face(file: UploadFile = File(...), sess=Depends(session_dep)):
    """Aligned face texture for the 3D showroom model. The photo is processed in memory and discarded;
    only the returned face crop is kept, in the user's own browser."""
    from .cv.face import face_texture
    require(sess)
    data = await file.read()
    if len(data) > MAX_UPLOAD:
        raise HTTPException(413, "Photo too large (max 15 MB)")
    res = face_texture(data)
    del data
    return res


@app.post("/api/cv/check")
async def cv_check(file: UploadFile = File(...), height: float = Form(...), gender: str = Form(...),
                   expected_view: Optional[str] = Form(None), sess=Depends(session_dep)):
    """Quality-gate + measure ONE photo. The image is processed in memory and discarded."""
    from .cv.pipeline import analyze_image
    require(sess)
    data = await file.read()
    if len(data) > MAX_UPLOAD:
        raise HTTPException(413, "Photo too large (max 15 MB)")
    t0 = time.time()
    res = analyze_image(data, height, gender, expected_view)
    del data
    res["ms"] = round((time.time() - t0) * 1000)
    return res


class MeasureIn(BaseModel):
    results: list[dict]


@app.post("/api/profiles/{pid}/measure")
def measure(pid: str, body: MeasureIn, sess=Depends(session_dep)):
    from .cv.pipeline import combine_views
    p = _profile(pid, sess)
    obs, quality, info = combine_views(body.results)
    if info["n_good"] == 0:
        raise HTTPException(422, "No usable photos - please retake following the tips.")
    ENGINE.estimate_from_photos(p, obs, quality, info)
    auth.log_event(sess["role"], sess["subject"], "profile_created", {"variant": p["capture"]["variant"]})
    return _public(store.get_profile(pid))


@app.post("/api/profiles/{pid}/estimate-basic")
def estimate_basic(pid: str, sess=Depends(session_dep)):
    p = _profile(pid, sess)
    ENGINE.estimate_basic(p)
    return _public(store.get_profile(pid))


# ---------------------------------------------------------------------------- feedback / orders
class FeedbackIn(BaseModel):
    product_id: str
    size: str
    overall: str = Field(pattern="^(too_small|good|too_large)$")
    regions: Optional[dict] = None
    channel: str = "online"


@app.post("/api/profiles/{pid}/feedback")
def feedback(pid: str, body: FeedbackIn, sess=Depends(session_dep)):
    p = _profile(pid, sess, staff_ok=True)
    if body.product_id not in ENGINE.by_id:
        raise HTTPException(404, "Product not found")
    auth.log_event(sess["role"], sess["subject"], "feedback", {"overall": body.overall, "channel": body.channel})
    return ENGINE.apply_feedback(p, body.product_id, body.size, body.overall, body.regions, body.channel)


class ReserveIn(BaseModel):
    product_id: str
    size: str
    location: str


@app.post("/api/profiles/{pid}/reserve")
def reserve(pid: str, body: ReserveIn, sess=Depends(session_dep)):
    p = _profile(pid, sess)
    rec = ENGINE.recommend(p, body.product_id, explain=False, with_risk=False)["recommended"]
    auth.log_event(sess["role"], sess["subject"], "order", {"followed_recommendation": rec == body.size, "location": body.location})
    return ENGINE.reserve(p, body.product_id, body.size, body.location)


# ---------------------------------------------------------------------------- agent
class ChatIn(BaseModel):
    message: str
    profile_id: Optional[str] = None
    product_id: Optional[str] = None
    city: Optional[str] = None
    thread_id: Optional[str] = None


@app.post("/api/agent/chat")
def chat(body: ChatIn, sess=Depends(session_dep)):
    if body.profile_id:
        _profile(body.profile_id, sess, staff_ok=True)
    if sess:
        auth.log_event(sess["role"], sess["subject"], "chat", {})
    # conversation memory is scoped to the signed-in subject, so threads can't leak across users
    thread = f"{(sess or {}).get('subject', 'anon')}:{body.thread_id[:64]}" if body.thread_id else None
    return AGENT.chat(body.message, body.profile_id, body.product_id, body.city, thread)


@app.get("/api/agent/graph")
def agent_graph():
    try:
        return {"mermaid": AGENT.graph.get_graph().draw_mermaid()}
    except Exception as e:
        return {"mermaid": None, "error": str(e)}


# ---------------------------------------------------------------------------- store mode
@app.get("/api/store/lookup")
def store_lookup(code: str, product_id: Optional[str] = None, store_id: Optional[str] = None, method: str = "fit_id",
                 sig: Optional[str] = None, sess=Depends(session_dep)):
    s = require(sess, "staff", "admin")
    pid = code.strip().upper()
    in_person = "qr" if auth.valid_sig(pid, sig) else None
    if sig and not in_person:
        raise HTTPException(403, "This QR code isn't a valid FitIQ profile code.")
    return _store_view(store.get_profile(pid), product_id, store_id or s.get("store_id"), in_person or method, s, in_person)


class FindCustomer(BaseModel):
    name: str
    phone: str
    product_id: Optional[str] = None
    store_id: Optional[str] = None


@app.post("/api/store/find")
def store_find(body: FindCustomer, sess=Depends(session_dep)):
    """Associate looks a customer up by name + phone when they don't remember their Fit ID."""
    s = require(sess, "staff", "admin")
    row = auth.find_customer(body.name, body.phone)
    if not row:
        raise HTTPException(404, "No customer found with that name and phone number")
    return _store_view(store.get_profile(row["profile_id"]), body.product_id, body.store_id or s.get("store_id"), "name_phone", s, "name_phone")


def _store_view(p, product_id, store_id, method, s, in_person=None):
    """in_person: 'qr' (customer showed their signed profile QR) or 'name_phone' (customer gave name + mobile)."""
    if not p:
        raise HTTPException(404, "No Fit Profile with that code")
    if in_person:
        if s["role"] == "staff":
            auth.grant_in_person(s["subject"], p["id"], in_person, store_id)
        access = {"qr": "Customer showed their Fit Profile QR", "name_phone": "Customer gave their name and mobile number"}[in_person]
    elif p.get("consent", {}).get("store_access"):
        access = "Customer allows look-up by Fit ID"
    elif s["role"] == "staff" and auth.active_grant(s["subject"], p["id"]):
        access = "In-person access earlier this visit"
    elif s["role"] == "admin":
        access = "Admin"
    else:
        raise HTTPException(403, NO_ACCESS_MSG)
    store.save_profile(p, "store_access", {"store_id": store_id, "product_id": product_id, "staff_id": s["subject"],
                                           "method": method, "basis": access})
    auth.log_event(s["role"], s["subject"], "store_lookup", {"store_id": store_id, "method": method})
    out = {"profile": _public(p), "access": {"basis": access, "method": method,
                                             "valid_hours": auth.GRANT_HOURS if in_person else None}}
    if product_id and product_id in ENGINE.by_id:
        city = ENGINE.stores.get(store_id, {}).get("city") or p.get("city")
        out["recommendation"] = ENGINE.recommend(p, product_id)
        prod = ENGINE._product(product_id)
        out["stock"] = {sz["label"]: ENGINE.stock(product_id, sz["label"], city) for sz in prod["sizes"]}
    return out


def _lan_ip() -> str | None:
    import socket
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sk:
            sk.connect(("10.255.255.255", 1))      # no packet is sent; just picks the outbound interface
            return sk.getsockname()[0]
    except Exception:
        return None


def _https_ready() -> bool:
    from .config import RUNTIME_DIR
    return (RUNTIME_DIR / "certs" / "cert.pem").exists()


def _public_base(request: Request) -> str:
    """Base URL a PHONE can open. Prefers HTTPS on the laptop's LAN IP (phone cameras require HTTPS)."""
    override = os.getenv("FITIQ_PUBLIC_URL")
    if override:
        return override.rstrip("/")
    host = request.url.hostname or ""
    ip = _lan_ip() if host in ("localhost", "127.0.0.1", "0.0.0.0") else host
    if _https_ready():
        return f"https://{ip or host}:{os.getenv('FITIQ_HTTPS_PORT', '8443')}"
    return f"{request.url.scheme}://{ip or host}:{request.url.port or 8000}"


@app.get("/api/qr/profile/{pid}")
def profile_qr(pid: str, request: Request, sess=Depends(session_dep)):
    """Signed Fit Profile QR. Customers get their own; admins any; staff only demo cards (QR kit)."""
    s = require(sess)
    p = store.get_profile(pid)
    if not p:
        raise HTTPException(404, "Fit Profile not found")
    ok = (s["role"] == "customer" and s["subject"] == p["id"]) or s["role"] == "admin" or (s["role"] == "staff" and p.get("demo"))
    if not ok:
        raise HTTPException(403, "You can't create a QR for this profile.")
    img = qrcode.make(f"{_public_base(request)}/#/store/lookup?code={p['id']}&sig={auth.profile_sig(p['id'])}", box_size=8, border=2)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return Response(buf.getvalue(), media_type="image/png", headers={"Cache-Control": "no-store"})


@app.get("/api/qr/info")
def qr_info(request: Request):
    return {"base_url": _public_base(request), "lan_ip": _lan_ip(), "https": _https_ready()}


@app.get("/api/qr")
def qr(request: Request, path: str):
    img = qrcode.make(f"{_public_base(request)}/#{path}", box_size=8, border=2)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return Response(buf.getvalue(), media_type="image/png")


# ---------------------------------------------------------------------------- admin
def _read(name):
    f = REPORTS_DIR / name
    return json.loads(f.read_text()) if f.exists() else None


@app.get("/api/admin/metrics")
def admin_metrics(sess=Depends(session_dep)):
    require(sess, "admin")
    return {"body": _read("body_model_metrics.json"), "fit": _read("fit_model_metrics.json"),
            "realworld": _read("realworld_metrics.json"), "counts": store.counts(),
            "insights": ENGINE.product_insights(), "outcomes": store.outcomes(50), "audit": store.audit_log(None, 30),
            "importance": ENGINE.fit.feature_importance() if ENGINE.fit_ok else {}}


@app.get("/api/admin/usage")
def admin_usage(include_simulated: bool = True, sess=Depends(session_dep)):
    require(sess, "admin")
    u = auth.usage_summary(include_simulated)
    u["counts"] = store.counts()
    u["model"] = {"fit_engine": "ml" if ENGINE.fit_ok else "rules_fallback", "return_model": ENGINE.rr is not None,
                  "llm_configured": llm.configured(), "catalog_products": len(ENGINE.catalog)}
    return u


@app.post("/api/admin/refresh-intelligence")
def refresh(sess=Depends(session_dep)):
    require(sess, "admin")
    return ENGINE.refresh_product_intelligence()


@app.post("/api/demo/reset")
def demo_reset(sess=Depends(session_dep)):
    require(sess, "admin")
    from .demo import build_demo
    return {"ok": True, "scenario": build_demo(ENGINE)}


# ---------------------------------------------------------------------------- frontend
if FRONTEND_DIST.exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")

    @app.get("/{full_path:path}")
    def spa(full_path: str):
        f = FRONTEND_DIST / full_path
        if full_path and f.is_file():
            return FileResponse(f)
        return FileResponse(FRONTEND_DIST / "index.html")
else:
    @app.get("/")
    def root():
        return JSONResponse({"message": "FitIQ API running. Build the frontend (frontend/: npm run build) to serve the UI."})
