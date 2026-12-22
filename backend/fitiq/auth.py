"""Role-based access: customers (name + phone), store staff (employee ID + PIN), admins.

* Phone numbers are never stored in clear text: a salted SHA-256 hash is the lookup key and
  only a masked form (******0001) is kept for display. Staff never see the full number.
* Staff / admin secrets are PBKDF2-hashed. Sessions are random bearer tokens (12 h).
* All accounts seeded here are DUMMY demo accounts with fictitious names and numbers.
* Production note: customer login would add an OTP to the phone; the demo uses name + phone.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
import time
from collections import defaultdict, deque

from fastapi import Header, HTTPException

from .store import _conn, _lock

PHONE_SALT = "fitiq-demo-phone-salt"
SESSION_TTL = 12 * 3600

DEMO_CUSTOMERS = [  # fictitious people, numbers in an unallocated demo range
    {"profile_id": "FIT-DEMO1", "name": "Aarav Sen", "phone": "9000000001"},
    {"profile_id": "FIT-DEMO2", "name": "Meera Iyer", "phone": "9000000002"},
    {"profile_id": "FIT-DEMO3", "name": "Rohan Das", "phone": "9000000003"},
    {"profile_id": "FIT-DEMO4", "name": "Priya Nair", "phone": "9000000004"},
]
DEMO_STAFF = [
    {"id": "EMP1001", "name": "Store Associate A", "store_id": "ST-KOL-01", "pin": "1234"},
    {"id": "EMP1002", "name": "Store Associate B", "store_id": "ST-KOL-02", "pin": "1234"},
    {"id": "EMP2001", "name": "Store Associate C", "store_id": "ST-MUM-01", "pin": "1234"},
    {"id": "EMP2002", "name": "Store Associate D", "store_id": "ST-MUM-02", "pin": "1234"},
]
DEMO_ADMINS = [{"id": "ADMIN01", "name": "FitIQ Admin", "password": "admin@123"}]


# ---------------------------------------------------------------------------- helpers
def norm_phone(phone: str) -> str:
    digits = re.sub(r"\D", "", phone or "")
    return digits[-10:]


def phone_hash(phone: str) -> str:
    return hashlib.sha256(f"{PHONE_SALT}:{norm_phone(phone)}".encode()).hexdigest()


def mask_phone(phone: str) -> str:
    p = norm_phone(phone)
    return "******" + p[-4:] if len(p) >= 4 else "******"


def norm_name(name: str) -> str:
    return " ".join((name or "").lower().split())


def name_matches(given: str, stored: str) -> bool:
    g, s = norm_name(given), norm_name(stored)
    return bool(g) and (g == s or g.split()[0] == s.split()[0])


def _pbkdf2(secret: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", secret.encode(), salt.encode(), 120_000).hex()


# ---------------------------------------------------------------------------- schema / seed
def init():
    with _lock, _conn() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS customer_index (phone_hash TEXT PRIMARY KEY, profile_id TEXT, name TEXT, phone_masked TEXT);
        CREATE TABLE IF NOT EXISTS staff (id TEXT PRIMARY KEY, name TEXT, role TEXT, store_id TEXT, salt TEXT, secret_hash TEXT);
        CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, role TEXT, subject TEXT, name TEXT, store_id TEXT, created REAL, expires REAL);
        CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, role TEXT, subject TEXT, kind TEXT,
            detail TEXT, simulated INTEGER DEFAULT 0);
        CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
        """)
        for s in DEMO_STAFF:
            salt = secrets.token_hex(8)
            c.execute("INSERT OR IGNORE INTO staff VALUES(?,?,?,?,?,?)", (s["id"], s["name"], "staff", s["store_id"], salt, _pbkdf2(s["pin"], salt)))
        for a in DEMO_ADMINS:
            salt = secrets.token_hex(8)
            c.execute("INSERT OR IGNORE INTO staff VALUES(?,?,?,?,?,?)", (a["id"], a["name"], "admin", None, salt, _pbkdf2(a["password"], salt)))


def register_customer(profile_id: str, name: str, phone: str):
    if len(norm_phone(phone)) != 10:
        raise HTTPException(400, "Please enter a 10-digit mobile number.")
    if not norm_name(name):
        raise HTTPException(400, "Please enter your name.")
    h = phone_hash(phone)
    with _lock, _conn() as c:
        row = c.execute("SELECT profile_id FROM customer_index WHERE phone_hash=?", (h,)).fetchone()
        if row and row["profile_id"] != profile_id:
            raise HTTPException(409, "This phone number already has a Fit Profile - please sign in instead.")
        c.execute("INSERT OR REPLACE INTO customer_index VALUES(?,?,?,?)", (h, profile_id, name.strip(), mask_phone(phone)))


def unregister_customer(profile_id: str):
    with _lock, _conn() as c:
        c.execute("DELETE FROM customer_index WHERE profile_id=?", (profile_id,))


def find_customer(name: str, phone: str) -> dict | None:
    with _lock, _conn() as c:
        row = c.execute("SELECT * FROM customer_index WHERE phone_hash=?", (phone_hash(phone),)).fetchone()
    if row and name_matches(name, row["name"]):
        return dict(row)
    return None


def customer_identity(profile_id: str) -> dict | None:
    with _lock, _conn() as c:
        row = c.execute("SELECT name, phone_masked FROM customer_index WHERE profile_id=?", (profile_id,)).fetchone()
    return dict(row) if row else None


# ---------------------------------------------------------------------------- sessions
_attempts: dict[str, deque] = defaultdict(lambda: deque(maxlen=10))


def _throttle(key: str):
    q = _attempts[key]
    now = time.time()
    while q and now - q[0] > 300:
        q.popleft()
    if len(q) >= 8:
        raise HTTPException(429, "Too many attempts - please wait a few minutes.")
    q.append(now)


def _new_session(role, subject, name, store_id=None) -> dict:
    tok = secrets.token_urlsafe(24)
    now = time.time()
    with _lock, _conn() as c:
        c.execute("INSERT INTO sessions VALUES(?,?,?,?,?,?,?)", (tok, role, subject, name, store_id, now, now + SESSION_TTL))
    log_event(role, subject, "login", {})
    return {"token": tok, "role": role, "subject": subject, "name": name, "store_id": store_id}


def login_customer(name: str, phone: str) -> dict:
    _throttle("c:" + norm_phone(phone))
    row = find_customer(name, phone)
    if not row:
        raise HTTPException(401, "We couldn't find a Fit Profile with that name and phone number.")
    return _new_session("customer", row["profile_id"], row["name"])


def login_staff(emp_id: str, secret: str, role: str) -> dict:
    _throttle("s:" + (emp_id or "").upper())
    with _lock, _conn() as c:
        row = c.execute("SELECT * FROM staff WHERE id=? AND role=?", ((emp_id or "").strip().upper(), role)).fetchone()
    if not row or not hmac.compare_digest(row["secret_hash"], _pbkdf2(secret or "", row["salt"])):
        raise HTTPException(401, "Invalid ID or PIN." if role == "staff" else "Invalid admin ID or password.")
    return _new_session(role, row["id"], row["name"], row["store_id"])


def session_for_new_customer(profile_id: str, name: str) -> dict:
    return _new_session("customer", profile_id, name)


def get_session(token: str | None) -> dict | None:
    if not token:
        return None
    with _lock, _conn() as c:
        row = c.execute("SELECT * FROM sessions WHERE token=?", (token,)).fetchone()
    if not row or row["expires"] < time.time():
        return None
    return dict(row)


def logout(token: str):
    with _lock, _conn() as c:
        c.execute("DELETE FROM sessions WHERE token=?", (token,))


def session_dep(authorization: str | None = Header(default=None)) -> dict | None:
    tok = authorization.split(" ", 1)[1] if authorization and authorization.lower().startswith("bearer ") else None
    return get_session(tok)


def require(sess: dict | None, *roles: str) -> dict:
    if not sess:
        raise HTTPException(401, "Please sign in.")
    if roles and sess["role"] not in roles:
        raise HTTPException(403, "Your account doesn't have access to this.")
    return sess


# ---------------------------------------------------------------------------- usage + efficiency telemetry
def log_event(role, subject, kind, detail=None, ts=None, simulated=0):
    with _lock, _conn() as c:
        c.execute("INSERT INTO events(ts, role, subject, kind, detail, simulated) VALUES(?,?,?,?,?,?)",
                  (ts or time.time(), role, subject, kind, json.dumps(detail or {}), simulated))


LATENCY: dict[str, deque] = defaultdict(lambda: deque(maxlen=2000))
REQUESTS: dict[str, int] = defaultdict(int)
ERRORS: dict[str, int] = defaultdict(int)


def record_latency(route: str, ms: float, status: int):
    LATENCY[route].append(ms)
    REQUESTS[route] += 1
    if status >= 500:
        ERRORS[route] += 1


def seed_simulated_usage(days=14, seed=7):
    """Background demo activity so the admin dashboard isn't empty. Flagged simulated=1."""
    import numpy as np
    with _lock, _conn() as c:
        if c.execute("SELECT COUNT(*) FROM events WHERE simulated=1").fetchone()[0]:
            return
    rng = np.random.default_rng(seed)
    now = time.time()
    stores = [s["store_id"] for s in DEMO_STAFF]
    rows = []
    for d in range(days, 0, -1):
        day0 = now - d * 86400
        growth = 1 + (days - d) / days
        n_cust = int(rng.poisson(40 * growth))
        for _ in range(n_cust):
            ts = day0 + rng.uniform(9, 22) * 3600
            subj = f"SIM-{rng.integers(1, 400):04d}"
            rows.append((ts, "customer", subj, "login", "{}", 1))
            for _ in range(int(rng.poisson(3))):
                rows.append((ts + rng.uniform(0, 1800), "customer", subj, "recommendation", json.dumps({"engine": "ml"}), 1))
            if rng.random() < 0.35:
                rows.append((ts + rng.uniform(0, 1800), "customer", subj, "chat", "{}", 1))
            if rng.random() < 0.18:
                rows.append((ts + 2000, "customer", subj, "order", json.dumps({"followed_recommendation": bool(rng.random() < 0.8)}), 1))
            if rng.random() < 0.10:
                rows.append((ts + 5000, "customer", subj, "feedback", json.dumps({"overall": rng.choice(["good", "good", "good", "too_small", "too_large"])}), 1))
            if rng.random() < 0.25:
                rows.append((ts + rng.uniform(0, 600), "customer", subj, "profile_created", json.dumps({"variant": rng.choice(["photo_fs", "photo_f", "basic"], p=[.55, .15, .3])}), 1))
        for st in stores:
            for _ in range(int(rng.poisson(6 * growth))):
                rows.append((day0 + rng.uniform(10, 21) * 3600, "staff", st, "store_lookup", json.dumps({"store_id": st, "method": rng.choice(["fit_id", "name_phone", "qr"])}), 1))
    with _lock, _conn() as c:
        c.executemany("INSERT INTO events(ts, role, subject, kind, detail, simulated) VALUES(?,?,?,?,?,?)", rows)


def usage_summary(include_simulated=True) -> dict:
    import numpy as np
    where = "" if include_simulated else "WHERE simulated=0"
    with _lock, _conn() as c:
        rows = c.execute(f"SELECT ts, role, subject, kind, detail, simulated FROM events {where}").fetchall()
        active = c.execute("SELECT role, COUNT(*) FROM sessions WHERE expires>? GROUP BY role", (time.time(),)).fetchall()
    now = time.time()
    days = {}
    kinds = defaultdict(int)
    store_lookups = defaultdict(int)
    lookup_methods = defaultdict(int)
    capture = defaultdict(int)
    orders = followed = 0
    fb = defaultdict(int)
    live = 0
    for r in rows:
        d = time.strftime("%Y-%m-%d", time.localtime(r["ts"]))
        days.setdefault(d, defaultdict(int))[r["kind"]] += 1
        kinds[r["kind"]] += 1
        live += 0 if r["simulated"] else 1
        det = json.loads(r["detail"] or "{}")
        if r["kind"] == "store_lookup":
            store_lookups[det.get("store_id", "?")] += 1
            lookup_methods[det.get("method", "fit_id")] += 1
        if r["kind"] == "profile_created":
            capture[det.get("variant", "basic")] += 1
        if r["kind"] == "order":
            orders += 1
            followed += bool(det.get("followed_recommendation"))
        if r["kind"] == "feedback":
            fb[det.get("overall", "?")] += 1
    customers_7d = len({r["subject"] for r in rows if r["role"] == "customer" and r["ts"] > now - 7 * 86400})
    lat = {}
    for route, q in LATENCY.items():
        a = np.array(q)
        lat[route] = {"requests": REQUESTS[route], "errors": ERRORS[route], "p50_ms": round(float(np.percentile(a, 50)), 1),
                      "p95_ms": round(float(np.percentile(a, 95)), 1), "max_ms": round(float(a.max()), 1)}
    return {
        "totals": dict(kinds), "live_events": live, "simulated_included": include_simulated,
        "active_sessions": {r[0]: r[1] for r in active}, "customers_active_7d": customers_7d,
        "daily": [{"day": d, **v} for d, v in sorted(days.items())][-21:],
        "store_lookups": dict(store_lookups), "lookup_methods": dict(lookup_methods), "capture_modes": dict(capture),
        "orders": orders, "orders_following_recommendation": followed, "feedback": dict(fb),
        "latency": dict(sorted(lat.items(), key=lambda kv: -kv[1]["requests"])),
    }


# ---------------------------------------------------------------------------- in-person consent
# Showing your Fit Profile QR, or telling an associate your name + mobile, IS consent for that
# visit. The QR carries an HMAC signature so a typed Fit ID can't impersonate a scanned card.
GRANT_HOURS = 2


def _qr_secret() -> bytes:
    from .config import RUNTIME_DIR
    f = RUNTIME_DIR / "qr_secret.key"
    if not f.exists():
        f.write_text(secrets.token_hex(32))
    return f.read_text().strip().encode()


def profile_sig(profile_id: str) -> str:
    return hmac.new(_qr_secret(), profile_id.upper().encode(), hashlib.sha256).hexdigest()[:16]


def valid_sig(profile_id: str, sig: str | None) -> bool:
    return bool(sig) and hmac.compare_digest(profile_sig(profile_id), sig.strip().lower())


def _grants_table():
    with _lock, _conn() as c:
        c.execute("CREATE TABLE IF NOT EXISTS store_grants (staff_id TEXT, profile_id TEXT, method TEXT, store_id TEXT, "
                  "created REAL, expires REAL, PRIMARY KEY(staff_id, profile_id))")


def grant_in_person(staff_id: str, profile_id: str, method: str, store_id: str | None):
    _grants_table()
    now = time.time()
    with _lock, _conn() as c:
        c.execute("INSERT OR REPLACE INTO store_grants VALUES(?,?,?,?,?,?)",
                  (staff_id, profile_id, method, store_id, now, now + GRANT_HOURS * 3600))


def active_grant(staff_id: str, profile_id: str) -> dict | None:
    _grants_table()
    with _lock, _conn() as c:
        row = c.execute("SELECT * FROM store_grants WHERE staff_id=? AND profile_id=? AND expires>?",
                        (staff_id, profile_id, time.time())).fetchone()
    return dict(row) if row else None


def clear_grants():
    _grants_table()
    with _lock, _conn() as c:
        c.execute("DELETE FROM store_grants")
