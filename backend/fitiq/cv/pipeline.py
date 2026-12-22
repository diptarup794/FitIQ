"""Image -> body observations pipeline (Model 1 front-end).

  1. Quality gate per photo (resolution, blur, lighting, exactly one person, full body,
     pose, view classification: front / side / back / angle45).
  2. Person segmentation (MediaPipe selfie-multiclass) + pose landmarks (MediaPipe Pose heavy).
  3. Scale from user height: cm/px = height / (head-top-to-floor pixels).
  4. Silhouette breadths (front/back) and depths (side) at anatomical levels, anchored to
     the shoulder & hip landmarks; limb lengths from landmarks.
  5. Multi-view consistency: the 45-degree width must agree with the ellipse implied by
     front breadth + side depth; disagreement lowers measurement confidence.
  6. Observations -> BodyMeasurementModel (calibrated, with intervals).

Privacy: raw images are processed in memory only and never written to disk. The UI only
receives a silhouette overlay (no photo pixels).
"""
from __future__ import annotations

import base64
import threading

import cv2
import numpy as np

from ..config import CV_MODELS_DIR

# ANSUR II mean landmark heights as a fraction of stature (computed from the survey).
FRACTIONS = {
    "male": {"acromial": 0.8195, "chest": 0.7256, "waist": 0.6030, "hip": 0.4970, "troch": 0.5200},
    "female": {"acromial": 0.8153, "chest": 0.7197, "waist": 0.6158, "hip": 0.5020, "troch": 0.5180},
}

_lock = threading.Lock()
_pose = None
_seg = None


def _load():
    global _pose, _seg
    if _pose is not None:
        return _pose, _seg
    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions, vision
    _pose = vision.PoseLandmarker.create_from_options(vision.PoseLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=str(CV_MODELS_DIR / "pose_landmarker_heavy.task")),
        running_mode=vision.RunningMode.IMAGE, num_poses=2, min_pose_detection_confidence=0.5,
        output_segmentation_masks=True))
    _seg = vision.ImageSegmenter.create_from_options(vision.ImageSegmenterOptions(
        base_options=BaseOptions(model_asset_path=str(CV_MODELS_DIR / "selfie_multiclass.tflite")),
        running_mode=vision.RunningMode.IMAGE, output_category_mask=True))
    _ = mp
    return _pose, _seg


def decode_image(data: bytes, max_side=1600) -> np.ndarray | None:
    arr = np.frombuffer(data, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        return None
    h, w = img.shape[:2]
    s = max_side / max(h, w)
    if s < 1:
        img = cv2.resize(img, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
    return img


def _run_models(img_bgr):
    import mediapipe as mp
    pose, seg = _load()
    rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)
    mpimg = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb))
    with _lock:
        pres = pose.detect(mpimg)
        sres = seg.segment(mpimg)
    cat = sres.category_mask.numpy_view().squeeze()
    person = (cat != 0).astype(np.uint8)
    if pres.segmentation_masks:
        pm = (pres.segmentation_masks[0].numpy_view().squeeze() > 0.5).astype(np.uint8)
        person = np.maximum(person, pm) if person.sum() < 0.6 * pm.sum() else person
    # keep the largest connected component
    n, lab, stats, _ = cv2.connectedComponentsWithStats(person, 8)
    if n > 1:
        k = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        person = (lab == k).astype(np.uint8)
    person = cv2.morphologyEx(person, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    return pres, person


def _lm(pres, h, w, idx=0):
    pts = pres.pose_landmarks[idx]
    return np.array([[p.x * w, p.y * h, p.visibility, p.z] for p in pts])


def classify_view(L) -> tuple[str, float]:
    """Front/back vs side vs 45 from shoulder & hip spread relative to torso length."""
    sh_w = np.linalg.norm(L[11, :2] - L[12, :2])
    hip_w = np.linalg.norm(L[23, :2] - L[24, :2])
    torso = np.linalg.norm((L[11, :2] + L[12, :2]) / 2 - (L[23, :2] + L[24, :2]) / 2)
    ratio = (sh_w + hip_w) / 2 / max(torso, 1)
    face_vis = float(np.mean(L[[0, 2, 5], 2]))
    if ratio < 0.22:
        return "side", ratio
    if ratio < 0.48:
        return "angle45", ratio
    # left shoulder appears on image-right when facing the camera
    facing = L[11, 0] > L[12, 0]
    return ("front" if (facing and face_vis > 0.5) else "back"), ratio


def quality_gate(img, pres, person, expected_view: str | None = None) -> dict:
    h, w = img.shape[:2]
    issues, tips = [], []
    score = 1.0
    if min(h, w) < 480:
        issues.append("low_resolution")
        tips.append("Use a higher-resolution photo (at least 720 px on the short side).")
        score -= 0.25
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    bright = float(gray.mean())
    if bright < 45:
        issues.append("too_dark")
        tips.append("The photo is too dark - stand facing a window or turn on more lights.")
        score -= 0.3
    elif bright > 225:
        issues.append("overexposed")
        tips.append("The photo is overexposed - avoid standing in direct light.")
        score -= 0.2
    blur = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    if blur < 25:
        issues.append("blurry")
        tips.append("The photo is blurry - hold the phone steady or use a timer.")
        score -= 0.3
    n_people = len(pres.pose_landmarks)
    if n_people == 0:
        return {"ok": False, "view": None, "score": 0.0, "issues": ["no_person"],
                "tips": ["We couldn't find a person. Stand 2-3 m from the camera, whole body in frame."]}
    if n_people > 1:
        issues.append("multiple_people")
        tips.append("Only one person should be in the photo.")
        score -= 0.6
    L = _lm(pres, h, w)
    view, ratio = classify_view(L)
    key = [0, 11, 12, 23, 24, 27, 28]
    vis = L[key, 2]
    ys, xs = np.where(person > 0)
    if len(ys) == 0:
        return {"ok": False, "view": view, "score": 0.0, "issues": ["no_silhouette"],
                "tips": ["We couldn't separate you from the background - try a plain wall."]}
    top, bottom = ys.min(), ys.max()
    if top < 0.01 * h or bottom > 0.995 * h or min(L[27, 2], L[28, 2]) < 0.4 and view != "side":
        issues.append("body_cropped")
        tips.append("Your whole body (head to feet) must be visible with a little space above and below.")
        score -= 0.45
    if (bottom - top) < 0.45 * h:
        issues.append("too_far")
        tips.append("Move closer - you should fill at least half of the photo's height.")
        score -= 0.2
    sh_y, hip_y = (L[11, 1] + L[12, 1]) / 2, (L[23, 1] + L[24, 1]) / 2
    ankle_y, knee_y = (L[27, 1] + L[28, 1]) / 2, (L[25, 1] + L[26, 1]) / 2
    torso_len = max(hip_y - sh_y, 1)
    if not (ankle_y > knee_y > hip_y > sh_y) or (ankle_y - hip_y) < 1.25 * torso_len:
        issues.append("not_standing")
        tips.append("Stand upright with legs straight - sitting, bending or lunging poses can't be measured.")
        score -= 0.6
    if view in ("front", "back"):
        hip_span = max(abs(L[23, 0] - L[24, 0]), 1)
        if abs(L[27, 0] - L[28, 0]) > 2.2 * hip_span:
            issues.append("legs_apart")
            tips.append("Keep your feet about hip-width apart.")
            score -= 0.2
        if min(L[15, 1], L[16, 1]) < sh_y + 0.15 * torso_len:
            issues.append("arms_raised")
            tips.append("Lower your arms to a relaxed A-pose, about 20-30 degrees from your body.")
            score -= 0.25
    if view in ("front", "back"):
        wrist_gap = min(abs(L[15, 0] - L[23, 0]), abs(L[16, 0] - L[24, 0])) / max(abs(L[11, 0] - L[12, 0]), 1)
        if wrist_gap < 0.15:
            issues.append("arms_touching_body")
            tips.append("Hold your arms slightly away from your body (A-pose) so your waist is visible.")
            score -= 0.15
    if float(np.mean(vis)) < 0.5:
        issues.append("pose_unclear")
        tips.append("Stand straight, facing the camera, in fitted clothing.")
        score -= 0.2
    if expected_view and view and expected_view != view and not (expected_view == "back" and view == "front"):
        issues.append("unexpected_view")
        tips.append(f"This looks like a {view.replace('angle45', '45-degree')} photo, but we expected a {expected_view} view.")
        score -= 0.1
    score = float(np.clip(score, 0, 1))
    blocking = {"no_person", "multiple_people", "body_cropped", "no_silhouette", "not_standing"}
    return {"ok": score >= 0.45 and not (blocking & set(issues)), "view": view, "score": round(score, 2),
            "issues": issues, "tips": tips, "view_ratio": round(float(ratio), 3), "brightness": round(bright, 1),
            "sharpness": round(blur, 1)}


def _arm_cuts(L, y, px_h):
    """Where each arm crosses image row y: [(x_center, half_width_px)] from pose landmarks.

    In an A-pose the arms hang a few cm from the torso; at segmentation resolution they often
    merge with it, which inflates chest / waist widths. Cutting the run at the arm's inner edge
    removes the arm from the torso width."""
    cuts = []
    for sh, el, wr in ((11, 13, 15), (12, 14, 16)):
        for a, b, frac in ((sh, el, 0.030), (el, wr, 0.022)):
            (xa, ya), (xb, yb) = L[a, :2], L[b, :2]
            lo, hi = min(ya, yb), max(ya, yb)
            if lo <= y <= hi and hi - lo > 1 and min(L[a, 2], L[b, 2]) > 0.3:
                t = (y - ya) / (yb - ya)
                cuts.append((xa + t * (xb - xa), frac * px_h))
                break
    return cuts


def _run_width(person, y, cx, band=3, cuts=None):
    """Median width of the contiguous silhouette run containing cx around row y (arms cut out)."""
    h, w = person.shape
    widths = []
    for yy in range(max(0, int(y) - band), min(h, int(y) + band + 1)):
        row = person[yy]
        x = int(np.clip(cx, 0, w - 1))
        if row[x] == 0:
            nz = np.where(row > 0)[0]
            if len(nz) == 0:
                continue
            x = int(nz[np.argmin(np.abs(nz - x))])
        left = x
        while left > 0 and row[left - 1] > 0:
            left -= 1
        right = x
        while right < w - 1 and row[right + 1] > 0:
            right += 1
        for ax, hw in (cuts or []):
            if left <= ax <= right:
                if ax < cx:
                    left = max(left, int(ax + hw))
                else:
                    right = min(right, int(ax - hw))
        if right > left:
            widths.append((right - left + 1, left, right))
    if not widths:
        return None, None, None
    widths.sort()
    mid = widths[len(widths) // 2]
    return float(mid[0]), mid[1], mid[2]


def measure_view(img, pres, person, height_cm: float, gender: str, view: str) -> dict:
    h, w = img.shape[:2]
    L = _lm(pres, h, w)
    ys = np.where(person.any(axis=1))[0]
    head_top = ys.min()
    heel_y = max(L[29, 1], L[30, 1], L[31, 1], L[32, 1]) if min(L[29, 2], L[30, 2]) > 0.3 else ys.max()
    floor = max(heel_y, ys.max() * 0.5 + heel_y * 0.5)
    px_h = floor - head_top
    cmpp = height_cm / px_h
    fr = FRACTIONS["male" if gender == "male" else "female"]
    sh_y = (L[11, 1] + L[12, 1]) / 2
    hip_y = (L[23, 1] + L[24, 1]) / 2

    def y_at(frac):
        # linear map stature-fraction -> image row, anchored on shoulders & hips
        return sh_y + (fr["acromial"] - frac) / (fr["acromial"] - fr["troch"]) * (hip_y - sh_y)

    cx = float(np.mean([L[11, 0], L[12, 0], L[23, 0], L[24, 0]]))
    levels = {"chest": y_at(fr["chest"]), "waist": y_at(fr["waist"]), "hip": y_at(fr["hip"]),
              "shoulder": sh_y + 0.035 * px_h}
    out = {"cm_per_px": cmpp, "levels": {}, "view": view}
    for name, yy in levels.items():
        cuts = _arm_cuts(L, yy, px_h) if view in ("front", "back", "angle45") and name != "shoulder" else None
        wpx, l, r = _run_width(person, yy, cx, cuts=cuts)
        if wpx is None:
            continue
        out["levels"][name] = {"y": float(yy), "left": l, "right": r, "width_cm": wpx * cmpp}
    if view in ("front", "back"):
        sh = out["levels"].get("shoulder", {}).get("width_cm")
        if sh and "chest" in out["levels"]:
            out["levels"]["chest"]["width_cm"] = min(out["levels"]["chest"]["width_cm"], sh * 0.98)

        def seg(a, b):
            return np.linalg.norm(L[a, :2] - L[b, :2])
        arms = []
        for s, e, wr in ((11, 13, 15), (12, 14, 16)):
            if min(L[s, 2], L[e, 2], L[wr, 2]) > 0.5:
                arms.append((seg(s, e) + seg(e, wr)) * cmpp * 1.06)  # landmark joints sit inside the limb
        out["arm_len"] = float(np.mean(arms)) if arms else None
        out["troch_h"] = float((floor - hip_y) * cmpp * 1.02)
        out["acromial_h"] = float((floor - sh_y) * cmpp)
    out["landmarks"] = L[:, :2].tolist()
    return out


def overlay_png(person, meas: dict | None, max_side=420) -> str:
    """Silhouette-only visual (no photo pixels) with measurement lines, as a data URI."""
    h, w = person.shape
    canvas = np.full((h, w, 3), (250, 247, 243), np.uint8)
    canvas[person > 0] = (232, 214, 200)
    cnts, _ = cv2.findContours(person, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    cv2.drawContours(canvas, cnts, -1, (120, 60, 30), max(2, h // 300))
    colors = {"shoulder": (155, 89, 182), "chest": (40, 40, 200), "waist": (30, 140, 230), "hip": (60, 160, 60)}
    if meas:
        for name, lv in meas.get("levels", {}).items():
            y = int(lv["y"])
            cv2.line(canvas, (lv["left"], y), (lv["right"], y), colors.get(name, (0, 0, 0)), max(2, h // 250))
        for (x, y) in meas.get("landmarks", [])[11:29]:
            cv2.circle(canvas, (int(x), int(y)), max(3, h // 200), (90, 90, 90), -1)
    s = max_side / max(h, w)
    canvas = cv2.resize(canvas, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".png", canvas)
    return "data:image/png;base64," + base64.b64encode(buf.tobytes()).decode()


def analyze_image(data: bytes, height_cm: float, gender: str, expected_view: str | None = None) -> dict:
    img = decode_image(data)
    if img is None:
        return {"quality": {"ok": False, "issues": ["unreadable"], "tips": ["We couldn't read this file - upload a JPG or PNG photo."], "score": 0}}
    pres, person = _run_models(img)
    q = quality_gate(img, pres, person, expected_view)
    res = {"quality": q}
    if q.get("view") and pres.pose_landmarks:
        try:
            meas = measure_view(img, pres, person, height_cm, gender, q["view"])
            res["measurement"] = {k: v for k, v in meas.items() if k != "landmarks"}
            res["overlay"] = overlay_png(person, meas)
        except Exception as e:  # never crash the upload flow
            res["quality"]["ok"] = False
            res["quality"]["issues"].append("measurement_failed")
            res["quality"]["tips"].append("We couldn't measure this photo - try a plain background and fitted clothes.")
            res["error"] = str(e)[:200]
    return res


def combine_views(results: list[dict]) -> tuple[dict, float, dict]:
    """Merge per-view measurements into body-model observations + overall quality."""
    good = [r for r in results if r.get("quality", {}).get("ok") and r.get("measurement")]
    obs = {}
    fronts = [r["measurement"] for r in good if r["measurement"]["view"] in ("front", "back")]
    sides = [r["measurement"] for r in good if r["measurement"]["view"] == "side"]
    angles = [r["measurement"] for r in good if r["measurement"]["view"] == "angle45"]

    def avg(ms, level):
        v = [m["levels"][level]["width_cm"] for m in ms if level in m["levels"]]
        return float(np.mean(v)) if v else None
    if fronts:
        obs["f_chest_w"], obs["f_waist_w"], obs["f_hip_w"] = avg(fronts, "chest"), avg(fronts, "waist"), avg(fronts, "hip")
        obs["f_shoulder_w"] = avg(fronts, "shoulder")
        for k in ("arm_len", "troch_h", "acromial_h"):
            v = [m.get(k) for m in fronts if m.get(k)]
            obs[k] = float(np.mean(v)) if v else None
    if sides:
        obs["s_chest_d"], obs["s_waist_d"], obs["s_hip_d"] = avg(sides, "chest"), avg(sides, "waist"), avg(sides, "hip")
    q = float(np.mean([r["quality"]["score"] for r in good])) if good else 0.0
    consistency = {}
    if fronts and sides and angles:
        errs = []
        for lv, (b, d) in {"chest": ("f_chest_w", "s_chest_d"), "waist": ("f_waist_w", "s_waist_d"),
                           "hip": ("f_hip_w", "s_hip_d")}.items():
            a45 = avg(angles, lv)
            if a45 and obs.get(b) and obs.get(d):
                expected = np.sqrt((obs[b] ** 2 + obs[d] ** 2) / 2)
                errs.append(abs(a45 - expected) / expected)
                consistency[lv] = round(float(abs(a45 - expected) / expected * 100), 1)
        if errs:
            e = float(np.mean(errs))
            consistency["mean_pct_error"] = round(e * 100, 1)
            q *= float(np.clip(1.15 - 2.5 * e, 0.6, 1.1))
    views = sorted({r["measurement"]["view"] for r in good})
    return obs, float(np.clip(q, 0.0, 1.0)), {"views_used": views, "consistency": consistency,
                                              "n_good": len(good), "n_total": len(results)}
