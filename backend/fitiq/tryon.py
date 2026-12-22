"""Photo-real look on the mannequin.

The browser renders the shopper's mannequin (their own measurements, identical for every size) wearing the selected
size as plain grey cloth - so the picture already has that size's exact outline. A local image try-on model
(FASHN VTON v1.5, Apache-2.0, run in a separate worker process - scripts/tryon_worker.py) then dresses that picture
with the real AW-26 garment from the catalogue photo: real fabric, print, drape and shading, on the mannequin.

Only the rendered mannequin and Pantaloons catalogue images are used; no customer photo.

When a Gemini API key is configured (gemini_tryon.py) the look is painted by the Gemini image API instead, from four
sides (front, left, back, right) in parallel - ~10-20 s, nothing heavy runs on this machine - and the local model is
not loaded at all. The catalogue photo and the mannequin renders are sent to Google; no personal details.
"""
from __future__ import annotations

import hashlib
import json
import subprocess
import threading
import time
from pathlib import Path

import cv2
import numpy as np

from . import gemini_tryon, overlay_tryon
from .config import RUNTIME_DIR

VERSION = 7
ROOT = Path(__file__).resolve().parents[2]
PY = ROOT / ".venv-tryon" / "bin" / "python"
WORKER = ROOT / "scripts" / "tryon_worker.py"
WEIGHTS = ROOT / "runtime" / "tryon" / "weights" / "model.safetensors"
CACHE = RUNTIME_DIR / "tryon_cache"
SHOTS = RUNTIME_DIR / "tryon_shots"
for d in (CACHE, SHOTS):
    d.mkdir(parents=True, exist_ok=True)
MAX_BYTES = 3_000_000
CANCEL = RUNTIME_DIR / "tryon_cancel"
REMOTE = RUNTIME_DIR / "tryon_remote.json"             # {"url", "token"}: a GPU server (scripts/colab/), see remote()


def remote() -> dict | None:
    """The remote GPU try-on server, if one is set up (scripts/tryon_remote.sh writes the file; read on every job)."""
    try:
        r = json.loads(REMOTE.read_text())
        u = str(r.get("url", ""))
        return r if (u.startswith("https://") or u.startswith("http://127.0.0.1")) and r.get("token") else None
    except Exception:
        return None


def _run_remote(r: dict, job: dict) -> dict:
    """Send one job to the GPU server; writes the picture + layer mask like the local worker."""
    import base64
    import time as _t
    import httpx
    t = _t.time()
    with open(job["person"], "rb") as pf, open(job["garment"], "rb") as gf:
        resp = httpx.post(r["url"].rstrip("/") + "/tryon", headers={"X-Token": r["token"]}, timeout=120,
                          files={"person": ("p.jpg", pf, "image/jpeg"), "garment": ("g.jpg", gf, "image/jpeg")},
                          data={"category": job["category"]})
    resp.raise_for_status()
    d = resp.json()
    out = Path(job["out"])
    seg = out.with_name(out.stem + ".seg.png")
    seg.with_suffix(".tmp").write_bytes(base64.b64decode(d["seg"]))
    seg.with_suffix(".tmp").replace(seg)
    tmp = out.with_suffix(".tmp.jpg")
    tmp.write_bytes(base64.b64decode(d["image"]))
    tmp.replace(out)
    return {"id": job["id"], "ok": True, "seconds": round(_t.time() - t, 1), "gpu_seconds": d.get("seconds"), "remote": True}


def category_of(product: dict) -> str:
    if product["group"] == "bottom":
        return "bottoms"
    if product["group"] == "dress":
        return "one-pieces"
    if "kurta" in product["category"]:
        # long kurtas (to the knee): the whole grey shape is the garment. Short, shirt-like kurtas paint cleanly as
        # tops - as one-pieces the model also repaints the trousers (ghost legs); long ones as tops leave a
        # see-through band below the hip.
        m = next((s["measurements"] for s in product["sizes"] if s["measurements"].get("length")), {})
        return "one-pieces" if m.get("length", 100) >= 90 else "tops"
    return "tops"


class _Worker:
    """One long-lived worker (the model loads once, ~10 s), fed one job at a time."""

    def __init__(self):
        self.proc = None
        self.queue: list[dict] = []
        self.pending: set[str] = set()
        self.failed: dict[str, str] = {}
        self.cv = threading.Condition()
        self.thread = None
        self.start_lock = threading.Lock()
        self.current: dict | None = None                  # the job on the GPU now
        self.remote_down_until = 0.0

    def available(self) -> bool:
        return bool(remote()) or (PY.exists() and WORKER.exists() and WEIGHTS.exists())

    def _start(self):
        self.proc = subprocess.Popen([str(PY), "-I", str(WORKER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL, text=True, bufsize=1, cwd=str(ROOT))
        for line in self.proc.stdout:
            try:
                if json.loads(line).get("ready"):
                    return
            except json.JSONDecodeError:
                continue
        raise RuntimeError("try-on worker exited during start-up")

    def _stop_local(self):
        with self.start_lock:
            if self.proc is not None and self.proc.poll() is None:
                self.proc.terminate()
                self.proc = None

    def _ensure(self):
        with self.start_lock:
            if self.proc is None or self.proc.poll() is not None:
                self._start()

    def _run(self):
        while True:
            with self.cv:
                while not self.queue:
                    self.cv.wait()
                job = self.queue.pop(0)
            r = remote()
            if r and time.time() > self.remote_down_until:
                try:
                    self.current = job
                    res = _run_remote(r, job)
                    self._stop_local()                 # the GPU server does the work: free the laptop's memory
                    print(f"[tryon] {job['id']} {res['seconds']}s remote (gpu {res.get('gpu_seconds')}s) queue={len(self.queue)}", flush=True)
                    with self.cv:
                        self.pending.discard(job["id"])
                    self.current = None
                    continue
                except Exception as e:                 # unreachable / Colab stopped: use the laptop for a minute
                    print(f"[tryon] remote failed ({str(e)[:120]}) - falling back to this machine", flush=True)
                    self.remote_down_until = time.time() + 60
                    self.current = None
            try:
                self._ensure()
                CANCEL.unlink(missing_ok=True)
                self.current = job
                self.proc.stdin.write(json.dumps(job) + "\n")
                self.proc.stdin.flush()
                res = {}
                for line in self.proc.stdout:
                    try:
                        res = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if res.get("id") == job["id"]:
                        break
                if not res.get("ok") and "cancelled" in str(res.get("error")):
                    with self.cv:                        # interrupted for a shopper who is waiting: try again later
                        self.queue.append(job)
                        self.pending.add(job["id"])
                elif not res.get("ok"):
                    self.failed[job["id"]] = res.get("error", "worker stopped")
                print(f"[tryon] {job['id']} {res.get('seconds')}s queue={len(self.queue)}"
                      + ("" if res.get("ok") else f" error={str(res.get('error'))[:160]}"), flush=True)
            except Exception as e:
                self.failed[job["id"]] = str(e)[:300]
                self.proc = None
            finally:
                self.current = None
                with self.cv:
                    if job not in self.queue:
                        self.pending.discard(job["id"])

    def warm(self):
        """Load the model in the background at server start, so the first look doesn't wait for it."""
        def go():
            try:
                self._ensure()
            except Exception:
                self.proc = None
        if gemini_tryon.configured():
            print("[tryon] Gemini image API configured: looks are painted there (4 views); local model not loaded", flush=True)
            return
        if self.available() and not remote():
            threading.Thread(target=go, daemon=True).start()

    def submit(self, job: dict, front: bool = True):
        with self.cv:
            if job["id"] in self.pending:
                if front:                                # the shopper is looking at it now: move it to the front
                    for i, j in enumerate(self.queue):
                        if j["id"] == job["id"]:
                            j["background"] = False
                            self.queue.insert(0, self.queue.pop(i))
                            self._demote_others(job["id"])
                            self._interrupt_background()
                            break
                return
            self.pending.add(job["id"])
            self.failed.pop(job["id"], None)
            (self.queue.insert(0, job) if front else self.queue.append(job))   # prefetch (other sizes) waits
            if front:
                self._demote_others(job["id"])
                self._interrupt_background()
            if self.thread is None:
                self.thread = threading.Thread(target=self._run, daemon=True)
                self.thread.start()
            self.cv.notify()

    def _demote_others(self, keep: str):
        """Only the picture the shopper is looking at right now is urgent: older waiting requests (a size or page
        they have left) move behind it as background work. Called with the queue lock held."""
        for j in self.queue:
            if j["id"] != keep and not j.get("background"):
                j["background"] = True
        cur = self.current
        if cur is not None and cur["id"] != keep:
            cur["background"] = True

    def _interrupt_background(self):
        """A shopper is waiting: stop a background (prefetch) job on the GPU within a step; it is re-queued."""
        cur = self.current
        if cur is not None and cur.get("background"):
            CANCEL.touch()

    def position(self, job_id: str) -> int:
        with self.cv:
            ids = [j["id"] for j in self.queue]
        return ids.index(job_id) + 1 if job_id in ids else 0


POOL = _Worker()


def key_for(pid: str, size: str, sig: str) -> str:
    """Cache key from what the picture depends on (product, size, body measurements, garment shape) - not the pixels,
    which differ slightly between graphics cards, so a precomputed look is found from any browser."""
    return hashlib.sha1(f"{pid}|{size}|{VERSION}|{sig}".encode()).hexdigest()[:24]


def out_path(key: str) -> Path:
    return CACHE / f"m_{key}.jpg"


# ------------------------------------------------------------------ Gemini: four views per look
G_VIEWS = 4
_GPOOL = None
_g_pending: set[str] = set()
_g_failed: dict[str, str] = {}
_g_lock = threading.Lock()


def g_path(key: str, view: int, seg: bool = False) -> Path:
    return CACHE / (f"g_{key}_v{view}.seg.png" if seg else f"g_{key}_v{view}.jpg")


def _g_status(key: str) -> dict | None:
    have = [g_path(key, v).exists() for v in range(G_VIEWS)]
    with _g_lock:
        pending, failed = key in _g_pending, _g_failed.get(key)
    if have[0] and (all(have) or not pending):               # done (a side view that failed twice is left out)
        views = [{"view": v, "yaw": v * 90, "url": f"/api/tryon/{key}.v{v}.jpg", "seg": f"/api/tryon/{key}.v{v}.seg.png"}
                 for v in range(G_VIEWS) if have[v]]
        return {"key": key, "status": "ready", "url": views[0]["url"], "seg": views[0]["seg"], "views": views}
    if pending:
        return {"key": key, "status": "pending", "queue": 1, "done": sum(have)}
    if failed:
        return {"key": key, "status": "failed", "error": failed}
    return None


def _g_run(key: str, product: dict, garment: Path, shots: list[Path], ids: list[Path], engine: str = "gemini",
           joints: list[dict] | None = None, height: float = 170.0):
    t = time.time()
    lower = product["group"] == "bottom"
    if engine == "overlay":
        # one job: the side / back views are painted from the front's fabric
        futs = [_GPOOL.submit(overlay_tryon.paint_views, shots, ids, joints or [], product, height,
                              [g_path(key, v) for v in range(G_VIEWS)], [g_path(key, v, True) for v in range(G_VIEWS)])]
    else:
        futs = [_GPOOL.submit(gemini_tryon.paint_view, shots[v], ids[v], garment, product, v, g_path(key, v), g_path(key, v, True), lower)
                for v in range(G_VIEWS)]
    errs = []
    for v, f in enumerate(futs):
        try:
            f.result()
        except Exception as e:                                # noqa: BLE001
            errs.append(f"view {v}: {e}")
    with _g_lock:
        _g_pending.discard(key)
        if not g_path(key, 0).exists():
            _g_failed[key] = "; ".join(errs)[:400] or "no image"
    print(f"[tryon] {engine} {key} {round(time.time() - t, 1)}s views={G_VIEWS - len(errs)}/{G_VIEWS}"
          + (f" errors: {'; '.join(errs)[:300]}" if errs else ""), flush=True)


def _g_request(product: dict, size: str, views: list[tuple[bytes, bytes]], sig: str, garment_image: Path,
               engine: str = "gemini", joints: list[dict] | None = None) -> dict:
    global _GPOOL
    key = key_for(product["id"], size, sig + ("|gemini4" if engine == "gemini" else f"|{overlay_tryon.VERSION}"))
    st = _g_status(key)
    if st and st["status"] in ("ready", "pending"):
        return st
    shots, idp = [], []
    for v, (shot, ids) in enumerate(views):
        img = _decode(shot)
        idm = cv2.imdecode(np.frombuffer(ids, np.uint8), cv2.IMREAD_COLOR)
        if idm is None or idm.shape[:2] != img.shape[:2]:
            raise ValueError("bad id picture")
        sp, ip = SHOTS / f"g_{key}_v{v}.jpg", SHOTS / f"g_{key}_v{v}.ids.png"
        cv2.imwrite(str(sp), img, [cv2.IMWRITE_JPEG_QUALITY, 95])        # re-encoded: only pixels are kept
        cv2.imwrite(str(ip), idm)
        shots.append(sp); idp.append(ip)
    if joints:
        (SHOTS / f"g_{key}.joints.json").write_text(json.dumps(joints))
    with open(CACHE / "index.jsonl", "a") as f:
        f.write(json.dumps({"key": key, "pid": product["id"], "size": size, "gender": product["gender"], "engine": engine,
                            "body": json.loads(sig).get("b") if sig.startswith("{") else None}) + "\n")
    with _g_lock:
        if _GPOOL is None:
            from concurrent.futures import ThreadPoolExecutor
            _GPOOL = ThreadPoolExecutor(max_workers=8, thread_name_prefix="gemini")
        _g_pending.add(key)
        _g_failed.pop(key, None)
    try:
        height = float(json.loads(sig)["b"][1])
    except Exception:
        height = 170.0
    threading.Thread(target=_g_run, args=(key, product, Path(garment_image).resolve(), shots, idp, engine, joints, height), daemon=True).start()
    return _g_status(key)


def _decode(shot: bytes) -> np.ndarray:
    if len(shot) > MAX_BYTES:
        raise ValueError("image too large")
    img = cv2.imdecode(np.frombuffer(shot, np.uint8), cv2.IMREAD_COLOR)
    if img is None or min(img.shape[:2]) < 256 or max(img.shape[:2]) > 2048:
        raise ValueError("not a mannequin render")
    return img


def _ready_urls(key: str) -> dict:
    """Picture and cut-out addresses, versioned by file time so a redone picture or refined cut-out is never stale."""
    p = out_path(key)
    v = int(p.stat().st_mtime)
    seg = p.with_name(p.stem + ".seg.png")
    matte = p.with_name(p.stem + ".matte.png")
    return {"url": f"/api/tryon/{key}.jpg?v={v}",
            "seg": f"/api/tryon/{key}.seg.png?v={v}" if seg.exists() else None,
            "matte": f"/api/tryon/{key}.matte.png?v={v}" if matte.exists() else None,
            "hd": f"/api/tryon/{key}.hd.webp?v={v}" if matte.exists() else None}


_KEY_INFO: dict = {}         # live requests outside the library: key -> (product, size)
_LIB = {"mtime": None, "by_key": {}, "by_pid": {}}
SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "2XL", "XXL", "3XL", "4XL"]


def _library() -> dict:
    f = CACHE / "library.json"
    try:
        mt = f.stat().st_mtime
    except OSError:
        return _LIB
    if mt != _LIB["mtime"]:
        lib = json.loads(f.read_text())
        by_pid: dict = {}
        for ps, k in lib.items():
            pid, size = ps.split("|", 1)
            by_pid.setdefault(pid, {})[size] = k
        _LIB.update(mtime=mt, by_key={k: tuple(ps.split("|", 1)) for ps, k in lib.items()}, by_pid=by_pid)
    return _LIB


def _size_rank(s: str) -> float:
    if s in SIZE_ORDER:
        return SIZE_ORDER.index(s) * 2.0
    try:
        return float(s) / 2.0 - 10        # waist sizes 28-40, two inches a step
    except ValueError:
        return 0.0


HQ_SINCE = 1797260849      # pictures painted with guidance (true prints and colours) from this time on


def is_hq(key: str) -> bool:
    p = out_path(key)
    return p.exists() and p.stat().st_mtime >= HQ_SINCE


def fallback_for(pid: str, size: str, include_same: bool = False) -> dict | None:
    """The best picture of the same product already made: true-colour pictures first, then the nearest size."""
    sizes = _library()["by_pid"].get(pid, {})
    ready = [(not is_hq(k), abs(_size_rank(s) - _size_rank(size)), s, k) for s, k in sizes.items()
             if (include_same or s != size) and out_path(k).exists()]
    if not ready:
        return None
    _, _, s, k = min(ready)
    return {"size": s, "key": k, **_ready_urls(k)}


def status(key: str, pid: str | None = None, size: str | None = None) -> dict:
    g = _g_status(key)
    if g:
        return g
    if out_path(key).exists():
        return {"key": key, "status": "ready", **_ready_urls(key)}
    if key in POOL.failed:
        st = {"key": key, "status": "failed", "error": POOL.failed[key]}
    elif key in POOL.pending:
        st = {"key": key, "status": "pending", "queue": POOL.position(key)}
    else:
        st = {"key": key, "status": "unknown"}
    if pid is None:
        pid, size = _library()["by_key"].get(key) or _KEY_INFO.get(key) or (None, None)
    if pid:
        fb = fallback_for(pid, size)
        if fb:
            st["fallback"] = fb
    return st


def request(product: dict, size: str, shot: bytes, sig: str, garment_image: Path | None, prefetch: bool = False,
            views: list[tuple[bytes, bytes]] | None = None, joints: list[dict] | None = None) -> dict:
    """Queue (or return) the photo-real image of `product` in `size` on the rendered mannequin `shot`.
    `views`: (render, id picture) for front / left / back / right - used with the Gemini API."""
    if len(sig) > 4000:
        raise ValueError("bad signature")
    if views and len(views) == G_VIEWS and garment_image:
        # Gemini when a key is set; otherwise the instant photo overlay (overlay_tryon.py) - never the slow local model
        engine = "gemini" if gemini_tryon.configured() else "overlay"
        return _g_request(product, size, views, sig, garment_image, engine, joints)
    img = _decode(shot)
    key = key_for(product["id"], size, sig)
    st = status(key, product["id"], size)
    if st["status"] == "ready" and (is_hq(key) or prefetch):
        return st
    # instant: a shopper never waits for the model. The nearest size already made is the answer (the fit labels
    # still describe the shopper's size); new pictures are only painted when a product has none at all
    fb = None if prefetch else fallback_for(product["id"], size, include_same=True)
    if fb and fb["key"] != key:
        return {**fb, "status": "ready", "substitute": True}
    if st["status"] == "ready":
        return st
    if st["status"] == "pending":
        if not prefetch:
            POOL.submit({"id": key}, front=True)
        return status(key, product["id"], size)
    if not POOL.available() or not garment_image:
        return {**st, "status": "unavailable"}
    with open(CACHE / "index.jsonl", "a") as f:          # which product / size each picture is (for review)
        f.write(json.dumps({"key": key, "pid": product["id"], "size": size, "gender": product["gender"],
                            "body": json.loads(sig).get("b") if sig.startswith("{") else None}) + "\n")
    person = SHOTS / f"{key}.jpg"
    cv2.imwrite(str(person), img, [cv2.IMWRITE_JPEG_QUALITY, 95])     # re-encoded: only pixels are kept
    POOL.submit({"id": key, "person": str(person), "garment": str(Path(garment_image).resolve()),
                 "category": category_of(product), "out": str(out_path(key)), "background": prefetch,
                 "seg": '"still":1' not in sig}, front=not prefetch)
    _KEY_INFO[key] = (product["id"], size)
    return status(key, product["id"], size)


def lookup(pid: str, size: str) -> dict:
    """The library picture for a product in a size, without rendering anything: true-colour first, then the nearest
    size. Pictures are on standard bodies graded to each size, so they are shared by every shopper (new demo profiles
    included); the fit itself always comes from the shopper's own measurements."""
    fb = fallback_for(pid, size, include_same=True)
    if not fb:
        return {"status": "none"}
    return {**fb, "status": "ready", "substitute": fb["size"] != size}


def redo(product: dict, key: str, seed: int, background: bool = False) -> dict:
    """Paint a finished picture again with another seed (a reviewer found a flaw in it); same mannequin shot."""
    person = SHOTS / f"{key}.jpg"
    from . import garment_vision
    garment = garment_vision.image_path(product)
    if not key.isalnum() or not person.exists() or not garment:
        return {"key": key, "status": "unknown"}
    POOL.submit({"id": key, "person": str(person), "garment": str(Path(garment).resolve()), "category": category_of(product),
                 "out": str(out_path(key)), "background": background, "seg": False, "seed": int(seed)}, front=not background)
    return status(key)


def refined_matte(key: str) -> Path | None:
    """The cut-out of the figure for the showroom stage, robust to the parser's slips: the parser's person mask, plus
    anything that clearly differs from the plain studio background, with enclosed holes filled (a V-neck the parser
    called background showed the dark showroom through the chest). Real gaps - between an arm and the body - stay
    open: they are background-coloured and connect to the picture's edge or are large."""
    img_p, mt_p = out_path(key), out_path(key).with_name(f"m_{key}.matte.png")
    if not img_p.exists() or not mt_p.exists():
        return None
    out = mt_p.with_name(f"m_{key}.matte2.png")
    if out.exists() and out.stat().st_mtime >= max(img_p.stat().st_mtime, mt_p.stat().st_mtime):
        return out
    img, mt = cv2.imread(str(img_p)), cv2.imread(str(mt_p), cv2.IMREAD_GRAYSCALE)
    if img is None or mt is None:
        return None
    h, w = mt.shape
    border = np.concatenate([img[:6].reshape(-1, 3), img[-6:].reshape(-1, 3), img[:, :6].reshape(-1, 3), img[:, -6:].reshape(-1, 3)])
    bg = np.median(border, axis=0)
    diff = np.abs(img.astype(np.int16) - bg.astype(np.int16)).max(axis=2)
    fg = ((mt > 127) | (diff > 22)).astype(np.uint8)
    fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, cc, st, _ = cv2.connectedComponentsWithStats(fg, 8)
    if n > 1:                                            # the figure: the biggest piece and anything sizeable
        big = st[1:, cv2.CC_STAT_AREA].max()
        fg = np.isin(cc, [i for i in range(1, n) if st[i, cv2.CC_STAT_AREA] >= 0.02 * big]).astype(np.uint8)
    n, cc, st, _ = cv2.connectedComponentsWithStats(1 - fg, 4)
    for i in range(1, n):                                # holes inside the figure
        x, y, ww, hh, area = st[i]
        if x == 0 or y == 0 or x + ww >= w or y + hh >= h:
            continue
        hole = cc == i
        if area < 0.004 * h * w or diff[hole].mean() > 14:
            fg[hole] = 1
    a = cv2.GaussianBlur(fg * 255, (0, 0), 1.0)
    tmp = out.with_name(out.stem + ".tmp.png")
    cv2.imwrite(str(tmp), a)
    tmp.replace(out)
    return out


def hd_cutout(key: str) -> Path | None:
    """The showroom's stage figure: the picture at twice the size (Lanczos + a gentle unsharp mask so fabric
    edges and folds stay crisp on retina screens), with the refined cut-out as alpha. WebP, cached per picture."""
    img_p = out_path(key)
    mt = refined_matte(key)
    if not img_p.exists() or not mt:
        return None
    out = img_p.with_name(f"m_{key}.hd.webp")
    if out.exists() and out.stat().st_mtime >= max(img_p.stat().st_mtime, mt.stat().st_mtime):
        return out
    img = cv2.imread(str(img_p), cv2.IMREAD_COLOR)
    a = cv2.imread(str(mt), cv2.IMREAD_GRAYSCALE)
    h, w = img.shape[:2]
    big = cv2.resize(img, (w * 2, h * 2), interpolation=cv2.INTER_LANCZOS4)
    blur = cv2.GaussianBlur(big, (0, 0), 1.6)
    big = cv2.addWeighted(big, 1.55, blur, -0.55, 0)
    big = cv2.bilateralFilter(big, 5, 12, 3)               # smooth the jpeg grain the sharpening lifts, keep edges
    a = cv2.resize(a, (w * 2, h * 2), interpolation=cv2.INTER_CUBIC)
    a = cv2.GaussianBlur(a, (0, 0), 0.8)
    rgba = np.dstack([big, a])
    tmp = out.with_suffix(".tmp.webp")
    cv2.imwrite(str(tmp), rgba, [cv2.IMWRITE_WEBP_QUALITY, 96])
    tmp.replace(out)
    return out


def stand_image(pid: str, size: str | None = None) -> Path | None:
    """The showroom's side stands: the product's sharp cut-out on its library body, in `size` if that picture is
    made, otherwise the nearest made size."""
    sizes = _library()["by_pid"].get(pid, {})
    if size and size in sizes and out_path(sizes[size]).exists():
        return hd_cutout(sizes[size])
    fb = fallback_for(pid, size or "M")
    return hd_cutout(fb["key"]) if fb else None


def file_for(key: str, seg: bool = False, view: int | None = None, matte: bool = False) -> Path | None:
    if not key.isalnum():
        return None
    if view is not None:
        f = g_path(key, view, seg) if 0 <= view < G_VIEWS else None
        return f if f and f.exists() else None
    f = out_path(key)
    if seg:
        f = f.with_name(f.stem + ".seg.png")
    elif matte:
        return refined_matte(key) if key.isalnum() else None
    return f if f.exists() else None


# ------------------------------------------------------------------ showroom hangers
HANGER_SIZES = ["M", "32", "30", "L", "S", "34", "28"]


def hanger_image(product: dict) -> Path | None:
    """The real garment cut out of its library picture (product page "On you"), for the hangers in the showroom
    wardrobes: what the shopper sees on the hanger is the same fabric, colour and print they will see on the stage.
    PNG with transparency, cropped to the garment; the full picture is 960 px for 1.08 x the form's height."""
    try:
        lib = json.loads((CACHE / "library.json").read_text())
    except (OSError, ValueError):
        return None
    sizes = [s["label"] for s in product["sizes"]]
    pick = next((s for s in HANGER_SIZES if s in sizes and f'{product["id"]}|{s}' in lib), None) \
        or next((s for s in sizes if f'{product["id"]}|{s}' in lib), None)
    if not pick:
        return None
    key = lib[f'{product["id"]}|{pick}']
    img_p, lab_p = out_path(key), out_path(key).with_name(f"m_{key}.parse.png")
    if not img_p.exists() or not lab_p.exists():
        return None
    out = CACHE / f'hanger_{product["id"]}_{key}_{int(lab_p.stat().st_mtime)}.png'
    if out.exists():
        return out
    img, lab = cv2.imread(str(img_p)), cv2.imread(str(lab_p), cv2.IMREAD_UNCHANGED)
    if img is None or lab is None:
        return None
    if lab.shape[:2] != img.shape[:2]:
        lab = cv2.resize(lab, (img.shape[1], img.shape[0]), interpolation=cv2.INTER_NEAREST)
    # parser labels: 3 top, 4 dress, 5 skirt, 6 pants, 7 belt, 10 scarf
    if product["group"] == "bottom":
        keep = [5, 6, 7]
    elif product["group"] == "dress":
        keep = [3, 4, 5]
    else:
        keep = [3, 4, 10]
    m = np.isin(lab, keep).astype(np.uint8)
    n, cc, stats, _ = cv2.connectedComponentsWithStats(m, 8)
    if n <= 1:
        return None
    big = stats[1:, cv2.CC_STAT_AREA].max()
    m = np.isin(cc, [i for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] >= 0.04 * big]).astype(np.uint8) * 255
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    a = cv2.GaussianBlur(cv2.erode(m, np.ones((3, 3), np.uint8)), (3, 3), 0)     # no light halo of background
    ys, xs = np.where(m > 0)
    y0, y1, x0, x1 = max(0, ys.min() - 3), min(m.shape[0], ys.max() + 4), max(0, xs.min() - 3), min(m.shape[1], xs.max() + 4)
    rgba = np.dstack([img, a])[y0:y1, x0:x1]
    for f in CACHE.glob(f'hanger_{product["id"]}_*.png'):
        f.unlink(missing_ok=True)
    cv2.imwrite(str(out), rgba)
    return out
