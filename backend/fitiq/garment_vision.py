"""Real AW-26 product photos -> fabric texture, true colour and fit-map anchor lines.

The AW-26 catalogue images show the garment worn by a model. A single photo can't give a true
3D reconstruction, so instead we:
  1. find the garment in the photo (MediaPipe selfie-multiclass "clothes" class + pose landmarks,
     the same pretrained models FitIQ uses for body photos);
  2. pick the largest clean square of the garment's own fabric (print + colour), make it a
     seamless tile and estimate its real size in cm -> wrapped onto FitIQ's 3D garment, which is
     shaped from the product's AW-26 measurements;
  3. take the garment's dominant colour (for swatches / fallback);
  4. locate shoulder / chest / waist / hip / thigh / length lines on the photo so the fit map
     can be drawn on the original garment image.

Only catalogue images from the Pantaloons/ABFRL CDN are fetched; results are cached on disk.
Nothing is stored about the photographed model beyond the garment crop and line positions.
"""
from __future__ import annotations

import hashlib
import json
import threading
import urllib.request
from pathlib import Path

import cv2
import numpy as np

from .config import RUNTIME_DIR

CACHE = RUNTIME_DIR / "garment_cache"
CACHE.mkdir(parents=True, exist_ok=True)
ALLOWED_HOSTS = ("https://assets.abfrlcdn.com/",)
VERSION = 26
CLOTHES = 4          # selfie_multiclass: 0 bg, 1 hair, 2 body skin, 3 face skin, 4 clothes, 5 others
TILE = 256
_lock = threading.Lock()


def _key(product: dict) -> str:
    return hashlib.sha256(f"{product['id']}|{product.get('image')}|{VERSION}".encode()).hexdigest()[:16]


def _paths(product: dict) -> dict:
    k = f"{product['id']}_{_key(product)}"
    return {"jpg": CACHE / f"{k}.jpg", "png": CACHE / f"{k}_tile.png", "json": CACHE / f"{k}.json",
            "front": CACHE / f"{k}_front.png"}


def fetch_image(product: dict) -> Path | None:
    """Download (once) the product photo at 800px; only from the Pantaloons/ABFRL CDN."""
    url = product.get("image") or ""
    if not url.startswith(ALLOWED_HOSTS):
        return None
    p = _paths(product)["jpg"]
    if p.exists() and p.stat().st_size > 1000:
        return p
    src = url.split("?")[0] + "?w=800&h=800"
    req = urllib.request.Request(src, headers={"User-Agent": "FitIQ-catalogue/1.0"})
    data = urllib.request.urlopen(req, timeout=20).read()
    if not data.startswith(b"\xff\xd8") and not data[:8].startswith(b"\x89PNG"):
        return None
    p.write_bytes(data)
    return p


def _models():
    from .cv.pipeline import _load
    return _load()


def _segment(img_bgr):
    import mediapipe as mp
    from .cv.pipeline import _lock as cv_lock
    pose, seg = _models()
    rgb = np.ascontiguousarray(cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB))
    mpimg = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
    with cv_lock:
        pres = pose.detect(mpimg)
        sres = seg.segment(mpimg)
    cat = sres.category_mask.numpy_view().squeeze()
    h, w = img_bgr.shape[:2]
    lm = None
    if pres.pose_landmarks:
        lm = np.array([[q.x * w, q.y * h, q.visibility] for q in pres.pose_landmarks[0]])
    return cat, lm


def _band(group: str, category: str, lm, h: int):
    """Vertical pixel range where this garment lives in the photo."""
    if lm is None:
        return (int(0.15 * h), int(0.7 * h)) if group != "bottom" else (int(0.45 * h), h - 1)
    sh = (lm[11, 1] + lm[12, 1]) / 2
    hip = (lm[23, 1] + lm[24, 1]) / 2
    knee = (lm[25, 1] + lm[26, 1]) / 2 if lm[25, 2] > 0.3 else min(h - 1, hip + 0.9 * (hip - sh))
    ankle = (lm[27, 1] + lm[28, 1]) / 2 if lm[27, 2] > 0.3 else h - 1
    torso = hip - sh
    if group == "bottom":
        return int(hip - 0.05 * torso), int(min(h - 1, ankle))
    if "kurta" in category or "dress" in category:
        return int(sh + 0.05 * torso), int(min(h - 1, knee))
    return int(sh + 0.05 * torso), int(min(h - 1, hip + 0.15 * torso))


def _dominant(img, mask):
    px = img[mask > 0].reshape(-1, 3).astype(np.float32)
    if len(px) < 200:
        return None, None
    lab = cv2.cvtColor(px.reshape(-1, 1, 3).astype(np.uint8), cv2.COLOR_BGR2LAB).reshape(-1, 3).astype(np.float32)
    k = 3
    _, lbl, cen = cv2.kmeans(lab, k, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.5), 3,
                             cv2.KMEANS_PP_CENTERS)
    lbl = lbl.ravel()
    best = int(np.bincount(lbl, minlength=k).argmax())
    bgr = np.median(px[lbl == best], axis=0)
    dom = np.zeros(mask.shape, np.uint8)
    dom[mask > 0] = (lbl == best).astype(np.uint8)
    return dom, "#%02x%02x%02x" % (int(bgr[2]), int(bgr[1]), int(bgr[0]))


def _best_square(M, D, y0, y1, avoid=None, min_dom=0.5):
    """Largest square inside the garment (>=98% garment, >=50% dominant colour).

    `avoid` = (x0, x1) column strip to stay out of (shirt plackets / buttons)."""
    h, w = M.shape
    iM = cv2.integral(M.astype(np.uint8))
    iD = cv2.integral(D.astype(np.uint8))
    s = max(32, int(min(w * 0.45, (y1 - y0) * 0.6)))
    while s >= 40:
        best, bscore = None, -1
        step = max(4, s // 5)
        for y in range(max(0, y0), max(0, min(h - s, y1 - s)) + 1, step):
            for x in range(0, w - s + 1, step):
                a = s * s
                fm = (iM[y + s, x + s] - iM[y, x + s] - iM[y + s, x] + iM[y, x]) / a
                if fm < 0.98:
                    continue
                if avoid and x < avoid[1] and x + s > avoid[0]:
                    continue
                fd = (iD[y + s, x + s] - iD[y, x + s] - iD[y + s, x] + iD[y, x]) / a
                if fd < min_dom:
                    continue
                score = fd
                if score > bscore:
                    best, bscore = (x, y, s), score
        if best:
            return best
        s = int(s * 0.85)
    return None


def _flatten(tile):
    """Remove photo shading (folds, light fall-off) but keep the print: divide by a heavy blur."""
    f = tile.astype(np.float32) + 1
    lo = cv2.GaussianBlur(f, (0, 0), tile.shape[0] / 5)
    out = f / lo * f.reshape(-1, 3).mean(0)
    return np.clip(out, 0, 255).astype(np.uint8)


def _deshade(rgba, strength=0.8):
    """Even out the photo's light and shadow (folds, creases, fall-off) on the garment cut-out, keeping the print:
    only lightness is changed, relative to a masked blur, so colours and pattern edges stay as photographed."""
    if rgba is None or rgba.shape[2] < 4:
        return rgba
    a = rgba[:, :, 3].astype(np.float32) / 255
    if a.sum() < 50:
        return rgba
    lab = cv2.cvtColor(rgba[:, :, :3], cv2.COLOR_BGR2LAB).astype(np.float32)
    L = lab[:, :, 0]
    sig = max(6.0, 0.035 * max(rgba.shape[:2]))
    num = cv2.GaussianBlur(L * a, (0, 0), sig)
    den = cv2.GaussianBlur(a, (0, 0), sig) + 1e-4
    local = num / den
    mean = float((L * a).sum() / a.sum())
    ratio = np.power(np.clip(mean / np.maximum(local, 1.0), 0.4, 2.5), strength)
    lab[:, :, 0] = np.clip(L * ratio, 0, 255)
    out = rgba.copy()
    out[:, :, :3] = cv2.cvtColor(lab.astype(np.uint8), cv2.COLOR_LAB2BGR)
    return out


def _seamless(tile):
    """Classic offset-and-blend: borders become continuous when the tile repeats."""
    n = tile.shape[0]
    shifted = np.roll(np.roll(tile, n // 2, 0), n // 2, 1)
    yy, xx = np.mgrid[0:n, 0:n]
    d = np.maximum(np.abs(xx - n / 2), np.abs(yy - n / 2)) / (n / 2)
    m = np.clip((1 - d) * 2.2, 0, 1)[..., None]
    return (tile * m + shifted * (1 - m)).astype(np.uint8)


def _run(mask_row, cx):
    """Contiguous garment run around column cx (or nearest garment pixel)."""
    xs = np.where(mask_row > 0)[0]
    if len(xs) == 0:
        return None
    c = int(xs[np.argmin(np.abs(xs - cx))])
    l = c
    while l > 0 and mask_row[l - 1] > 0:
        l -= 1
    r = c
    while r < len(mask_row) - 1 and mask_row[r + 1] > 0:
        r += 1
    return l, r


def _anchors(product, lm, clothes, h, w):
    """Fit-map lines on the photo (normalised 0..1 coordinates)."""
    if lm is None:
        return []
    sh = (lm[11, :2] + lm[12, :2]) / 2
    hip = (lm[23, :2] + lm[24, :2]) / 2
    torso = hip[1] - sh[1]
    knee_y = (lm[25, 1] + lm[26, 1]) / 2 if lm[25, 2] > 0.3 else hip[1] + 0.9 * torso
    ankle_y = (lm[27, 1] + lm[28, 1]) / 2 if lm[27, 2] > 0.3 else min(h - 2, hip[1] + 1.9 * torso)
    levels = {"shoulder": sh[1] + 0.02 * torso, "chest": sh[1] + 0.24 * torso, "waist": sh[1] + 0.66 * torso,
              "hip": hip[1] + 0.1 * torso, "thigh": hip[1] + 0.35 * (knee_y - hip[1])}
    out = []
    for r in product["regions"]:
        if r == "inseam":
            y0, y1 = hip[1] + 0.18 * torso, ankle_y
            leg = lm[[23, 25, 27], :2] if lm[25, 2] > 0.3 else None
            x = float(np.mean(leg[:, 0])) if leg is not None else hip[0]
            out.append({"region": r, "kind": "vertical", "x": x / w, "y0": y0 / h, "y1": min(y1, h - 2) / h})
            continue
        if r == "shoulder":
            out.append({"region": r, "kind": "line", "y": levels[r] / h,
                        "x0": min(lm[11, 0], lm[12, 0]) / w, "x1": max(lm[11, 0], lm[12, 0]) / w})
            continue
        y = int(np.clip(levels.get(r, sh[1] + 0.5 * torso), 0, h - 1))
        cx = (sh[0] + hip[0]) / 2 if r != "thigh" else lm[23, 0]
        run = _run(clothes[y], cx)
        if run is None:
            continue
        x0, x1 = run
        # keep the line on the torso / leg, not out along an arm or a bag
        half = (abs(lm[11, 0] - lm[12, 0]) * (0.75 if r != "thigh" else 0.45))
        x0, x1 = max(x0, cx - half), min(x1, cx + half)
        out.append({"region": r, "kind": "line", "y": y / h, "x0": x0 / w, "x1": x1 / w})
    return out


def _bottom_from_mask(product, clothes, img, h, w):
    """Waist-down photos (no head -> no pose): find the trousers as the dominant clothes colour in
    the lower image, then place waist / hip / thigh / length lines along it."""
    lower = clothes.copy()
    lower[: int(0.3 * h)] = 0
    dom, _ = _dominant(img, lower)
    g = lower if dom is None else dom
    g = cv2.morphologyEx(g.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    n, lab, stats, _ = cv2.connectedComponentsWithStats(g, 8)
    if n > 1:
        g = (lab == 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))).astype(np.uint8)
    widths = g.sum(1)
    rows = np.where(widths > 0.08 * w)[0]
    if len(rows) < 20:
        return g, (int(0.4 * h), h - 1), [], None
    top, bot = int(rows[0]), int(rows[-1])
    L = bot - top
    cx = float(np.mean(np.where(g[top + int(0.1 * L)] > 0)[0]))
    out = []
    regions = product["regions"]
    for r, f in (("waist", 0.03), ("hip", 0.17), ("thigh", 0.36)):
        if r not in regions and not (r == "thigh"):
            continue
        y = top + int(f * L)
        run = _run(g[y], cx if r != "thigh" else cx - 0.12 * w)
        if run:
            out.append({"region": r, "kind": "line", "y": y / h, "x0": run[0] / w, "x1": run[1] / w})
    if "thigh" not in regions:
        out = [a for a in out if a["region"] != "thigh"]
    if "inseam" in regions:
        yl = top + int(0.65 * L)
        run = _run(g[yl], cx - 0.1 * w)
        x = (run[0] + run[1]) / 2 if run else cx - 0.08 * w
        out.append({"region": "inseam", "kind": "vertical", "x": x / w, "y0": (top + 0.3 * L) / h, "y1": bot / h})
    # scale: front hip width ~ garment hip circumference / 2.6 (mid size)
    hip_row = g[top + int(0.17 * L)]
    hip_px = max(1, int(hip_row.sum()))
    sizes = product["sizes"]
    hip_cm = sizes[len(sizes) // 2]["measurements"].get("hip", 100.0)
    return g, (top + int(0.2 * L), bot), out, (hip_cm / 2.6) / hip_px


N_ROWS = 64


def _sleeve(lm, clothes, span, skin=None):
    """How far down the arm the garment goes, as FitIQ's 3D arm parameter (0 shoulder, 0.55 elbow,
    1 wrist). None when no arm is clearly visible."""
    if lm is None:
        return None
    h, w = clothes.shape
    r = max(2, int(0.035 * span))
    best = None
    for s_, e_, w_ in ((11, 13, 15), (12, 14, 16)):
        if min(lm[s_, 2], lm[e_, 2], lm[w_, 2]) < 0.6:
            continue
        pts = []
        for f in np.linspace(0, 1, 21):
            pts.append((0.55 * f, lm[s_, :2] + (lm[e_, :2] - lm[s_, :2]) * f))
        for f in np.linspace(0, 1, 21)[1:]:
            pts.append((0.55 + 0.45 * f, lm[e_, :2] + (lm[w_, :2] - lm[e_, :2]) * f))
        t_end = 0.0
        miss = 0
        for t, (x, y) in pts:
            x, y = int(x), int(y)
            if not (0 <= x < w and 0 <= y < h):
                break
            win = (slice(max(0, y - r), y + r + 1), slice(max(0, x - r), x + r + 1))
            if skin is not None and t > 0.08 and skin[win].mean() >= 0.3:
                break                  # bare arm: the sleeve ended (also stops arms lying over the torso)
            cov = clothes[win].mean()
            if cov >= 0.5:
                t_end, miss = t, 0
            else:
                miss += 1
                if miss >= 2:          # two consecutive bare samples = end of sleeve
                    break
        best = t_end if best is None else max(best, t_end)
    return None if best is None else round(float(best), 3)


def _garment_colours(img, clothes, cx, span, sh_y, torso):
    """Lab colour centres of the garment, sampled from the chest / upper body."""
    h, w = clothes.shape
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)
    y0, y1 = int(sh_y + 0.15 * torso), int(sh_y + 0.6 * torso)
    x0, x1 = int(max(0, cx - 0.4 * span)), int(min(w, cx + 0.4 * span))
    ref = lab[y0:y1, x0:x1][clothes[y0:y1, x0:x1] > 0].reshape(-1, 3)
    if len(ref) < 200:
        return lab, None
    _, _, cen = cv2.kmeans(ref, 4, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 1.0), 2,
                           cv2.KMEANS_PP_CENTERS)
    return lab, cen


def _hem_by_colour(img, clothes, cx, span, sh_y, hip_y, torso, bot):
    """Stop the garment where its colours end (e.g. shirt -> trousers), scanning down from the hip."""
    h, w = clothes.shape
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)
    y0, y1 = int(sh_y + 0.15 * torso), int(sh_y + 0.6 * torso)
    x0, x1 = int(max(0, cx - 0.4 * span)), int(min(w, cx + 0.4 * span))
    ref = lab[y0:y1, x0:x1][clothes[y0:y1, x0:x1] > 0].reshape(-1, 3)
    if len(ref) < 200:
        return bot
    _, _, cen = cv2.kmeans(ref, 4, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 1.0), 2,
                           cv2.KMEANS_PP_CENTERS)
    bad = 0
    for y in range(int(hip_y - 0.1 * torso), min(bot, h - 1)):
        row = lab[y, x0:x1][clothes[y, x0:x1] > 0]
        if len(row) < 10:
            continue
        d = np.sqrt(((row[:, None, :] - cen[None]) ** 2).sum(-1)).min(1)
        if (d < 24).mean() < 0.3:
            bad += 1
            if bad >= 4:
                return y - 4
        else:
            bad = 0
    return bot


def _front(product, img, clothes, lm, bottom_mask=None, bottom_rows=None):
    """Front-view cut-out of the garment for projection onto the 3D garment's front.

    Returns (rgba crop, meta) where meta has per-row left/right garment edges (normalised to the
    crop), and the shoulder / hip joint heights in crop coordinates (for vertical registration)."""
    h, w = clothes.shape
    sizes = product["sizes"]
    length_cm = sizes[len(sizes) // 2]["measurements"].get("length")
    is_bottom = product["group"] == "bottom"
    if bottom_mask is not None:                                     # waist-down photo, no pose
        mask = bottom_mask.astype(np.uint8)
        top, bot = bottom_rows
        cx = float(np.mean(np.where(mask[top + int(0.1 * (bot - top))] > 0)[0]))
        v_sh = v_hip = None
        halfmax = None
    else:
        if lm is None:
            return None, None
        sh = (lm[11, :2] + lm[12, :2]) / 2
        hp = (lm[23, :2] + lm[24, :2]) / 2
        torso = hp[1] - sh[1]
        span = abs(lm[11, 0] - lm[12, 0])
        if torso < 20 or span < 10:
            return None, None
        # only standing, roughly front-on photos project well (seated / crouching / leaning poses distort)
        knee_ok = lm[25, 2] > 0.5 and lm[26, 2] > 0.5
        if knee_ok and ((lm[25, 1] + lm[26, 1]) / 2 - hp[1]) < 0.55 * torso:
            return None, None
        if abs(sh[0] - hp[0]) > 0.3 * torso or span < 0.3 * torso:
            return None, None
        cx = float((sh[0] + hp[0]) / 2)
        cm_px = (38.0 if product["gender"] == "male" else 34.0) / span
        if span < 0.55 * torso:          # turned (3/4) pose: shoulder span is foreshortened, use torso height
            cm_px = (50.0 if product["gender"] == "male" else 45.0) / torso
        if is_bottom:
            top = int(hp[1] - 0.22 * torso)
            col = clothes[:, int(cx)]
            ys = np.where(col[top:] > 0)[0]
            bot = top + int(ys[-1]) if len(ys) else h - 1
            # walk down each leg for the true hem (the centre column ends at the crotch)
            for k in (27, 28):
                if lm[k, 2] > 0.4:
                    bot = max(bot, int(min(h - 1, lm[k, 1])))
            halfmax = None
        else:
            # collar: walk up from the shoulders while garment pixels continue at the centre line
            top = int(sh[1])
            while top > 0 and clothes[top - 1, max(0, int(cx) - 3):int(cx) + 4].any():
                top -= 1
            top = max(top, int(sh[1] - 0.3 * torso))
            if length_cm:
                bot = int(top + length_cm / cm_px)
            else:
                bot = int(hp[1] + (0.9 if ("kurta" in product["category"] or "dress" in product["category"]) else 0.2) * torso)
            bot = int(np.clip(bot, hp[1] - 0.1 * torso, h - 1))
            halfmax = 0.72 * span
            bot = _hem_by_colour(img, clothes, cx, span, sh[1], hp[1], torso, bot)
        mask = clothes.copy()
        if not is_bottom:
            # below the hip, drop pixels whose colour isn't the garment's (belt, trousers, buckle)
            lab, cen = _garment_colours(img, clothes, cx, span, sh[1], torso)
            if cen is not None:
                y_cut = int(max(0, hp[1] - 0.05 * torso))
                sub = lab[y_cut:]
                d = np.sqrt(((sub[..., None, :] - cen[None, None]) ** 2).sum(-1)).min(-1)
                off = (d > 24).astype(np.uint8)
                off = cv2.morphologyEx(off, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
                mask[y_cut:][off > 0] = 0
        v_sh = None if is_bottom else (sh[1] - top)
        v_hip = hp[1] - top
    top, bot = int(max(0, top)), int(min(h - 1, bot))
    if bot - top < 30:
        return None, None
    rows, edges = np.linspace(top, bot, N_ROWS), []
    keep = np.zeros_like(mask)
    for y in range(top, bot + 1):
        run = _run(mask[y], cx)
        if run is None:
            continue
        l, r = run
        if halfmax is not None:
            l, r = max(l, int(cx - halfmax)), min(r, int(cx + halfmax))
        if bottom_mask is None and is_bottom:
            xs = np.where(mask[y] > 0)[0]                     # both legs: outermost garment pixels near the body
            xs = xs[np.abs(xs - cx) < 0.35 * w]
            if len(xs):
                l, r = int(xs.min()), int(xs.max())
        if r > l:
            keep[y, l:r + 1] = mask[y, l:r + 1]
    for y in rows.astype(int):
        xs = np.where(keep[y] > 0)[0]
        edges.append((int(xs.min()), int(xs.max())) if len(xs) else None)
    ok = [e for e in edges if e]
    if len(ok) < N_ROWS // 3:
        return None, None
    # fill gaps (occluded rows) by interpolation
    idx = np.array([i for i, e in enumerate(edges) if e])
    L = np.interp(np.arange(N_ROWS), idx, [edges[i][0] for i in idx])
    R = np.interp(np.arange(N_ROWS), idx, [edges[i][1] for i in idx])
    x0, x1 = int(max(0, L.min() - 4)), int(min(w - 1, R.max() + 4))
    crop = img[top:bot + 1, x0:x1 + 1].astype(np.float32) + 1
    # soften the photo's own large-scale shading (the 3D view adds its own lighting)
    lo = cv2.GaussianBlur(crop, (0, 0), max(4.0, (bot - top) / 10))
    m_keep = keep[top:bot + 1, x0:x1 + 1].astype(np.float32)
    mean = crop[m_keep > 0].reshape(-1, 3).mean(0) if m_keep.sum() > 50 else crop.reshape(-1, 3).mean(0)
    flat = crop * (0.45 + 0.55 * mean / lo)
    alpha = cv2.erode(m_keep, np.ones((3, 3), np.uint8))
    alpha = cv2.GaussianBlur(alpha, (0, 0), 1.2)
    rgba = np.dstack([np.clip(flat, 0, 255), np.clip(alpha * 255, 0, 255)]).astype(np.uint8)
    cw, ch = x1 - x0 + 1, bot - top + 1
    meta = {"rows": [[round((L[i] - x0) / cw, 4), round((R[i] - x0) / cw, 4)] for i in range(N_ROWS)],
            "v_shoulder": None if v_sh is None else round(float(v_sh / ch), 4),
            "v_hip": None if v_hip is None else round(float(v_hip / ch), 4),
            "aspect": round(ch / cw, 4)}
    return rgba, meta


K_LEG = 32


def _runs(row, min_len):
    """Contiguous garment runs in a mask row, as (left, right), longer than min_len."""
    d = np.diff(np.concatenate([[0], (row > 0).astype(np.int8), [0]]))
    st, en = np.where(d == 1)[0], np.where(d == -1)[0] - 1
    return [(int(a), int(b)) for a, b in zip(st, en) if b - a + 1 >= min_len]


def _trouser_mask(img, cat, lm):
    """Trousers only. The selfie segmenter often doesn't label legs as "clothes", so start from the
    whole person (not background), sample the trouser colour between hip and knee, and keep pixels
    near it (shoes, skin and the top drop out by colour). Largest blob, holes filled."""
    h, w = cat.shape
    # foreground: the segmenter's person pixels (reliable outline; its per-class labels for legs are not)
    labi = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)
    fg = (cat != 0).astype(np.uint8)
    fg[cat == 3] = 0        # face; legs are often mislabelled "body skin", so only colour excludes skin
    if lm is not None and lm[23, 2] > 0.5:
        sh = (lm[11, 1] + lm[12, 1]) / 2
        hp = (lm[23, 1] + lm[24, 1]) / 2
        cut = int(max(0, hp - 0.35 * (hp - sh)))
        kn = (lm[25, 1] + lm[26, 1]) / 2 if lm[25, 2] > 0.4 else hp + 0.8 * (hp - sh)
        s0, s1 = int(hp + 0.1 * (kn - hp)), int(min(h - 1, kn))
        cx = (lm[23, 0] + lm[24, 0]) / 2
        half = max(abs(lm[23, 0] - lm[24, 0]) * 1.2, 0.06 * w)
    else:
        cut = 0                  # waist-down photo: waistband is near the top; colour drops the shirt
        s0, s1, cx, half = int(0.45 * h), int(0.7 * h), w / 2, 0.15 * w
        xs = np.where(fg[s0:s1].any(0))[0]
        if len(xs):
            cx = float(np.median(xs))
    fg[:cut] = 0
    band = np.zeros_like(fg)
    band[s0:s1, int(max(0, cx - half)):int(min(w, cx + half))] = 1
    dom, _ = _dominant(img, fg & band)
    if dom is None:
        return None
    ref = np.median(labi[dom > 0], axis=0)
    dist = np.sqrt(((labi - ref) ** 2).sum(-1))
    g = ((fg > 0) & (dist < 38)).astype(np.uint8)
    g = cv2.morphologyEx(g, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    g = cv2.morphologyEx(g, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    n, lab, stats, _ = cv2.connectedComponentsWithStats(g, 8)
    if n <= 1:
        return None
    big = stats[1:, cv2.CC_STAT_AREA].max()
    keep = [k for k in range(1, n) if stats[k, cv2.CC_STAT_AREA] >= 0.25 * big]   # both legs
    g = np.isin(lab, keep).astype(np.uint8)
    # fill holes (washes, pockets, hands)
    inv = (1 - g).astype(np.uint8)
    n2, lab2, _, _ = cv2.connectedComponentsWithStats(inv, 4)
    border = set(np.unique(np.concatenate([lab2[0], lab2[-1], lab2[:, 0], lab2[:, -1]])))
    for k in range(1, n2):
        if k not in border:
            g[lab2 == k] = 1
    return g


def _why(why, reason):
    if why is not None:
        why.append(reason)
    return None, None


def _bottom_front(product, img, cat, lm, why=None):
    """Jeans / trousers cut-out for per-leg projection.

    Works from the trouser mask alone (pose optional): finds where the legs separate (crotch), then
    traces each leg's centre line and half-width down to its hem. Handles walking / turned poses
    better than a single front-on mapping. Returns (rgba crop, meta) or (None, None)."""
    h, w = cat.shape
    g = _trouser_mask(img, cat, lm)
    if g is None:
        return _why(why, 'mask')
    width = g.sum(1)
    rows = np.where(width > 0.03 * w)[0]
    if len(rows) < 60:
        return _why(why, 'rows')
    top, bot = int(rows[0]), int(rows[-1])
    L = bot - top
    min_run = max(3, int(0.012 * w))
    # crotch: follow the gap between the legs upward from the hem; it closes at the crotch
    def gaps(y):
        r = _runs(g[y], min_run)
        return [(r[i][1] + r[i + 1][0]) / 2 for i in range(len(r) - 1)]
    # start low on the legs (above shoes) at the gap nearest the garment's centre
    cxs = np.where(g[top + int(0.1 * L)] > 0)[0]
    mid = float(cxs.mean()) if len(cxs) else w / 2
    start, gc = None, None
    for y in range(bot - int(0.12 * L), top + int(0.4 * L), -1):
        gs = gaps(y)
        if gs:
            gc = min(gs, key=lambda x: abs(x - mid))
            if abs(gc - mid) < 0.25 * w:
                start = y
                break
    if start is None:
        return _why(why, 'nogap')         # legs never separate (side-on / wide flares): keep the tile
    crotch, miss = start, 0
    for y in range(start, top + int(0.08 * L), -1):
        gs = gaps(y)
        near = min(gs, key=lambda x: abs(x - gc)) if gs else None
        if near is not None and abs(near - gc) < 0.05 * w:
            crotch, gc, miss = y, 0.8 * gc + 0.2 * near, 0
        else:
            miss += 1
            if miss > 12:
                break
    if crotch > top + 0.6 * L:
        return _why(why, 'crotch_low')
    # waistband: walk up from the crotch while rows stay mostly trouser-coloured (drops a similar top)
    labi = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)
    ref = np.median(labi[crotch:bot][g[crotch:bot] > 0], axis=0)
    dist = np.sqrt(((labi - ref) ** 2).sum(-1))
    person = cat != 0
    xs_c = np.where(g[crotch] > 0)[0]
    xa, xb = (int(xs_c.min()), int(xs_c.max()) + 1) if len(xs_c) else (0, w)
    bad, new_top = 0, top
    for y in range(crotch, max(0, top - int(0.3 * L)) - 1, -1):
        px = dist[y, xa:xb][person[y, xa:xb]]
        if len(px) and (px < 30).mean() < 0.55:
            bad += 1
            if bad >= 6:
                new_top = y + 6
                break
        else:
            bad = 0
    # rise (waist -> crotch) is at most ~half the leg length (crotch -> hem): never reach into the top
    new_top = max(new_top, crotch - int(0.4 * (bot - crotch)))
    if crotch - new_top < 0.05 * L:
        return _why(why, 'waist')
    g = g.copy()
    g[:new_top] = 0
    g[new_top:crotch][dist[new_top:crotch] > 32] = 0        # hands / shirt tails over the seat
    top = new_top
    # pelvis block: outer edges per row
    pel = []
    for y in np.linspace(top, crotch, 16).astype(int):
        xs = np.where(g[y] > 0)[0]
        pel.append((int(xs.min()), int(xs.max())) if len(xs) else None)
    # legs: leftmost / rightmost run per row below the crotch
    legs = [[], []]
    for y in range(crotch, bot + 1):
        r = _runs(g[y], min_run)
        if len(r) >= 2:
            legs[0].append((y, r[0])); legs[1].append((y, r[-1]))
    if min(len(legs[0]), len(legs[1])) < 0.3 * (bot - crotch):
        return _why(why, 'pelvis')
    x0, x1 = int(max(0, np.where(g.any(0))[0].min() - 4)), int(min(w - 1, np.where(g.any(0))[0].max() + 4))
    cw, ch = x1 - x0 + 1, bot - top + 1
    U = lambda x: round(float((x - x0) / cw), 4)
    V = lambda y: round(float((y - top) / ch), 4)
    meta = {"kind": "bottom", "v_crotch": V(crotch), "pelvis": [], "legs": []}
    ok = [i for i, e in enumerate(pel) if e]
    if len(ok) < 4:
        return _why(why, 'legs')
    pl = np.interp(range(16), ok, [pel[i][0] for i in ok]); pr = np.interp(range(16), ok, [pel[i][1] for i in ok])
    meta["pelvis"] = [[U(pl[i]), U(pr[i])] for i in range(16)]
    for leg in legs:
        ys = np.array([y for y, _ in leg], float)
        c = np.array([(a + b) / 2 for _, (a, b) in leg]); hw = np.array([(b - a) / 2 for _, (a, b) in leg])
        # smooth (walking legs, folds) and resample from crotch to this leg's hem
        k = max(3, len(ys) // 25) | 1
        c = np.convolve(np.pad(c, k // 2, mode="edge"), np.ones(k) / k, mode="valid")
        hw = np.convolve(np.pad(hw, k // 2, mode="edge"), np.ones(k) / k, mode="valid")
        yy = np.linspace(crotch, ys.max(), K_LEG)
        meta["legs"].append([[U(np.interp(y, ys, c)), V(y), round(float(np.interp(y, ys, hw) / cw), 4)] for y in yy])
    # sanity: each leg's centre line must stay inside the trousers (leaning / crossed legs fail this)
    for leg in meta["legs"]:
        inside = [g[int(min(h - 1, top + v * ch)), int(min(w - 1, x0 + u * cw))] > 0 for u, v, _ in leg]
        if np.mean(inside) < 0.85:
            return _why(why, 'leg_trace')
    crop = img[top:bot + 1, x0:x1 + 1].astype(np.float32) + 1
    lo = cv2.GaussianBlur(crop, (0, 0), max(4.0, ch / 10))
    m = g[top:bot + 1, x0:x1 + 1].astype(np.float32)
    mean = crop[m > 0].reshape(-1, 3).mean(0)
    flat = crop * (0.45 + 0.55 * mean / lo)
    alpha = cv2.GaussianBlur(cv2.erode(m, np.ones((3, 3), np.uint8)), (0, 0), 1.2)
    rgba = np.dstack([np.clip(flat, 0, 255), np.clip(alpha * 255, 0, 255)]).astype(np.uint8)
    # seat block clean enough to project? (within its outer edges, >= 85% trouser pixels)
    seat = alpha[: int(meta["v_crotch"] * ch)]
    cover = [seat[i, int(pl[min(15, i * 16 // max(1, len(seat)))] - x0):int(pr[min(15, i * 16 // max(1, len(seat)))] - x0) + 1].mean()
             for i in range(0, len(seat), 4)]
    meta["pelvis_ok"] = bool(len(cover) and np.mean(cover) >= 0.85)
    return rgba, meta


def analyse(product: dict) -> dict | None:
    """Cached analysis: colour, tile, swatch size (cm), anchors, image size."""
    paths = _paths(product)
    if paths["json"].exists():
        return json.loads(paths["json"].read_text())
    with _lock:
        if paths["json"].exists():
            return json.loads(paths["json"].read_text())
        src = fetch_image(product)
        if src is None:
            return None
        img = cv2.imread(str(src))
        h, w = img.shape[:2]
        cat, lm = _segment(img)
        clothes = (cat == CLOTHES).astype(np.uint8)
        clothes = cv2.morphologyEx(clothes, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
        y0, y1 = _band(product["group"], product["category"], lm, h)
        band = np.zeros_like(clothes)
        band[max(0, y0):max(0, y1)] = 1
        garment = clothes & band
        if lm is not None and product["group"] != "bottom":
            # torso columns only (exclude arms / bags held out to the side)
            half = abs(lm[11, 0] - lm[12, 0]) * 0.8
            cx = (lm[11, 0] + lm[12, 0] + lm[23, 0] + lm[24, 0]) / 4
            cols = np.zeros_like(garment)
            cols[:, int(max(0, cx - half)):int(min(w, cx + half))] = 1
            garment = garment & cols
        bottom_fallback = product["group"] == "bottom" and (lm is None or lm[23, 2] < 0.5)
        bmask = brows = None
        if bottom_fallback:
            garment, (y0, y1), anchors, scale_px = _bottom_from_mask(product, clothes, img, h, w)
            rows_ = np.where(garment.sum(1) > 0.08 * w)[0]
            if len(rows_) > 20:
                bmask, brows = garment, (int(rows_[0]), int(rows_[-1]))
        else:
            anchors, scale_px = _anchors(product, lm, clothes, h, w), None
        dom, hexc = _dominant(img, garment)
        res = {"product_id": product["id"], "width": w, "height": h, "colour_hex": hexc, "pose": lm is not None,
               "anchors": anchors, "tile": False, "swatch_cm": None}
        if dom is not None:
            er = cv2.erode(garment, np.ones((13, 13), np.uint8))
            avoid = None
            if lm is not None and product["group"] != "bottom":
                cx = (lm[11, 0] + lm[12, 0]) / 2
                avoid = (cx - 0.07 * w, cx + 0.07 * w)
            # prints: the dominant colour may be only ~1/3 of a motif-rich patch; prefer the larger
            # print-inclusive square when it is clearly bigger than the plain-ground one
            strict = _best_square(er, dom, y0, y1, avoid) or _best_square(er, dom, y0, y1)
            loose = _best_square(er, dom, y0, y1, avoid, min_dom=0.3)
            sq = loose if loose and (not strict or loose[2] >= 1.4 * strict[2]) else strict
            if sq:
                x, y, s = sq
                tile = cv2.resize(img[y:y + s, x:x + s], (TILE, TILE), interpolation=cv2.INTER_AREA)
                cv2.imwrite(str(paths["png"]), _seamless(_flatten(tile)))
                res["tile"] = True
                # scale: shoulder landmark spread ~ 38 cm (men) / 34 cm (women) on catalogue models
                if scale_px:
                    res["swatch_cm"] = round(float(s * scale_px), 1)
                elif lm is not None:
                    span = abs(lm[11, 0] - lm[12, 0])
                    ref = 38.0 if product["gender"] == "male" else 34.0
                    res["swatch_cm"] = round(float(s * ref / max(span, 1)), 1)
                else:
                    res["swatch_cm"] = 14.0
                res["swatch_box"] = [x / w, y / h, s / w, s / h]
        # front projection cut-out + sleeve length (tops / kurtas / dresses)
        # bottoms photos are often side-on / walking poses: the projected front looks worse than the
        # fabric tile there, so projection is for tops, kurtas and dresses only
        rgba, meta = None, None
        try:
            if product["group"] != "bottom":
                rgba, meta = _front(product, img, clothes, lm)
            else:
                rgba, meta = _bottom_front(product, img, cat, lm)
        except Exception:
            rgba, meta = None, None
        if rgba is not None:
            cv2.imwrite(str(paths["front"]), _deshade(rgba))
            res["front"] = meta
        if product["group"] != "bottom" and lm is not None:
            res["sleeve_t"] = _sleeve(lm, clothes, abs(lm[11, 0] - lm[12, 0]), (cat == 2).astype(np.uint8))
        paths["json"].write_text(json.dumps(res))
        return res


def _printed(tile_png: Path) -> bool:
    """Is there a real print / texture worth wrapping (vs a plain fabric with fold shading)?"""
    g = cv2.cvtColor(cv2.imread(str(tile_png)), cv2.COLOR_BGR2LAB).astype(np.float32)
    hp = g[..., 0] - cv2.GaussianBlur(g[..., 0], (0, 0), 3)
    chroma = float(np.sqrt(((g[..., 1] - g[..., 1].mean()) ** 2 + (g[..., 2] - g[..., 2].mean()) ** 2).mean()))
    return bool(hp.std() >= 5 or chroma >= 4.5)


def summary(product: dict, compute: bool = False) -> dict | None:
    """What the UI needs: photo + fabric URLs, true colour, print flag, swatch size, fit-map anchors."""
    if not product.get("image"):
        return None
    paths = _paths(product)
    if not paths["json"].exists() and not compute:
        return None
    try:
        a = analyse(product)
    except Exception:
        return None
    if not a:
        return None
    pid = product["id"]
    out = {"photo": f"/api/products/{pid}/photo", "colour_hex": a.get("colour_hex"), "anchors": a.get("anchors", []),
           "aspect": a["height"] / a["width"], "swatch_cm": a.get("swatch_cm"), "printed": False, "fabric": None}
    if a.get("tile") and paths["png"].exists():
        if "printed" not in a:
            a["printed"] = _printed(paths["png"])
            paths["json"].write_text(json.dumps(a))
        out["printed"] = a["printed"]
        out["fabric"] = f"/api/products/{pid}/fabric.png?v={VERSION}"
    if a.get("front") and paths["front"].exists():
        out["front"] = {**a["front"], "url": f"/api/products/{pid}/front.png?v={VERSION}"}
    if a.get("sleeve_t") is not None:
        out["sleeve_t"] = a["sleeve_t"]
    return out


def image_path(product: dict) -> Path | None:
    return fetch_image(product)


def front_path(product: dict) -> Path | None:
    a = analyse(product)
    p = _paths(product)["front"]
    return p if a and a.get("front") and p.exists() else None


def tile_path(product: dict) -> Path | None:
    a = analyse(product)
    p = _paths(product)["png"]
    return p if a and a.get("tile") and p.exists() else None


if __name__ == "__main__":
    import sys
    from .catalog import load_catalog
    for prod in load_catalog():
        if len(sys.argv) > 1 and prod["id"] not in sys.argv[1:]:
            continue
        try:
            r = analyse(prod)
            print(prod["id"], r and (r["colour_hex"], r["tile"], r["swatch_cm"], len(r["anchors"]), bool(r.get("front")), r.get("sleeve_t")))
        except Exception as e:  # keep going: one bad image must not stop the batch
            print(prod["id"], "ERROR", e)
