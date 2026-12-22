"""Step 10 - file hand-generated demo-user photos into demo/users/<person>/.

Drop downloaded images named <folder>_<view>.<ext> (e.g. vikram-rao_side.png; views: front, side, back,
angle45) into demo/users/_inbox/ (or pass another folder). Each image is re-encoded to <view>.jpg in the
person's folder, checked with FitIQ's photo quality gate, and recorded in profile.json. Files that
can't be matched are left in place and listed.

Usage:  .venv/bin/python scripts/10_import_inbox.py [inbox_dir] [--dry-run]
"""
import importlib.util
import json
import re
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
spec = importlib.util.spec_from_file_location("gen08", ROOT / "scripts" / "08_generate_ai_users.py")
gen08 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gen08)
PERSONAS, OUT, slug, gate = gen08.PERSONAS, gen08.OUT, gen08.slug, gen08.gate
VIEWS = ("front", "side", "back", "angle45")
ALIASES = {"45": "angle45", "angle": "angle45", "three-quarter": "angle45", "profile": "side", "rear": "back"}


def match(path: Path):
    stem = path.stem.lower().replace(" ", "-")
    by_slug = {slug(p["name"]): (i, p) for i, p in enumerate(PERSONAS)}
    for s in sorted(by_slug, key=len, reverse=True):
        first = s.split("-")[0]
        if stem.startswith(s) or stem.startswith(first + "_") or stem.startswith(first + "-"):
            rest = stem[len(s) if stem.startswith(s) else len(first):].strip("_- ")
            view = next((v for v in VIEWS if rest.startswith(v)), None) or next(
                (v for k, v in ALIASES.items() if rest.startswith(k)), None)
            if view:
                return by_slug[s], view
    return None, None


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    dry = "--dry-run" in sys.argv
    inbox = Path(args[0]).expanduser() if args else OUT / "_inbox"
    files = [f for f in sorted(inbox.iterdir()) if f.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp")]
    if not files:
        print(f"No images in {inbox}")
        return
    unmatched, touched = [], set()
    for f in files:
        (i, p), view = match(f) if match(f)[0] else ((None, None), None)
        if p is None:
            unmatched.append(f.name)
            continue
        img = cv2.imdecode(np.frombuffer(f.read_bytes(), np.uint8), cv2.IMREAD_COLOR)
        if img is None:
            unmatched.append(f.name + " (not readable)")
            continue
        ok_enc, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 93])
        jpg = buf.tobytes()
        ok, q, _ = gate(jpg, p, view)
        folder = OUT / slug(p["name"])
        print(f"{p['name']:20s} {view:8s} {'PASS' if ok else 'fail'}  (view seen: {q.get('view')}, issues: {q.get('issues')})")
        if dry:
            continue
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"{view}.jpg").write_bytes(jpg)
        pj = folder / "profile.json"
        prof = json.loads(pj.read_text()) if pj.exists() else {}
        prof.update({"name": p["name"], "mobile": prof.get("mobile", f"90000002{i + 1:02d}"), "gender": p["gender"],
                     "age": p["age"], "height_cm": p["height"], "weight_kg": p["weight"], "city": p["city"],
                     "preference": p["preference"], "ai_generated": True,
                     "note": "Fictitious person; photos are AI-generated (no real person). Sign up in FitIQ with this name, "
                             "mobile, height and weight, then upload the four photos."})
        prof.setdefault("photos", {})[view] = f"{view}.jpg"
        prof.setdefault("quality", {})[view] = {"ok": ok, "view_detected": q.get("view"), "issues": q.get("issues")}
        pj.write_text(json.dumps(prof, indent=2))
        done = inbox / "_imported"
        done.mkdir(exist_ok=True)
        f.rename(done / f.name)
        touched.add(p["name"])
    if unmatched:
        print("\nCould not match (rename to <folder>_<view>.png):", *unmatched, sep="\n  ")
    # summary over everyone
    rows = []
    for p in PERSONAS:
        pj = OUT / slug(p["name"]) / "profile.json"
        q = json.loads(pj.read_text()).get("quality", {}) if pj.exists() else {}
        rows.append(f"{p['name']}: {sum(1 for v in q.values() if v.get('ok'))}/4 photos pass FitIQ's check")
    print("\n" + "\n".join(rows))
    if not dry:
        (OUT / "README.md").write_text("# AI-generated demo users\n\nFictitious people with AI-generated photos. Each folder has "
                                       "front / side / back / angle45 photos and profile.json (name, dummy mobile, height, weight, "
                                       "city) to use when you sign up in FitIQ. Prompts: PROMPTS.md.\n\n"
                                       + "\n".join(f"- {r}" for r in rows) + "\n")


if __name__ == "__main__":
    main()
