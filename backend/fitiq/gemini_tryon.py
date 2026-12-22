"""Photo-real look through the Gemini image API (4 views per product).

The browser renders the shopper's mannequin wearing the product's source size as plain grey cloth from four sides
(front, left, back, right), plus a flat "ID" picture of each view (red = the garment, green = the base layer it is
worn with, blue = skin). For every view Gemini repaints the grey placeholder as the real AW-26 garment from the
catalogue photo. The server then:
  1. aligns Gemini's picture back onto the render (it may shift or scale the figure a little),
  2. keeps Gemini's pixels only where the garment is (the placeholder's outline plus whatever it changed right next
     to it) - the mannequin, the base layer and the background stay exactly as rendered, so all views agree,
  3. writes the layer mask the 3D view needs (R = upper garment, G = lower garment, B = skin).

What is sent to Google: the catalogue product photo and the rendered mannequin pictures. No names, phone numbers,
profile ids or customer photos. The API key is the deployment's own: environment GEMINI_API_KEY or the file
runtime/gemini_key (never logged).
"""
from __future__ import annotations

import base64
import os
import time
from pathlib import Path

import cv2
import numpy as np

from .config import RUNTIME_DIR

KEY_FILE = RUNTIME_DIR / "gemini_key"
MODEL = os.environ.get("FITIQ_GEMINI_MODEL", "gemini-2.5-flash-image")
BASE = os.environ.get("FITIQ_GEMINI_BASE", "https://generativelanguage.googleapis.com/v1beta")
VIEWS = ["front", "left side", "back", "right side"]       # camera yaw 0, 90, 180, 270 degrees (see mannequinShot.js)


def _key() -> str | None:
    k = os.environ.get("GEMINI_API_KEY", "").strip()
    if not k:
        try:
            k = KEY_FILE.read_text().strip()
        except OSError:
            k = ""
    return k or None


def configured() -> bool:
    return _key() is not None


def _garment_word(product: dict) -> str:
    cat = (product.get("category") or "").lower()
    for w in ("t-shirt", "tshirt", "polo", "shirt", "kurta", "dress", "jeans", "chinos", "trousers", "top", "skirt"):
        if w in cat:
            return {"tshirt": "t-shirt"}.get(w, w)
    return {"bottom": "trousers", "dress": "dress"}.get(product.get("group"), "top")


def prompt(product: dict, view: int) -> str:
    g = _garment_word(product)
    side = VIEWS[view]
    back = (" This is the BACK view: show the back of the garment - the same fabric, colour and pattern continue around"
            " the body; only show buttons, pockets or prints on the back if the product really has them there.") if view == 2 else ""
    sidev = (" This is a SIDE view: show the garment's side seam, the sleeve from the side and the fabric wrapping around"
             " the body.") if view in (1, 3) else ""
    lower = " The other clothing on the mannequin must stay exactly as it is."
    return (
        f"Image 1 is a 3D render of a store mannequin seen from the {side}, wearing a plain grey placeholder {g}. "
        f"Image 2 is the catalogue photo of the real product, a {g}. "
        f"Repaint ONLY the grey placeholder so it becomes exactly this product: the same fabric, colour, pattern and its "
        f"scale, print, buttons, placket, pockets, collar, cuffs, hem and stitching, worn on the mannequin. Follow the "
        f"placeholder's outline, length and sleeve length closely (it shows how this size fits), with natural folds and "
        f"the render's soft studio lighting.{back}{sidev}{lower} "
        f"Keep everything else identical to image 1: the mannequin itself (smooth matte skin, no face, no hair, no "
        f"person), its pose, the camera framing and position, the plain background colour. Do not add accessories, "
        f"text, logos or a model from image 2. Output a single image with exactly the framing of image 1."
    )


def _call(shot: bytes, garment: bytes, garment_mime: str, text: str) -> bytes:
    import httpx
    body = {
        "contents": [{"parts": [
            {"text": text},
            {"inline_data": {"mime_type": "image/jpeg", "data": base64.b64encode(shot).decode()}},
            {"inline_data": {"mime_type": garment_mime, "data": base64.b64encode(garment).decode()}},
        ]}],
        "generationConfig": {"responseModalities": ["IMAGE"], "imageConfig": {"aspectRatio": "2:3"}},
    }
    r = httpx.post(f"{BASE}/models/{MODEL}:generateContent", json=body, timeout=90,
                   headers={"x-goog-api-key": _key() or "", "Content-Type": "application/json"})
    if r.status_code != 200:
        # the error body never contains the key; keep it short
        raise RuntimeError(f"Gemini HTTP {r.status_code}: {r.text[:200]}")
    d = r.json()
    for cand in d.get("candidates", []):
        for part in (cand.get("content") or {}).get("parts", []):
            blob = part.get("inlineData") or part.get("inline_data")
            if blob and blob.get("data"):
                return base64.b64decode(blob["data"])
    reason = (d.get("candidates") or [{}])[0].get("finishReason") or d.get("promptFeedback", {}).get("blockReason")
    raise RuntimeError(f"Gemini returned no image ({reason})")


# ------------------------------------------------------------------ fitting Gemini's picture back onto the render
def _fg(img: np.ndarray, bg: np.ndarray) -> np.ndarray:
    d = np.abs(img.astype(np.int16) - bg[None, None, :].astype(np.int16)).max(axis=2)
    m = (cv2.GaussianBlur(d.astype(np.float32), (5, 5), 0) > 22).astype(np.uint8)
    return cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))


def _align(out: np.ndarray, src: np.ndarray) -> np.ndarray:
    """Scale + shift Gemini's figure so its silhouette sits on the rendered one."""
    h, w = src.shape[:2]
    out = cv2.resize(out, (w, h), interpolation=cv2.INTER_AREA)
    bg = np.median(np.concatenate([src[:12, :12].reshape(-1, 3), src[:12, -12:].reshape(-1, 3)]), axis=0)
    a, b = _fg(src, bg), _fg(out, bg)
    ya, xa = np.nonzero(a)
    yb, xb = np.nonzero(b)
    if len(ya) < 500 or len(yb) < 500:
        return out
    # vertical extent sets the scale; the centre of mass of the upper body sets the shift (feet and hands vary)
    s = (ya.max() - ya.min()) / max(1, yb.max() - yb.min())
    if not 0.85 < s < 1.18:
        return out
    ta, tb = ya.min(), yb.min()
    ca = xa[ya < ta + (ya.max() - ta) * 0.6].mean()
    cb = xb[yb < tb + (yb.max() - tb) * 0.6].mean()
    M = np.float32([[s, 0, ca - s * cb], [0, s, ta - s * tb]])
    return cv2.warpAffine(out, M, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def finish(out_bytes: bytes, shot: np.ndarray, ids: np.ndarray, main_lower: bool) -> tuple[np.ndarray, np.ndarray]:
    """Gemini's picture -> (final picture, layer mask) in the render's frame."""
    out = cv2.imdecode(np.frombuffer(out_bytes, np.uint8), cv2.IMREAD_COLOR)
    if out is None:
        raise RuntimeError("Gemini image could not be decoded")
    out = _align(out, shot)
    h, w = shot.shape[:2]
    ids = cv2.resize(ids, (w, h), interpolation=cv2.INTER_NEAREST)
    main = ids[..., 2] > 127                                  # OpenCV is BGR: R = garment
    base = ids[..., 1] > 127
    skin = ids[..., 0] > 127
    # what Gemini changed next to the garment is garment too (its drape can sit a little outside the placeholder)
    diff = np.abs(cv2.GaussianBlur(out, (5, 5), 0).astype(np.int16) - cv2.GaussianBlur(shot, (5, 5), 0).astype(np.int16)).max(axis=2)
    near = cv2.dilate(main.astype(np.uint8), np.ones((17, 17), np.uint8)) > 0
    garment = main | ((diff > 28) & near)
    garment = cv2.morphologyEx(garment.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) > 0
    # keep the rendered mannequin / base layer / background everywhere else (all views stay consistent)
    alpha = cv2.GaussianBlur(garment.astype(np.float32), (5, 5), 0)[..., None]
    final = (out.astype(np.float32) * alpha + shot.astype(np.float32) * (1 - alpha)).astype(np.uint8)
    seg = np.zeros((h, w, 3), np.uint8)                       # RGB layer mask (written as PNG through OpenCV -> BGR)
    upper, lower = (base & ~garment, garment) if main_lower else (garment, base & ~garment)
    seg[..., 2] = upper * 255                                 # R
    seg[..., 1] = lower * 255                                 # G
    seg[..., 0] = (skin & ~garment) * 255                     # B
    return final, seg


def paint_view(shot_path: Path, ids_path: Path, garment_path: Path, product: dict, view: int, out_path: Path,
               seg_path: Path, main_lower: bool) -> float:
    """One view end to end; returns seconds. Retries once (the API occasionally returns text instead of an image)."""
    t = time.time()
    shot_b = shot_path.read_bytes()
    gb = garment_path.read_bytes()
    mime = "image/png" if garment_path.suffix.lower() == ".png" else "image/webp" if garment_path.suffix.lower() == ".webp" else "image/jpeg"
    err = None
    for attempt in range(2):
        try:
            res = _call(shot_b, gb, mime, prompt(product, view))
            shot = cv2.imread(str(shot_path), cv2.IMREAD_COLOR)
            ids = cv2.imread(str(ids_path), cv2.IMREAD_COLOR)
            final, seg = finish(res, shot, ids, main_lower)
            tmp = out_path.with_suffix(".tmp.jpg")
            cv2.imwrite(str(tmp), final, [cv2.IMWRITE_JPEG_QUALITY, 93])
            stmp = seg_path.with_name(seg_path.stem + ".tmp.png")
            cv2.imwrite(str(stmp), seg)
            stmp.replace(seg_path)
            tmp.replace(out_path)                             # atomic: readers never see half a file
            return round(time.time() - t, 1)
        except Exception as e:                                # noqa: BLE001 - reported to the caller after a retry
            err = e
            if "HTTP 4" in str(e) and "HTTP 429" not in str(e):
                break                                         # bad request / key: retrying won't help
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(str(err)[:300])
