"""Face texture for the 3D model.

From ONE front photo: find the face with the MediaPipe pose landmarker (nose, eyes, ears, mouth),
level the eyes, crop an aligned square, and keep only face skin (hair and background removed with the
selfie segmenter, edges feathered). Also samples skin and hair colour. Processed in memory; the photo
is not stored - the caller decides what (if anything) to keep, with the user's consent.
"""
from __future__ import annotations

import base64

import cv2
import numpy as np

from .pipeline import _load, _lock, decode_image

OUT = 384                     # texture size (px)
EYE_Y = 0.40                  # eyes sit 40% down the crop
SIDE_PER_EYE = 4.2            # crop width in eye-distances (forehead to chin, ear to ear)


def _hex(bgr):
    b, g, r = [int(x) for x in bgr]
    return f"#{r:02x}{g:02x}{b:02x}"


def face_texture(data: bytes) -> dict:
    import mediapipe as mp
    img = decode_image(data)
    if img is None:
        return {"ok": False, "reason": "That file isn't a readable image."}
    pose, seg = _load()
    rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    mpimg = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb))
    with _lock:
        pres = pose.detect(mpimg)
        sres = seg.segment(mpimg)
    if not pres.pose_landmarks:
        return {"ok": False, "reason": "No person found - use a clear front photo."}
    h, w = img.shape[:2]
    L = pres.pose_landmarks[0]
    P = lambda i: np.array([L[i].x * w, L[i].y * h])   # noqa: E731
    eye_a, eye_b = P(2), P(5)                          # subject's left / right eye
    if min(L[2].visibility, L[5].visibility, L[0].visibility) < 0.5:
        return {"ok": False, "reason": "The face isn't clearly visible - use a front photo looking at the camera."}
    left, right = (eye_a, eye_b) if eye_a[0] < eye_b[0] else (eye_b, eye_a)    # image left / right
    ed = float(np.linalg.norm(right - left))
    if ed < 12:
        return {"ok": False, "reason": "The face is too small in this photo - stand closer or crop the photo."}
    mid = (left + right) / 2
    ang = np.degrees(np.arctan2(right[1] - left[1], right[0] - left[0]))
    side = ed * SIDE_PER_EYE
    scale = OUT / side
    # rotate about the eye midpoint to level the eyes, scale, and place the eyes at (0.5, EYE_Y)
    M = cv2.getRotationMatrix2D((float(mid[0]), float(mid[1])), ang, scale)
    M[:, 2] += np.array([OUT * 0.5, OUT * EYE_Y]) - mid
    crop = cv2.warpAffine(img, M, (OUT, OUT), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    cat = sres.category_mask.numpy_view().squeeze().astype(np.uint8)
    cat_c = cv2.warpAffine(cat, M, (OUT, OUT), flags=cv2.INTER_NEAREST, borderValue=0)
    # mouth position in the crop (for vertical alignment on the model)
    mouth = (P(9) + P(10)) / 2
    mx, my = M @ np.array([mouth[0], mouth[1], 1.0])
    # alpha: face skin (+ the features inside it), no hair/background, feathered oval edge
    face = np.isin(cat_c, (3,)).astype(np.uint8)
    yy, xx = np.mgrid[0:OUT, 0:OUT]
    cy = (OUT * EYE_Y + my) / 2
    oval = (((xx - OUT / 2) / (OUT * 0.27)) ** 2 + ((yy - cy) / (OUT * 0.36)) ** 2) <= 1
    region = cv2.morphologyEx(((face | oval.astype(np.uint8)) & (cat_c != 1) & (cat_c != 0)).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    region &= oval.astype(np.uint8) | face
    alpha = cv2.GaussianBlur(region.astype(np.float32), (0, 0), OUT * 0.018)
    alpha = np.clip(alpha * 1.15, 0, 1)
    # colours: median face skin (cheeks) and hair
    skin_px = crop[(cat_c == 3)]
    hair_px = crop[(cat_c == 1)]
    skin = _hex(np.median(skin_px, axis=0)) if len(skin_px) > 50 else None
    hair = _hex(np.percentile(hair_px, 40, axis=0)) if len(hair_px) > 50 else None
    rgba = np.dstack([crop, (alpha * 255).astype(np.uint8)])
    ok, png = cv2.imencode(".png", rgba)
    return {
        "ok": True,
        "image": "data:image/png;base64," + base64.b64encode(png.tobytes()).decode(),
        "eyes": {"y": EYE_Y, "dx": 1 / SIDE_PER_EYE},        # eye centres at (0.5 -/+ dx/2, y)
        "mouth_y": round(float(my) / OUT, 4),
        "skin": skin, "hair": hair,
    }
