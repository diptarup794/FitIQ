"""Unified Fit Profile store (SQLite for the demo; PostgreSQL in production).

Holds derived measurements only - never raw images. Every change is audit-logged, fit
outcomes are logged for retraining only with the customer's training consent, and a
profile can be fully deleted (right to erasure).
"""
from __future__ import annotations

import json
import secrets
import sqlite3
import threading
import time

from .config import DB_PATH

_lock = threading.Lock()
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def _conn():
    c = sqlite3.connect(DB_PATH, check_same_thread=False)
    c.row_factory = sqlite3.Row
    return c


def init():
    with _lock, _conn() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, created REAL, updated REAL, data TEXT);
        CREATE TABLE IF NOT EXISTS fit_outcomes (id INTEGER PRIMARY KEY AUTOINCREMENT, profile_id TEXT,
            product_id TEXT, size TEXT, overall TEXT, regions TEXT, channel TEXT, predicted TEXT, created REAL);
        CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, profile_id TEXT, event TEXT,
            detail TEXT, created REAL);
        CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, profile_id TEXT, product_id TEXT,
            size TEXT, channel TEXT, location TEXT, created REAL);
        """)


def new_code() -> str:
    return "FIT-" + "".join(secrets.choice(ALPHABET) for _ in range(5))


def save_profile(p: dict, event: str | None = None, detail: dict | None = None):
    now = time.time()
    p["updated"] = now
    with _lock, _conn() as c:
        c.execute("INSERT INTO profiles(id, created, updated, data) VALUES(?,?,?,?) "
                  "ON CONFLICT(id) DO UPDATE SET updated=excluded.updated, data=excluded.data",
                  (p["id"], p.get("created", now), now, json.dumps(p)))
        if event:
            c.execute("INSERT INTO audit(profile_id, event, detail, created) VALUES(?,?,?,?)",
                      (p["id"], event, json.dumps(detail or {}), now))
    return p


def get_profile(pid: str) -> dict | None:
    with _lock, _conn() as c:
        r = c.execute("SELECT data FROM profiles WHERE id=?", (pid.strip().upper(),)).fetchone()
    return json.loads(r["data"]) if r else None


def delete_profile(pid: str) -> bool:
    with _lock, _conn() as c:
        n = c.execute("DELETE FROM profiles WHERE id=?", (pid,)).rowcount
        c.execute("DELETE FROM fit_outcomes WHERE profile_id=?", (pid,))
        c.execute("DELETE FROM orders WHERE profile_id=?", (pid,))
        c.execute("INSERT INTO audit(profile_id, event, detail, created) VALUES(?,?,?,?)",
                  (pid, "profile_deleted", "{}", time.time()))
    return n > 0


def log_outcome(pid, product_id, size, overall, regions, channel, predicted):
    with _lock, _conn() as c:
        c.execute("INSERT INTO fit_outcomes(profile_id, product_id, size, overall, regions, channel, predicted, created)"
                  " VALUES(?,?,?,?,?,?,?,?)", (pid, product_id, size, overall, json.dumps(regions or {}), channel,
                                                json.dumps(predicted or {}), time.time()))


def log_order(pid, product_id, size, channel, location):
    with _lock, _conn() as c:
        c.execute("INSERT INTO orders(profile_id, product_id, size, channel, location, created) VALUES(?,?,?,?,?,?)",
                  (pid, product_id, size, channel, location, time.time()))


def outcomes(limit=500) -> list[dict]:
    with _lock, _conn() as c:
        rows = c.execute("SELECT * FROM fit_outcomes ORDER BY created DESC LIMIT ?", (limit,)).fetchall()
    return [dict(r) | {"regions": json.loads(r["regions"]), "predicted": json.loads(r["predicted"])} for r in rows]


def audit_log(pid: str | None = None, limit=50) -> list[dict]:
    with _lock, _conn() as c:
        if pid:
            rows = c.execute("SELECT * FROM audit WHERE profile_id=? ORDER BY created DESC LIMIT ?", (pid, limit)).fetchall()
        else:
            rows = c.execute("SELECT * FROM audit ORDER BY created DESC LIMIT ?", (limit,)).fetchall()
    return [dict(r) | {"detail": json.loads(r["detail"])} for r in rows]


def counts() -> dict:
    with _lock, _conn() as c:
        return {"profiles": c.execute("SELECT COUNT(*) FROM profiles").fetchone()[0],
                "fit_outcomes": c.execute("SELECT COUNT(*) FROM fit_outcomes").fetchone()[0],
                "orders": c.execute("SELECT COUNT(*) FROM orders").fetchone()[0]}
