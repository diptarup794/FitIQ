"""Step 8 - generate demo users with photoreal AI images, at ZERO cost.

Providers (no paid option on purpose):
  * pollinations (default) - free public FLUX/SANA image service. No account, no key, no payment
    method -> nothing can ever be billed. Free tier adds a small watermark.
  * gemini - Google AI Studio key from a project WITHOUT billing enabled (GEMINI_API_KEY in the
    environment or in FitIQ/.env). A project with no billing account cannot be charged; if Google
    offers no free image quota the call fails (429 / limit 0) instead of costing money.

Each person is FICTITIOUS (made-up name, dummy mobile number). Only generic appearance prompts are
sent - no personal data. Every image is checked with FitIQ's own photo quality gate (person found,
standing, head-to-toe, correct view) and regenerated with a new seed if it fails.

Usage:
  .venv/bin/python scripts/08_generate_ai_users.py                 # all users, pollinations
  .venv/bin/python scripts/08_generate_ai_users.py --only arjun    # one user
  .venv/bin/python scripts/08_generate_ai_users.py --provider gemini
  .venv/bin/python scripts/08_generate_ai_users.py --dry-run       # print prompts only
"""
import argparse
import base64
import json
import os
import re
import sys
import time
import urllib.parse
from pathlib import Path

import cv2
import httpx
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
OUT = ROOT / "demo" / "users"

PERSONAS = [  # fictitious people
    dict(name="Arjun Mehta", gender="male", age=29, height=178, weight=78, city="Bengaluru", preference="slim",
         looks="medium brown skin, short black hair, clean shaven, athletic build", top="navy blue", bottom="black"),
    dict(name="Vikram Rao", gender="male", age=41, height=168, weight=88, city="Hyderabad", preference="relaxed",
         looks="dark brown skin, short black hair, trimmed beard, heavier build with a rounder belly", top="maroon", bottom="charcoal grey"),
    dict(name="Siddharth Bose", gender="male", age=24, height=172, weight=61, city="Kolkata", preference="regular",
         looks="light brown skin, wavy black hair, slim lean build", top="olive green", bottom="black"),
    dict(name="Kabir Malhotra", gender="male", age=34, height=184, weight=82, city="Delhi", preference="regular",
         looks="fair wheatish skin, short brown hair, light stubble, tall average build", top="white", bottom="navy blue"),
    dict(name="Ananya Gupta", gender="female", age=27, height=163, weight=58, city="Mumbai", preference="regular",
         looks="fair wheatish skin, long black hair tied in a low ponytail, average build", top="pink", bottom="black"),
    dict(name="Ishita Chatterjee", gender="female", age=35, height=158, weight=64, city="Kolkata", preference="relaxed",
         looks="medium brown skin, black hair in a bun, curvy build", top="teal", bottom="black"),
    dict(name="Neha Kulkarni", gender="female", age=23, height=169, weight=55, city="Pune", preference="slim",
         looks="dark brown skin, long straight black hair tied back, slim tall build", top="mustard yellow", bottom="dark navy"),
    dict(name="Fatima Shaikh", gender="female", age=38, height=160, weight=74, city="Mumbai", preference="regular",
         looks="light brown skin, black hair in a bun, plus-size full-figured build", top="lavender purple", bottom="black"),
    # --- second batch: 5 men, 5 women (all adults, fictitious)
    dict(name="Harpreet Singh", gender="male", age=31, height=181, weight=84, city="Delhi", preference="regular",
         looks="wheatish skin, neat dark-blue turban, full well-groomed black beard, broad sturdy build", top="grey", bottom="black"),
    dict(name="Rahul Nair", gender="male", age=26, height=170, weight=66, city="Bengaluru", preference="slim",
         looks="medium brown skin, short curly black hair, thin moustache, lean average build", top="sky blue", bottom="charcoal grey"),
    dict(name="Imran Qureshi", gender="male", age=45, height=175, weight=92, city="Hyderabad", preference="relaxed",
         looks="light brown skin, short black hair greying at the temples, short trimmed beard, stocky build with a broad belly", top="dark green", bottom="black"),
    dict(name="Aditya Joshi", gender="male", age=19, height=187, weight=70, city="Pune", preference="slim",
         looks="fair wheatish skin, short black hair, clean shaven, very tall and lanky build with long legs", top="red", bottom="black"),
    dict(name="Sameer Kapoor", gender="male", age=56, height=166, weight=76, city="Mumbai", preference="regular",
         looks="fair skin, short salt-and-pepper hair, clean shaven, average build with slight belly", top="light grey", bottom="navy blue"),
    dict(name="Priyanka Das", gender="female", age=30, height=152, weight=48, city="Kolkata", preference="slim",
         looks="medium brown skin, black hair in a high ponytail, petite slim build", top="coral", bottom="black"),
    dict(name="Meghna Reddy", gender="female", age=33, height=171, weight=66, city="Hyderabad", preference="regular",
         looks="dark brown skin, shoulder-length black hair tied back, tall athletic build", top="white", bottom="charcoal grey"),
    dict(name="Sana Khan", gender="female", age=26, height=161, weight=60, city="Delhi", preference="relaxed",
         looks="fair skin, black hair in a neat braid over the back, pear-shaped build with fuller hips", top="maroon", bottom="black"),
    dict(name="Kavya Iyer", gender="female", age=21, height=165, weight=53, city="Bengaluru", preference="regular",
         looks="medium brown skin, long black hair in a braid, slim average build", top="mint green", bottom="dark navy"),
    dict(name="Lakshmi Menon", gender="female", age=52, height=156, weight=70, city="Pune", preference="relaxed",
         looks="light brown skin, black hair with some grey in a low bun, rounder mature build", top="mustard", bottom="black"),
]

VIEW_TEXT = {
    "front": "facing the camera directly, front view",
    "side": "standing in strict side profile, body turned 90 degrees, facing the left edge of the frame, side view",
    "back": "facing away from the camera, back view, back of the head and body visible",
    "angle45": "body turned 45 degrees to the left, three-quarter view",
}


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def prompt_for(p, view, strict=False):
    who = "man" if p["gender"] == "male" else "woman"
    bottom = "fitted joggers" if p["gender"] == "male" else "fitted leggings"
    extra = (" The camera is far away; the person occupies about 75 percent of the image height; generous empty floor "
             "below the feet and empty wall above the head; both feet and white sneakers fully visible." if strict else "")
    return (f"Photorealistic full length wide shot photograph of a fictional {p['age']} year old Indian {who}, {p['looks']}, "
            f"about {p['height']} cm tall. Wearing a fitted plain {p['top']} crew neck t-shirt, {p['bottom']} {bottom} and white sneakers. "
            f"Standing straight on a light wooden floor in front of a plain light grey wall, feet hip width apart, arms relaxed and held "
            f"slightly away from the body in an A-pose, {VIEW_TEXT[view]}. Entire body visible from head to toe, nothing cropped, "
            f"camera at chest height about 3 metres away, soft even daylight, sharp focus, single person, no text.{extra}")


# ---------------------------------------------------------------- providers (free only)
def gen_pollinations(prompt, seed, ref=None):
    url = ("https://image.pollinations.ai/prompt/" + urllib.parse.quote(prompt)
           + f"?width=768&height=1344&seed={seed}&nologo=true&model=flux")
    for attempt in range(4):
        r = httpx.get(url, timeout=180, follow_redirects=True)
        if r.status_code == 200 and r.headers.get("content-type", "").startswith("image/"):
            return r.content
        if r.status_code == 429:
            time.sleep(20 * (attempt + 1))
            continue
        raise RuntimeError(f"pollinations HTTP {r.status_code}")
    raise RuntimeError("pollinations rate limited")


def _env_key(name):
    if os.getenv(name):
        return os.getenv(name)
    env = ROOT / ".env"
    if env.exists():
        for line in env.read_text().splitlines():
            if line.strip().startswith(name + "="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    return None


GEMINI_MODELS = [m for m in [os.getenv("GEMINI_IMAGE_MODEL"), "gemini-2.5-flash-image",
                              "gemini-2.0-flash-preview-image-generation"] if m]
_gemini_model = {"name": None}
IMAGE_BUDGET = {"left": int(os.getenv("FITIQ_MAX_IMAGES", "40"))}   # hard cap per run


def gen_gemini(prompt, seed, ref=None):
    """Free Google AI Studio key only. A project without billing cannot be charged: if there's no free
    image quota Google answers 429/403 and we stop - nothing is ever billed."""
    key = _env_key("GEMINI_API_KEY")
    if not key:
        raise SystemExit("No GEMINI_API_KEY found. Create a FREE key at https://aistudio.google.com/apikey in a project "
                         "WITHOUT billing, then add a line  GEMINI_API_KEY=...  to FitIQ/.env")
    if IMAGE_BUDGET["left"] <= 0:
        raise SystemExit("Image cap reached for this run (FITIQ_MAX_IMAGES).")
    text = prompt + (" Keep exactly the same person - same face, hair, body shape, height and clothes - as in the reference "
                     "photo; only the body orientation changes." if ref else "")
    parts = [{"text": text}]
    if ref:
        parts.append({"inline_data": {"mime_type": "image/jpeg", "data": base64.b64encode(ref).decode()}})
    models = [_gemini_model["name"]] if _gemini_model["name"] else GEMINI_MODELS
    last = None
    for model in models:
        cfg = {"responseModalities": ["TEXT", "IMAGE"]}
        if "2.5" in model:
            cfg["imageConfig"] = {"aspectRatio": "9:16"}
        r = httpx.post(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                       headers={"x-goog-api-key": key}, json={"contents": [{"parts": parts}], "generationConfig": cfg}, timeout=180)
        if r.status_code in (429, 403, 404, 400):
            last = f"{model}: HTTP {r.status_code} {r.text[:160]}"
            print(f"    {last}")
            continue
        r.raise_for_status()
        IMAGE_BUDGET["left"] -= 1
        _gemini_model["name"] = model
        for c in r.json().get("candidates", []):
            for part in c.get("content", {}).get("parts", []):
                data = part.get("inlineData") or part.get("inline_data")
                if data:
                    return base64.b64decode(data["data"])
        raise RuntimeError(f"{model} returned no image (it may have declined the prompt)")
    raise SystemExit("No Gemini image model is available on the free tier for this key - nothing was charged.\n"
                     f"Last response: {last}")


PROVIDERS = {"pollinations": gen_pollinations, "gemini": gen_gemini}


# ---------------------------------------------------------------- helpers
def sanitize_jpeg(raw: bytes) -> bytes:
    """Decode + re-encode: verifies it is a real image and strips metadata from the downloaded file."""
    img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise RuntimeError("downloaded data is not an image")
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 92])
    return buf.tobytes()


def gate(jpg: bytes, p, view):
    from fitiq.cv.pipeline import analyze_image
    r = analyze_image(jpg, p["height"], p["gender"], view)
    q = r["quality"]
    view_ok = q.get("view") == view or (view == "back" and q.get("view") == "front") or (view == "angle45" and q.get("view") in ("front", "angle45"))
    return bool(q.get("ok")) and view_ok, q, r


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--provider", default="gemini", choices=list(PROVIDERS))
    ap.add_argument("--only", default=None, help="substring of a user's name")
    ap.add_argument("--attempts", type=int, default=4)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    gen = PROVIDERS[args.provider]
    OUT.mkdir(parents=True, exist_ok=True)
    summary = []
    for i, p in enumerate(PERSONAS):
        if args.only and args.only.lower() not in p["name"].lower():
            continue
        folder = OUT / slug(p["name"])
        folder.mkdir(parents=True, exist_ok=True)
        base_seed = 1000 + 97 * i
        prof = {"name": p["name"], "mobile": f"90000002{i + 1:02d}", "gender": p["gender"], "age": p["age"],
                "height_cm": p["height"], "weight_kg": p["weight"], "city": p["city"], "preference": p["preference"],
                "ai_generated": True, "provider": args.provider, "photos": {}, "prompts": {}, "quality": {},
                "note": "Fictitious person; photos are AI-generated (no real person). Upload them in FitIQ > Create Fit Profile "
                        "using this name, mobile, height and weight."}
        front = None
        for view in ("front", "side", "back", "angle45"):
            target = folder / f"{view}.jpg"
            if args.dry_run:
                print(f"[{p['name']} / {view}] {prompt_for(p, view)}\n")
                continue
            best = None
            for k in range(args.attempts):
                prm = prompt_for(p, view, strict=k > 0)
                try:
                    jpg = sanitize_jpeg(gen(prm, base_seed + k * 13, ref=front if view != "front" else None))
                except SystemExit:
                    raise
                except Exception as e:
                    print(f"  {p['name']} {view} attempt {k + 1}: {e}")
                    time.sleep(8)
                    continue
                ok, q, _ = gate(jpg, p, view)
                print(f"  {p['name']:18s} {view:8s} attempt {k + 1}: gate={'PASS' if ok else 'fail'} view={q.get('view')} issues={q.get('issues')}")
                if best is None or ok or (q.get("score", 0) > best[1].get("score", 0)):
                    best = (jpg, q, prm)
                if ok:
                    break
                time.sleep(6)       # be polite to the free service
            if best:
                target.write_bytes(best[0])
                prof["photos"][view] = target.name
                prof["prompts"][view] = best[2]
                prof["quality"][view] = {"ok": best[1].get("ok"), "view_detected": best[1].get("view"), "issues": best[1].get("issues")}
                if view == "front":
                    front = best[0]
            time.sleep(6)
        if not args.dry_run:
            (folder / "profile.json").write_text(json.dumps(prof, indent=2))
            passed = sum(1 for v in prof["quality"].values() if v["ok"])
            summary.append(f"{p['name']}: {passed}/4 views pass FitIQ's photo check")
            print("  ->", summary[-1])
    if summary:
        (OUT / "README.md").write_text("# AI-generated demo users (zero cost)\n\nFictitious people; photos generated by a free image model "
                                       f"({args.provider}). Each folder: front/side/back/angle45 photos + profile.json (name, dummy mobile, "
                                       "height, weight to enter when you sign up).\n\n" + "\n".join(f"- {s}" for s in summary) + "\n")
        print("\n".join(summary))


if __name__ == "__main__":
    main()
