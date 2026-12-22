"""Instant photo-real look: the catalogue photo itself, laid onto the mannequin's garment.

No image model and no network: under a second per look, free.

The browser sends the mannequin renders (front, left, back, right) wearing the size in plain grey, their "ID"
pictures (red = garment, green = base layer, blue = skin) and where the body's joints land in each picture.
For the front view the catalogue photo is mapped onto the garment part by part, guided by the joints:
  - the torso by the model's shoulders and hips -> the mannequin's shoulders and hips,
  - each sleeve by shoulder -> elbow -> wrist, each trouser leg by hip -> knee -> ankle,
  - a dress / kurta skirt by hips -> knees,
blended smoothly between parts (2D skinning), so the model's pose (turned body, arms down, a bent knee) does not
bend the fabric. Whatever the photo shows that is not the garment there (hands, bag, hair, background, the other
garment) is filled with the garment's own seamless fabric swatch, colour-matched. The model's lighting is taken out
and the mannequin's own shading (folds, light from the 3D render) is put in, then everything is clipped to the
size's exact outline. Back and side views wear the fabric with the mannequin's shading (the catalogue shows only
the front).
"""
from __future__ import annotations

import json
import threading
import time
from pathlib import Path

import cv2
import numpy as np

from .config import RUNTIME_DIR

CACHE = RUNTIME_DIR / "tryon_cache"
VERSION = "overlay21"
SHOT_SPAN = 1.08                                         # the shot frames 1.08 x body height (mannequinShot.js)
_photo_cache: dict[str, dict] = {}
_lock = threading.Lock()


# ------------------------------------------------------------------ the catalogue photo (analysed once per product)
def _photo(product: dict) -> dict | None:
    from . import garment_vision as gv
    path = gv.image_path(product)
    if not path or not Path(path).exists():
        return None
    k = f"{product['id']}|{Path(path).name}"
    with _lock:
        if k in _photo_cache:
            return _photo_cache[k]
    img = cv2.imread(str(path), cv2.IMREAD_COLOR)
    if img is None:
        return None
    side = CACHE / f"ovp_{Path(path).stem}.npz"
    if side.exists():
        d = np.load(side)
        cat, lm = d["cat"], (d["lm"] if d["lm"].size else None)
    else:
        cat, lm = gv._segment(img)
        np.savez_compressed(side, cat=cat, lm=lm if lm is not None else np.zeros((0,)))
    a = gv.analyse(product) or {}
    tile = None
    tp = gv.tile_path(product)
    if tp:
        tile = cv2.imread(str(tp), cv2.IMREAD_COLOR)
    res = {"img": img, "cat": cat, "lm": lm, "tile": tile, "swatch_cm": float(a.get("swatch_cm") or 14),
           "printed": bool(a.get("printed")), "colour": a.get("colour_hex")}
    res["valid"] = _garment_pixels(product, res)
    res["hem"] = _photo_hem(product, res)
    v = res["valid"] > 0.5
    res["mean"] = np.median(img[v].reshape(-1, 3), axis=0).astype(np.float32) if v.sum() > 200 else None
    with _lock:
        _photo_cache[k] = res
    return res


def _long(product):
    c = product.get("category", "")
    return product["group"] == "dress" or "kurta" in c or "dress" in c


def _photo_hem(product, ph):
    """Where the garment ends on the model, relative to the body: ("knee", t) with t = 0 at the hips, 1 at the knees
    (kurtas, dresses) or ("hip", t) with t = 0 at the shoulders, 1 at the hips (tops). None when it can't be seen."""
    lm, m = ph["lm"], ph.get("match")
    if lm is None or m is None or product["group"] == "bottom":
        return None
    h, w = m.shape
    if min(lm[11, 2], lm[12, 2], lm[23, 2], lm[24, 2]) < 0.3:
        return None
    sh, hip = (lm[11, 1] + lm[12, 1]) / 2, (lm[23, 1] + lm[24, 1]) / 2
    kv = [i for i in (25, 26) if lm[i, 2] > 0.2]
    knee = float(np.mean([lm[i, 1] for i in kv])) if kv else hip + 0.85 * (hip - sh)   # thigh ~ 0.85 x torso
    if knee - hip < 0.55 * (hip - sh):
        return None                                             # sitting: the hem lies in the lap
    xa, xb = sorted((lm[23, 0], lm[24, 0]))
    pad = 0.15 * (xb - xa)
    xa, xb = int(max(0, xa + pad)), int(min(w, xb - pad))      # the middle between the hips
    if xb - xa < 6:
        return None
    frac = np.convolve(m[:, xa:xb].mean(1), np.ones(5) / 5, mode="same")
    if ph.get("match_dom") is not None:                         # a print: its colours, with some of its main colour
        dom = np.convolve(ph["match_dom"][:, xa:xb].mean(1), np.ones(9) / 9, mode="same")
        frac = np.where(dom > 0.08, frac, 0)
    gap = int(0.3 * (hip - sh))                                # a hand / bag / shadow may interrupt the fabric
    y, last = int(hip), int(hip)
    while y < h and y - last <= gap:
        if frac[y] > 0.35:
            last = y
        y += 1
    y = last
    if (frac[int(hip):y + 1] > 0.35).mean() < 0.6:
        return None                                             # mostly hidden (bag, hands): no reliable hem
    if y >= h - 6:
        return None                                             # the photo is cropped above the hem
    below = ph.get("looks_like")
    if below is not None:
        yb = slice(min(h - 1, y + 8), min(h, y + 8 + int(0.15 * (hip - sh))))
        if below[yb, xa:xb].mean() > 0.4:
            return None       # the fabric seems to go on (the segmenter lost it): don't trust this hem, keep the 3D length
    if not _long(product):
        return None                                             # tops keep the 3D garment's length
    t = (y - hip) / (knee - hip)
    return ("knee", float(t)) if 0.0 < t < 2.6 else None



def _core(product, lm, h, w):
    """A region of the photo that is certainly the garment (between the joints)."""
    m = np.zeros((h, w), bool)
    if lm is None:
        return m
    P = lambda i: lm[i, :2]
    if product["group"] == "bottom":
        for a, b in ((23, 25), (24, 26)):                     # thighs
            if min(lm[a, 2], lm[b, 2]) > 0.3:
                pa, pb = P(a), P(b)
                for t in np.linspace(0.15, 0.85, 12):
                    c = pa + (pb - pa) * t
                    cv2.circle(m.view(np.uint8), (int(c[0]), int(c[1])), int(0.06 * np.linalg.norm(pb - pa)) + 2, 1, -1)
    else:
        q = np.array([P(11) * 0.75 + P(24) * 0.25, P(12) * 0.75 + P(23) * 0.25, P(24) * 0.7 + P(11) * 0.3, P(23) * 0.7 + P(12) * 0.3])
        cv2.fillPoly(m.view(np.uint8), [q.astype(np.int32)], 1)   # inner chest / belly quad (arms rarely cover all of it)
    return m


def _garment_pixels(product: dict, ph: dict) -> np.ndarray:
    """Pixels of the photo that show THIS garment: clothes, inside the garment's band, and (plain garments) its colour."""
    from . import garment_vision as gv
    img, cat, lm = ph["img"], ph["cat"], ph["lm"]
    h, w = cat.shape
    clothes = (cat == gv.CLOTHES).astype(np.uint8)
    y0, y1 = gv._band(product["group"], product.get("category", ""), lm, h)
    band = np.zeros((h, w), np.uint8)
    top = y0 - int(0.04 * h)
    if lm is not None and product["group"] != "bottom":                # collars and shoulders sit well above the
        sh_y, hip_y = (lm[11, 1] + lm[12, 1]) / 2, (lm[23, 1] + lm[24, 1]) / 2   # shoulder joints of a turned pose
        top = min(top, int(sh_y - 0.3 * (hip_y - sh_y)))
    band[max(0, top):min(h, y1 + int(0.03 * h))] = 1
    g = (clothes & band).astype(bool)
    core = _core(product, lm, h, w) & g                      # surely this garment: chest (tops) / thighs (bottoms)
    if core.sum() > 300:
        # the garment's own colours (k-means palette of the core); other garments, hands, bags fall outside it
        lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)
        pts = lab[core][:: max(1, int(core.sum() // 6000))]
        k = 5 if ph["printed"] else 2
        _, _, cent = cv2.kmeans(pts, k, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.5), 3, cv2.KMEANS_PP_CENTERS)
        wv = np.array([0.4, 1, 1], np.float32)
        d = np.min(np.stack([np.sqrt((((lab - c) ** 2) * wv).sum(-1)) for c in cent]), axis=0)
        dc = np.min(np.stack([np.sqrt((((pts - c) ** 2) * wv).sum(-1)) for c in cent]), axis=0)
        ph["match"] = clothes.astype(bool) & (d < max(10.0, float(np.percentile(dc, 95)) * 1.35))   # for the hem
        if ph["printed"]:
            # every colour of a print counts, but only inside the extent of the garment's main colour (its biggest
            # palette cluster, closed over and filled through the motifs): background / other clothes stay out
            lab_c = np.argmin(np.stack([(((pts - c) ** 2) * wv).sum(-1) for c in cent]), axis=0)
            top = np.bincount(lab_c, minlength=k).argmax()
            big = cent[top]
            dm = np.sqrt((((lab - big) ** 2) * wv).sum(-1))
            spread = float(np.percentile(np.sqrt((((pts[lab_c == top] - big) ** 2) * wv).sum(-1)), 90))
            dom = ((dm < max(12.0, spread * 1.4)) & g).astype(np.uint8)
            ph["match_dom"] = clothes.astype(bool) & (dm < max(12.0, spread * 1.4))   # hem: some main colour too
            ph["looks_like"] = dm < max(12.0, spread * 1.4)        # the main colour, wherever (segmenter or not)
            ks = max(5, int(0.015 * h)) | 1
            ext = cv2.morphologyEx(dom, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ks, ks)))
            cnt, _ = cv2.findContours(ext, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            cnt = [c for c in cnt if cv2.contourArea(c) > 0.002 * h * w]
            ext = np.zeros_like(ext)
            cv2.drawContours(ext, cnt, -1, 1, -1)
            ext = cv2.morphologyEx(ext, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ks, ks)))
            g &= ext.astype(bool)
        else:
            # plain: its own shades only (chroma counts most - a white strap / bag on light blue is not the dress)
            wv = np.array([0.25, 1, 1], np.float32)
            lab_s = cv2.GaussianBlur(lab, (0, 0), 2.0)               # heathered / slub yarns are noisy per pixel
            d = np.min(np.stack([np.sqrt((((lab_s - c) ** 2) * wv).sum(-1)) for c in cent]), axis=0)
            dc = np.min(np.stack([np.sqrt((((pts - c) ** 2) * wv).sum(-1)) for c in cent]), axis=0)
            g &= d < min(18.0, max(9.0, float(np.percentile(dc, 95)) * 1.3))
            ph["match"] = clothes.astype(bool) & (d < min(18.0, max(9.0, float(np.percentile(dc, 95)) * 1.3)))
            ph["looks_like"] = d < min(18.0, max(9.0, float(np.percentile(dc, 95)) * 1.3))
            # a chest print, logo, text or buttons are enclosed by the fabric: put those holes back (not hands / skin)
            gu = g.astype(np.uint8)
            n, lab_h, st, _ = cv2.connectedComponentsWithStats((1 - gu), connectivity=4)
            for i in range(1, n):
                x, y, ww_, hh_, area = st[i]
                if area > 0.02 * h * w or x == 0 or y == 0 or x + ww_ >= w or y + hh_ >= h:
                    continue
                hole = lab_h[y:y + hh_, x:x + ww_] == i
                ring = cv2.dilate(hole.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool) & ~hole
                if ring.any() and gu[y:y + hh_, x:x + ww_][ring].mean() > 0.85 and \
                        (cat[y:y + hh_, x:x + ww_][hole] == gv.CLOTHES).mean() > 0.8:
                    g[y:y + hh_, x:x + ww_] |= hole
    if lm is not None and product["group"] != "bottom":
        # an arm held across the body hides the torso: those pixels are the sleeve, not the front panel
        quad = np.array([lm[11, :2], lm[12, :2], lm[24, :2], lm[23, :2]], np.float32)
        shw = float(np.linalg.norm(lm[11, :2] - lm[12, :2]))
        arms = np.zeros((h, w), np.uint8)
        for sh_i, el_i, wr_i in ((11, 13, 15), (12, 14, 16)):
            pts_a = [lm[i, :2] for i in (sh_i, el_i, wr_i) if lm[i, 2] > 0.3]
            inside = any(cv2.pointPolygonTest(quad, (float(q[0]), float(q[1])), True) > 0.08 * shw for q in pts_a[1:])
            if inside:
                for q0, q1 in zip(pts_a[1:-1] if len(pts_a) > 2 else pts_a[:1], pts_a[2:] if len(pts_a) > 2 else pts_a[1:]):
                    cv2.line(arms, tuple(int(v) for v in q0), tuple(int(v) for v in q1), 1, max(3, int(0.32 * shw)))
        g &= ~arms.astype(bool)
    g = cv2.morphologyEx(g.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    g = cv2.erode(g, np.ones((3, 3), np.uint8))               # stay off the garment's edge (background bleed)
    return g.astype(np.float32)


# ------------------------------------------------------------------ part-by-part mapping (mannequin -> photo)
MP = {"shL": 11, "shR": 12, "elL": 13, "elR": 14, "wrL": 15, "wrR": 16, "hipL": 23, "hipR": 24, "knL": 25, "knR": 26, "anL": 27, "anR": 28}
MQ = {"shL": "upperarm01.L", "shR": "upperarm01.R", "elL": "lowerarm01.L", "elR": "lowerarm01.R", "wrL": "wrist.L", "wrR": "wrist.R",
      "hipL": "upperleg01.L", "hipR": "upperleg01.R", "knL": "lowerleg01.L", "knR": "lowerleg01.R", "anL": "foot.L", "anR": "foot.R"}


def _seg_dist(X, Y, a, b):
    ab = np.array(b, np.float32) - np.array(a, np.float32)
    t = np.clip(((X - a[0]) * ab[0] + (Y - a[1]) * ab[1]) / max(1e-6, float(ab @ ab)), 0, 1)
    return np.hypot(X - (a[0] + t * ab[0]), Y - (a[1] + t * ab[1]))


def _poly_dist(shape, poly, x0, y0):
    m = np.ones(shape, np.uint8)
    cv2.fillPoly(m, [np.round(np.array(poly) - [x0, y0]).astype(np.int32)], 0)
    return cv2.distanceTransform(m, cv2.DIST_L2, 5)


def _similarity(a, b, c, d, X, Y, clamp):
    """Map points near segment a->b like the segment c->d (rotation + uniform scale)."""
    za, zb, zc, zd = complex(*a), complex(*b), complex(*c), complex(*d)
    k = (zd - zc) / (zb - za) if zb != za else 1
    s = abs(k)
    if s > 0:
        k = k / s * min(max(s, clamp[0]), clamp[1])
    Z = (X + 1j * Y) - za
    W = zc + Z * k
    return W.real.astype(np.float32), W.imag.astype(np.float32)


def _homography(src4, dst4, X, Y):
    Hm = cv2.getPerspectiveTransform(np.float32(src4), np.float32(dst4))
    den = Hm[2, 0] * X + Hm[2, 1] * Y + Hm[2, 2]
    den = np.where(np.abs(den) < 1e-6, 1e-6, den)
    return ((Hm[0, 0] * X + Hm[0, 1] * Y + Hm[0, 2]) / den).astype(np.float32), ((Hm[1, 0] * X + Hm[1, 1] * Y + Hm[1, 2]) / den).astype(np.float32)


def _top_at(mask, x, y, span=3):
    """Top of the garment silhouette in the columns around x, searching upwards from y (None if none)."""
    x = int(round(x))
    best = None
    for xi in range(x - span, x + span + 1):
        yy = int(y)
        if 0 <= xi < mask.shape[1] and 0 < yy < mask.shape[0] and mask[yy, xi]:
            while yy > 0 and mask[yy - 1, xi]:              # climb to the top of this run (not hair / a strap above)
                yy -= 1
            best = yy if best is None else min(best, yy)
    return best


def _shoulder_points(sh, hip, mask):
    """Shoulder points re-anchored the same way in the photo and on the mannequin: the top of the garment straight
    above the shoulder joint, plus 6% of the torso (pose models and the rig place the joint itself differently)."""
    out = {}
    torso = (abs(hip["L"][1] - sh["L"][1]) + abs(hip["R"][1] - sh["R"][1])) / 2
    for s_ in "LR":
        x, y = sh[s_]
        top = _top_at(mask, x, y + 0.02 * torso)
        out[s_] = (x, top + 0.06 * torso) if top is not None and y - top < 0.35 * torso else (x, y)
    return out


def _mapping(product, joints, lm, box, H_px, mmask=None, pmask=None):
    """Photo coordinates for every pixel of the box around the garment (None if the photo has no usable pose)."""
    if lm is None:
        return None
    x0, y0, x1, y1 = box
    Y, X = np.mgrid[y0:y1, x0:x1].astype(np.float32)
    m = {k: tuple(joints[v]) for k, v in MQ.items() if v in joints}
    p = {k: (float(lm[i, 0]), float(lm[i, 1])) for k, i in MP.items()}
    vis = {k: float(lm[i, 2]) for k, i in MP.items()}
    if product["group"] != "bottom" and mmask is not None and pmask is not None and all(k in m for k in ("shL", "shR", "hipL", "hipR")):
        a_ = _shoulder_points({"L": m["shL"], "R": m["shR"]}, {"L": m["hipL"], "R": m["hipR"]}, mmask)
        b_ = _shoulder_points({"L": p["shL"], "R": p["shR"]}, {"L": p["hipL"], "R": p["hipR"]}, pmask)
        m["shL"], m["shR"], p["shL"], p["shR"] = a_["L"], a_["R"], b_["L"], b_["R"]
    if any(k not in m for k in ("shL", "shR", "hipL", "hipR")) or min(vis["shL"], vis["shR"], vis["hipL"], vis["hipR"]) < 0.3:
        return None
    torso_m = float(np.hypot(*(np.subtract(m["hipL"], m["shL"]))) + np.hypot(*(np.subtract(m["hipR"], m["shR"])))) / 2
    torso_p = float(np.hypot(*(np.subtract(p["hipL"], p["shL"]))) + np.hypot(*(np.subtract(p["hipR"], p["shR"])))) / 2
    s0 = torso_p / max(1.0, torso_m)
    clamp = (0.7 * s0, 1.45 * s0)
    sig = 0.05 * H_px
    parts = []                                          # (weight, map x, map y)
    bottom = product["group"] == "bottom"
    long_ = product["group"] == "dress" or "kurta" in product.get("category", "") or "dress" in product.get("category", "")
    knees = min(vis["knL"], vis["knR"]) > 0.3
    if not bottom:
        quad_m = [m["shL"], m["shR"], m["hipR"], m["hipL"]]
        quad_p = [p["shL"], p["shR"], p["hipR"], p["hipL"]]
        # a turned body: the front centre line (placket, print centre) lies off the shoulders' midpoint by about
        # chest depth x sin(turn); the turn comes from how narrow the shoulders look against the mannequin's
        ratio_p = abs(p["shL"][0] - p["shR"][0]) / max(1.0, torso_p)
        ratio_m = abs(m["shL"][0] - m["shR"][0]) / max(1.0, torso_m)
        cos_t = min(1.0, ratio_p / max(1e-3, ratio_m))
        mid_x = (p["shL"][0] + p["shR"][0]) / 2
        face = float(lm[0, 0]) - mid_x if lm[0, 2] > 0.3 else 0.0
        if cos_t < 0.97 and abs(face) > 0.03 * torso_p:
            off = 0.3 * abs(p["shL"][0] - p["shR"][0]) / max(cos_t, 0.5) * np.sqrt(1 - cos_t ** 2) * np.sign(face)
            quad_p = [(q[0] + off, q[1]) for q in quad_p]
        d = _poly_dist(X.shape, quad_m, x0, y0)
        parts.append((np.exp(-(d / sig) ** 2), *_homography(quad_m, quad_p, X, Y)))
        for s in "LR":                                    # sleeves
            if vis[f"el{s}"] > 0.3 and f"el{s}" in m:
                d = _seg_dist(X, Y, m[f"sh{s}"], m[f"el{s}"])
                parts.append((np.exp(-(d / (0.6 * sig)) ** 2) * 1.4, *_similarity(m[f"sh{s}"], m[f"el{s}"], p[f"sh{s}"], p[f"el{s}"], X, Y, clamp)))
                if vis[f"wr{s}"] > 0.3 and f"wr{s}" in m:
                    d = _seg_dist(X, Y, m[f"el{s}"], m[f"wr{s}"])
                    parts.append((np.exp(-(d / (0.6 * sig)) ** 2) * 1.4, *_similarity(m[f"el{s}"], m[f"wr{s}"], p[f"el{s}"], p[f"wr{s}"], X, Y, clamp)))
        if long_ and knees:                               # skirt of a dress / kurta: hips -> knees
            q2m = [m["hipL"], m["hipR"], m["knR"], m["knL"]]
            q2p = [p["hipL"], p["hipR"], p["knR"], p["knL"]]
            d = _poly_dist(X.shape, q2m, x0, y0)
            parts.append((np.exp(-(d / sig) ** 2), *_homography(q2m, q2p, X, Y)))
    else:
        q2m = [m["hipL"], m["hipR"], m["knR"], m["knL"]] if knees else None
        if q2m:
            q2p = [p["hipL"], p["hipR"], p["knR"], p["knL"]]
            d = _poly_dist(X.shape, q2m, x0, y0)
            parts.append((np.exp(-(d / sig) ** 2) * 0.6, *_homography(q2m, q2p, X, Y)))
        for s in "LR":
            if knees:
                d = _seg_dist(X, Y, m[f"hip{s}"], m[f"kn{s}"])
                parts.append((np.exp(-(d / (0.7 * sig)) ** 2), *_similarity(m[f"hip{s}"], m[f"kn{s}"], p[f"hip{s}"], p[f"kn{s}"], X, Y, clamp)))
                if vis[f"an{s}"] > 0.3:
                    d = _seg_dist(X, Y, m[f"kn{s}"], m[f"an{s}"])
                    parts.append((np.exp(-(d / (0.7 * sig)) ** 2), *_similarity(m[f"kn{s}"], m[f"an{s}"], p[f"kn{s}"], p[f"an{s}"], X, Y, clamp)))
    if not parts:
        return None
    wsum = sum(w for w, _, _ in parts) + 1e-8
    mx = sum(w * a for w, a, _ in parts) / wsum
    my = sum(w * b for w, _, b in parts) / wsum
    return mx.astype(np.float32), my.astype(np.float32)


# ------------------------------------------------------------------ painting one view
def _tiled(tile, shape, px):
    """The seamless fabric swatch repeated over `shape`, one repeat = px pixels."""
    t = cv2.resize(tile, (max(4, int(px)), max(4, int(px))), interpolation=cv2.INTER_AREA)
    reps = (shape[0] // t.shape[0] + 2, shape[1] // t.shape[1] + 2, 1)
    return np.tile(t, reps)[:shape[0], :shape[1]].astype(np.float32)


def _lum(img):
    return img[..., 0] * 0.114 + img[..., 1] * 0.587 + img[..., 2] * 0.299


def _nblur(img, w, sg):
    """Blur of img counting only pixels with weight w (normalised convolution)."""
    num = cv2.GaussianBlur(img * w[..., None], (0, 0), sg)
    den = cv2.GaussianBlur(w, (0, 0), sg)[..., None]
    return num / (den + 1e-5), den[..., 0]


def _extend(img, w, base_c):
    """Fill where w ~ 0 with the nearby weighted colour (normalised convolution, fine to coarse)."""
    out = np.broadcast_to(base_c, img.shape).astype(np.float32).copy()
    for sg in (160, 64, 24, 8):
        est, den = _nblur(img, w, sg)
        ok = np.clip(den / 0.08, 0, 1)
        out = out * (1 - ok[..., None]) + est * ok[..., None]
    return out


def _box(main, pad=12):
    h, w = main.shape
    ys, xs = np.nonzero(main)
    return max(0, xs.min() - pad), max(0, ys.min() - pad), min(w, xs.max() + pad + 1), min(h, ys.max() + pad + 1)


def _front_cloth(product, ph, shot, main, joints, H_px):
    """The front view's fabric (no lighting) over the garment's box -> (cloth, box, centre x) or None."""
    x0, y0, x1, y1 = box = _box(main)
    if ph is None:
        return None
    from . import garment_vision as gv
    mp_ = _mapping(product, joints, ph["lm"], box, H_px, main, ph["cat"] == gv.CLOTHES)
    mbox = main[y0:y1, x0:x1]
    xs = np.nonzero(mbox)[1]
    cx = float(np.mean([joints[k][0] for k in ("upperarm01.L", "upperarm01.R", "upperleg01.L", "upperleg01.R") if k in joints]) - x0) \
        if any(k in joints for k in ("upperarm01.L", "upperleg01.L")) else float(xs.mean())
    col = ph["mean"] if ph.get("mean") is not None else (np.array(_hex_bgr(ph["colour"]), np.float32) if ph.get("colour") else np.full(3, 150, np.float32))
    if mp_ is None:
        return np.broadcast_to(col, mbox.shape + (3,)).astype(np.float32).copy(), box, cx, col
    mx, my = mp_
    lm = ph["lm"]
    hip_p, kn_p, sh_p = (lm[23, 1] + lm[24, 1]) / 2, (lm[25, 1] + lm[26, 1]) / 2, (lm[11, 1] + lm[12, 1]) / 2
    seated = product["group"] != "bottom" and kn_p - hip_p < 0.55 * (hip_p - sh_p)
    valid = ph["valid"]
    if seated:
        # a sitting model's garment bunches into the lap well above the hip joints (folds, clasped hands): use the
        # photo only down to the lower chest / belly; below that the plain colour or the print from above takes over
        cut, fade = hip_p - 0.3 * (hip_p - sh_p), 0.05 * (hip_p - sh_p)
        rows = np.arange(valid.shape[0], dtype=np.float32)[:, None]
        valid = (valid.astype(np.float32) * np.clip((cut - rows) / fade + 0.5, 0, 1)).astype(np.float32)
    warped = cv2.remap(ph["img"], mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0).astype(np.float32)
    V = cv2.remap(valid, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    V = cv2.GaussianBlur(np.clip((V - 0.35) / 0.4, 0, 1), (0, 0), 1.2) * mbox
    if seated and "upperleg01.L" in joints:
        # the model is sitting: below the hips the photo shows a lap, not the hanging skirt
        hy = (joints["upperleg01.L"][1] + joints.get("upperleg01.R", joints["upperleg01.L"])[1]) / 2 - y0 - 0.03 * H_px
        V = V * np.clip((hy - np.arange(V.shape[0], dtype=np.float32))[:, None] / (0.02 * H_px) + 0.5, 0, 1)
    # garments are (nearly) left-right symmetric: what a hand / bag hides on one side is shown by the other
    hh, ww = mbox.shape
    Yl, Xl = np.mgrid[0:hh, 0:ww].astype(np.float32)
    mxr = (2 * cx - Xl).astype(np.float32)
    wm = cv2.remap(warped, mxr, Yl, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    Vm = cv2.remap(V, mxr, Yl, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    Vm = Vm * (1 - V)
    W = V + Vm
    img = (warped * V[..., None] + wm * Vm[..., None]) / (W[..., None] + 1e-5)
    if W.sum() < 50:
        return np.broadcast_to(col, mbox.shape + (3,)).astype(np.float32).copy(), box, cx, col
    if ph["printed"]:
        # holes too big for the mirror (a slit, trousers below a kurta's hem): repeat the print from just above,
        # one pattern row at a time
        step = max(8, int(0.06 * H_px))
        for _ in range(12):
            hole = (W < 0.5) & mbox
            if not hole.any():
                break
            up_i = np.roll(img, step, axis=0)
            up_w = np.roll(W, step, axis=0)
            up_w[:step] = 0
            take = hole & (up_w > 0.5)
            if not take.any():
                break
            img[take] = up_i[take]
            W = np.where(take, up_w, W)
        # take the model's lighting out: divide by the photo's own low-frequency brightness
        low, _ = _nblur(img, W, max(6.0, 0.07 * H_px))
        target = float(np.median(_lum(img)[W > 0.6])) if (W > 0.6).any() else float(_lum(low).mean())
        flat = img * np.clip(target / np.maximum(_lum(low), 1.0), 0.65, 1.6)[..., None]
        mean_c = (flat * W[..., None])[mbox].sum(0) / max(1e-3, W[mbox].sum())
        fill = _extend(flat, W, mean_c)
        cloth = flat * W[..., None] + fill * (1 - W[..., None])
    else:
        # plain fabric: one even colour (the mannequin brings the folds and light) + the photo's fine detail only -
        # buttons, placket and collar lines, stitching, a chest print or logo
        det_s = max(3.0, 0.008 * H_px)
        W = np.clip((cv2.erode(W, np.ones((5, 5), np.uint8)) - 0.6) / 0.4, 0, 1)   # solidly valid only: no bag / hand edges
        W = cv2.GaussianBlur(W, (0, 0), 1.5)
        loc, _ = _nblur(img, W, det_s)
        rgb = img / np.maximum(loc, 1.0)                         # keeps the colour of prints / embroidery
        r_ok = np.clip(rgb, 0.55, 1.6)
        # a much fuller body than the model's: the photo is stretched sideways far more than down, which bends its
        # seams and folds into waves - keep less of its detail there
        gx = np.abs(np.gradient(mx, axis=1)) + 1e-3
        gy = np.abs(np.gradient(my, axis=0)) + 1e-3
        aniso = cv2.GaussianBlur((gy / gx).astype(np.float32), (0, 0), 0.02 * H_px)
        amp = np.clip(1.0 - (aniso - 1.3) / 0.8, 0.35, 1.0) * 0.9
        r_ok = 1 + (r_ok - 1) * amp[..., None]
        # where the photo shows no usable cloth (a seated lap, hands, a bag) carry the weave on from just above,
        # one band at a time, with its contrast capped (texture only: no repeated buttons or seams)
        R, Wf = r_ok * W[..., None] + (1 - W[..., None]), W.copy()
        grain = R / np.maximum(cv2.GaussianBlur(R, (0, 0), 1.2), 1e-3)          # the weave only: seams / folds removed
        G_ = 1 + np.clip(grain - 1, -0.04, 0.04)
        step = max(8, int(0.05 * H_px))
        for it in range(16):
            hole = (Wf < 0.5) & mbox
            if not hole.any():
                break
            up_r, up_w = np.roll(np.roll(G_, step, axis=0), 7 * (it + 1), axis=1), np.roll(Wf, step, axis=0)
            up_w[:step] = 0
            take = hole & (up_w > 0.5)
            if not take.any():
                break
            R[take] = up_r[take]
            G_[take] = up_r[take]
            Wf = np.where(take, up_w, Wf)
        Wf = cv2.GaussianBlur(Wf, (0, 0), 2.0)[..., None]
        cloth = col * (R * Wf + (1 - Wf))
    return np.clip(cloth, 0, 255), box, cx, (None if ph["printed"] else col)


def _other_view(front, main, yaw, joints):
    """A side / back view's fabric from the front's: same scale, centred, mirrored for the back."""
    cloth_f, _, fcx, even = front
    x0, y0, x1, y1 = box = _box(main)
    mbox = main[y0:y1, x0:x1]
    hh, ww = mbox.shape
    if even is not None:
        return np.broadcast_to(even, (hh, ww, 3)).astype(np.float32).copy(), box
    ys, xs = np.nonzero(mbox)
    s = (cloth_f.shape[0]) / max(1, hh)                      # same garment height -> same scale
    cx = float(xs.mean())
    Yl, Xl = np.mgrid[0:hh, 0:ww].astype(np.float32)
    sign = -1 if yaw == 180 else 1
    dx = (Xl - cx) * s
    if yaw == 180:
        # the back has no placket / buttons: take each half from beside the front's centre line, not on it
        gap, half = 0.1 * cloth_f.shape[1], 0.32 * cloth_f.shape[1]     # placket zone, torso half-width
        a_ = np.abs(dx)
        dx = np.sign(dx) * np.where(a_ < half, gap + a_ * (half - gap) / half, a_)
    mx = (fcx + sign * dx).astype(np.float32)
    my = (Yl * s).astype(np.float32)
    return cv2.remap(cloth_f, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT), box


def _finish(shot, a_main, cloth, box, skin=None):
    x0, y0, x1, y1 = box
    if skin is not None:
        # the fabric also under a hand resting on it (the browser draws the 3D hand over it again; a larger size's
        # garment reaching there then shows fabric, not a hole)
        on = (a_main > 0.5).astype(np.uint8)
        near = cv2.dilate(on, np.ones((25, 25), np.uint8)).astype(bool)
        rim = cv2.dilate(on, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))).astype(bool)   # a margin past the edge
        a_main = np.maximum(a_main, ((skin & near) | rim).astype(np.float32))
    mbox = a_main[y0:y1, x0:x1] > 0.5
    g = _lum(shot[y0:y1, x0:x1].astype(np.float32))           # the mannequin's shading (grey render vs its average)
    ref_l = float(np.percentile(g[mbox], 60)) if mbox.any() else 128.0
    r = g / max(ref_l, 1.0)
    # shadows keep their depth, highlights are compressed hard (a light fabric must not wash out to white)
    shade = np.where(r > 1, 1 + 0.6 * np.tanh((r - 1) / 0.6) * 0.35, np.clip(r, 0.35, 1) ** 0.85)
    cloth = np.clip(cloth * shade[..., None], 0, 255)
    out = shot.astype(np.float32).copy()
    a = a_main[y0:y1, x0:x1][..., None]
    out[y0:y1, x0:x1] = cloth * a + out[y0:y1, x0:x1] * (1 - a)
    return out.astype(np.uint8)


def _layers(ids, shape):
    h, w = shape
    ids = cv2.resize(ids, (w, h), interpolation=cv2.INTER_NEAREST) if ids.shape[:2] != (h, w) else ids
    a_main = ids[..., 2].astype(np.float32) / 255.0          # BGR: R = garment (anti-aliased edge = soft alpha)
    main, base, skin = a_main > 0.5, ids[..., 1] > 127, ids[..., 0] > 127
    # the 3D base layer poking through the garment (a small island enclosed by it) is the garment
    n, lab, st, _ = cv2.connectedComponentsWithStats((~main).astype(np.uint8), connectivity=4)
    for i in range(1, n):
        x, y, ww, hh, area = st[i]
        if area < 0.002 * h * w and x > 0 and y > 0 and x + ww < w and y + hh < h:
            isl = lab == i
            ring = cv2.dilate(isl.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool) & ~isl
            if main[ring].mean() > 0.9 and not skin[isl].any():
                main |= isl
                a_main[isl] = 1.0
                base &= ~isl
    return a_main, main, base, skin


def paint_all(product: dict, shots: list, ids: list, joints: list, height_cm: float, yaws=(0, 90, 180, 270)):
    """-> [(picture, layer mask)] for every view; the front is painted from the photo, the others from the front."""
    ph = _photo(product)
    lower = product["group"] == "bottom"
    L = [_layers(i, s.shape[:2]) for s, i in zip(shots, ids)]
    H_px = shots[0].shape[0] / SHOT_SPAN
    # the garment's real length: its hem where the photo shows it on the model (relative to hips and knees), the
    # same row in every view (one camera height); the 3D cut is only ever shortened to it, never lengthened
    j0 = joints[0] if joints else {}
    hem = ph.get("hem") if ph is not None else None
    if hem and all(k in j0 for k in ("upperleg01.L", "upperleg01.R", "lowerleg01.L", "lowerleg01.R")):
        hip_y = (j0["upperleg01.L"][1] + j0["upperleg01.R"][1]) / 2
        knee_y = (j0["lowerleg01.L"][1] + j0["lowerleg01.R"][1]) / 2
        row = hip_y + hem[1] * (knee_y - hip_y)
        cut = []
        for a_main, main, base, skin in L:
            ramp = np.clip(row + 1.0 - np.arange(main.shape[0], dtype=np.float32), 0, 1)[:, None]   # 1 px soft edge
            a2 = a_main * ramp
            cut.append((a2, a2 > 0.5, base, skin))
        L = cut
    front = None
    if L[0][1].any():
        front = _front_cloth(product, ph, shots[0], L[0][1], joints[0] if joints else {}, H_px)
    res = []
    for v, (shot, (a_main, main, base, skin)) in enumerate(zip(shots, L)):
        seg = _seg(main, base, skin, lower)
        if not main.any() or front is None:
            res.append((shot, seg))
            continue
        cloth, box = (front[0], front[1]) if v == 0 else _other_view(front, main, yaws[v], None)
        res.append((_finish(shot, a_main, cloth, box, skin if v == 0 else None), seg))
    return res


def paint(product, shot, ids, joints, height_cm, front=True):
    """Front view only (kept for tools)."""
    return paint_all(product, [shot], [ids], [joints], height_cm)[0]


def _hex_bgr(hx: str):
    hx = hx.lstrip("#")
    r, g, b = int(hx[0:2], 16), int(hx[2:4], 16), int(hx[4:6], 16)
    return [b, g, r]


def _seg(main, base, skin, main_lower):
    h, w = main.shape
    seg = np.zeros((h, w, 3), np.uint8)
    upper, lower = (base & ~main, main) if main_lower else (main, base & ~main)
    seg[..., 2] = upper * 255
    seg[..., 1] = lower * 255
    seg[..., 0] = (skin & ~main) * 255
    return seg


def paint_views(shot_paths: list, ids_paths: list, joints: list, product: dict, height_cm: float,
                out_paths: list, seg_paths: list) -> float:
    t = time.time()
    shots = [cv2.imread(str(p), cv2.IMREAD_COLOR) for p in shot_paths]
    ids = [cv2.imread(str(p), cv2.IMREAD_COLOR) for p in ids_paths]
    js = list(joints or []) + [{}] * (len(shots) - len(joints or []))
    for (final, seg), op, sp in zip(paint_all(product, shots, ids, js, height_cm), out_paths, seg_paths):
        stmp = sp.with_name(sp.stem + ".tmp.png")
        cv2.imwrite(str(stmp), seg)
        stmp.replace(sp)
        tmp = op.with_suffix(".tmp.jpg")
        cv2.imwrite(str(tmp), final, [cv2.IMWRITE_JPEG_QUALITY, 94])
        tmp.replace(op)
    return round(time.time() - t, 2)
