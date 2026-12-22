"""Step 7 - create synthetic demo users in demo/users/<name>/.

Each user is a FICTITIOUS person (made-up name, dummy mobile number) whose body is copied from
the closest real ANSUR II survey participant, so tape-measured ground truth is known. The
photos are rendered by the FitIQ photo studio (frontend #/studio) via scripts/render_demo_users.mjs:
synthetic 3D people, photographed front / side / back / 45 degrees like a phone photo.

Usage:  python scripts/07_make_demo_users.py          # writes profile.json files
        node   scripts/render_demo_users.mjs          # renders the photos (server must be running)
        python scripts/07_make_demo_users.py --validate   # runs FitIQ's photo pipeline vs ground truth
"""
import json
import re
import sys
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from fitiq.config import DATA_PROCESSED, MEASUREMENTS  # noqa: E402

OUT = ROOT / "demo" / "synthetic_renders"

# Fictitious people. Targets steer which ANSUR body is used; looks are for the renderer only.
PERSONAS = [
    dict(name="Arjun Mehta", gender="male", height=178, chest=104, waist=88, city="Bengaluru", preference="slim",
         skin="#c68642", hair="#1b1410", hairStyle="short", top="#1f3a5f", bottom="#2b2b2e", lips="#8a4d42"),
    dict(name="Vikram Rao", gender="male", height=168, chest=110, waist=104, city="Hyderabad", preference="relaxed",
         skin="#8d5524", hair="#121010", hairStyle="short", top="#7a2f3a", bottom="#26303a", lips="#6e3a32"),
    dict(name="Siddharth Bose", gender="male", height=172, chest=92, waist=78, city="Kolkata", preference="regular",
         skin="#e0ac69", hair="#2a1c12", hairStyle="short", top="#3f6b4f", bottom="#2d2d30", lips="#a05f52"),
    dict(name="Kabir Malhotra", gender="male", height=184, chest=100, waist=86, city="Delhi", preference="regular",
         skin="#f1c27d", hair="#3b2a1f", hairStyle="short", top="#e8e4da", bottom="#303846", lips="#b06a5c"),
    dict(name="Ananya Gupta", gender="female", height=163, chest=90, waist=76, city="Mumbai", preference="regular",
         skin="#f1c27d", hair="#2b1b12", hairStyle="long", top="#c94f6d", bottom="#2a2a33", lips="#b0565c"),
    dict(name="Ishita Chatterjee", gender="female", height=157, chest=96, waist=82, city="Kolkata", preference="relaxed",
         skin="#c68642", hair="#160f0c", hairStyle="bun", top="#2f7f86", bottom="#2c2c2c", lips="#8f4a46"),
    dict(name="Neha Kulkarni", gender="female", height=169, chest=84, waist=68, city="Pune", preference="slim",
         skin="#8d5524", hair="#0f0b09", hairStyle="long", top="#d9a521", bottom="#232a35", lips="#6b3530"),
    dict(name="Fatima Shaikh", gender="female", height=160, chest=104, waist=92, city="Mumbai", preference="regular",
         skin="#e0ac69", hair="#24170f", hairStyle="bun", top="#5b4b8a", bottom="#2b2b30", lips="#a2585a"),
]


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def build():
    ansur = pd.read_pickle(DATA_PROCESSED / "ansur.pkl")
    used = set()
    for i, p in enumerate(PERSONAS):
        a = ansur[(ansur.gender == p["gender"]) & (~ansur.subject.isin(used))]
        d = ((a.height - p["height"]) / 4) ** 2 + ((a.chest - p["chest"]) / 3) ** 2 + ((a.waist - p["waist"]) / 3) ** 2
        row = a.loc[d.idxmin()]
        used.add(row.subject)
        truth = {m: round(float(row[m]), 1) for m in MEASUREMENTS}
        prof = {
            "name": p["name"], "mobile": f"90000001{i + 1:02d}", "gender": p["gender"],
            "height_cm": round(float(row.height), 1), "weight_kg": round(float(row.weight), 1),
            "city": p["city"], "preference": p["preference"],
            "true_measurements_cm": truth,
            "look": {k: p[k] for k in ("skin", "hair", "hairStyle", "top", "bottom", "lips")},
            "photos": {"front": "front.jpg", "side": "side.jpg", "back": "back.jpg", "angle45": "angle45.jpg"},
            "note": "Fictitious demo person. Body measurements copied from an anonymous ANSUR II survey participant "
                    "(public domain); photos are synthetic 3D renders, not a real person.",
        }
        folder = OUT / slug(p["name"])
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "profile.json").write_text(json.dumps(prof, indent=2))
        print(f"{p['name']:18s} {prof['gender']:6s} {prof['height_cm']} cm  chest {truth['chest']}  waist {truth['waist']}  hip {truth['hip']}")
    (OUT / "users.json").write_text(json.dumps([{"folder": slug(p["name"]), "name": p["name"]} for p in PERSONAS], indent=2))


def validate():
    """Run FitIQ's real photo pipeline on the rendered photos and compare with ground truth."""
    from fitiq.cv.pipeline import analyze_image, combine_views
    from fitiq.models.body import BodyMeasurementModel
    bm = BodyMeasurementModel.load()
    rows, lines = [], []
    for f in sorted(OUT.glob("*/profile.json")):
        prof = json.loads(f.read_text())
        results, views = [], []
        for view, fname in prof["photos"].items():
            img = f.parent / fname
            if not img.exists():
                continue
            r = analyze_image(img.read_bytes(), prof["height_cm"], prof["gender"], view)
            q = r["quality"]
            views.append(f"{view}:{'ok' if q.get('ok') else 'FAIL'}({q.get('view')})")
            results.append({"quality": q, "measurement": r.get("measurement")})
        obs, quality, info = combine_views(results)
        obs.update({"height": prof["height_cm"], "weight": prof["weight_kg"], "is_male": int(prof["gender"] == "male")})
        est = bm.estimate(obs, quality=max(quality, 0.35)) if info["n_good"] else None
        row = {"name": prof["name"], "views": " ".join(views), "variant": est.variant if est else "none"}
        for m in ("chest", "waist", "hip", "shoulder", "inseam"):
            t = prof["true_measurements_cm"][m]
            e = est.values[m] if est else None
            row[m] = f"{e:.1f} / {t:.1f}" if e is not None else f"- / {t:.1f}"
            row[f"err_{m}"] = round(e - t, 1) if e is not None else None
        rows.append(row)
        (f.parent / "fitiq_estimate.json").write_text(json.dumps({"views": views, "variant": row["variant"],
                                                                   "estimate_cm": {k: round(v, 1) for k, v in (est.values.items() if est else [])}}, indent=2))
    df = pd.DataFrame(rows)
    lines.append("# Demo users - FitIQ photo pipeline vs ground truth\n")
    lines.append("Estimated / true (cm). Photos are synthetic renders; ground truth is the source ANSUR II body.\n")
    lines.append("| User | Views (quality gate) | Model | Chest | Waist | Hip | Shoulder | Inseam |\n|---|---|---|---|---|---|---|---|")
    for r in rows:
        lines.append(f"| {r['name']} | {r['views']} | {r['variant']} | {r['chest']} | {r['waist']} | {r['hip']} | {r['shoulder']} | {r['inseam']} |")
    mae = {m: round(df[f"err_{m}"].abs().mean(), 2) for m in ("chest", "waist", "hip", "shoulder", "inseam") if df[f"err_{m}"].notna().any()}
    lines.append(f"\nMean absolute error (cm): {mae}\n")
    (OUT / "VALIDATION.md").write_text("\n".join(lines))
    print("\n".join(lines))


if __name__ == "__main__":
    validate() if "--validate" in sys.argv else build()
