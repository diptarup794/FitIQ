"""Step 9 - generate the AI demo users' photos with the local Google Antigravity agent (`agy` CLI).

Uses the user's own Antigravity plan quota (no per-image billing). For each fictitious person the
agent first generates a front photo, then - continuing the same conversation, with ./front.jpg as
the reference - the side, back and 45-degree views, so it stays the SAME person. Each image is copied
out of Antigravity's conversation folder, re-encoded, and checked with FitIQ's photo quality gate;
failures (or "no capacity" errors from the image model) are retried.

Usage:  .venv/bin/python scripts/09_antigravity_users.py [--only arjun] [--attempts 3]
"""
import argparse
import importlib.util
import json
import subprocess
import sys
import time
from pathlib import Path

import cv2

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
AGY = Path.home() / ".gemini" / "bin" / "agy"
BRAINS = [Path.home() / ".gemini" / "antigravity" / "brain", Path.home() / ".gemini" / "antigravity-cli" / "brain"]
MODEL = "gemini-4-neon-medium"

spec = importlib.util.spec_from_file_location("gen08", ROOT / "scripts" / "08_generate_ai_users.py")
gen08 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gen08)
PERSONAS, OUT, slug, gate = gen08.PERSONAS, gen08.OUT, gen08.slug, gen08.gate

VIEW_EDIT = {
    "side": "standing in a strict side profile: whole body turned 90 degrees so he/she faces the LEFT edge of the frame. "
            "Arms hang relaxed and straight by the sides, hands open, not in pockets.",
    "back": "standing with the back to the camera, facing the wall, so we see the back of the head, back and legs. "
            "Same A-pose: arms straight and slightly away from the body with a visible gap at the waist, feet hip-width apart.",
    "angle45": "with the whole body turned 45 degrees (three-quarter view), so we see the front and one side. "
               "Arms relaxed and slightly away from the body, feet hip-width apart.",
}
FRAMING = ("Vertical 9:16 portrait. Full body from the top of the hair to the soles of the sneakers inside the frame, "
           "with empty wall above the head and empty floor below the feet, nothing cropped. Single person, no text.")


class QuotaExhausted(RuntimeError):
    pass


def images():
    return {p: p.stat().st_mtime for b in BRAINS for p in b.glob("*/*") if p.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp")}


def run_agent(prompt: str, cwd: Path, cont: bool) -> Path | None:
    before = images()
    cmd = [str(AGY), "--model", MODEL, "--mode", "accept-edits", "--print-timeout", "300s"]
    if cont:
        cmd.insert(1, "-c")
    cmd.append(f"-p={prompt} Do nothing else (no code, no other files, no browsing). Reply only with the generated file name.")
    out = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=420)
    text = out.stdout + out.stderr
    msg = text.strip().splitlines()[-1:] or [""]
    # the agent replies with a file:// link to the image it generated - prefer that
    import re
    links = [Path(m) for m in re.findall(r"file://(/[^)\s]+?\.(?:jpg|jpeg|png|webp))", text, re.I)]
    links = [l for l in links if l.exists()]
    if links:
        return links[-1]
    new = [p for p, t in images().items() if p not in before or t > before.get(p, 0)]
    if not new:
        print(f"      agent: {msg[0][:160]}")
        if re.search(r"RESOURCE_EXHAUSTED|429|quota", text, re.I):
            raise QuotaExhausted(msg[0][:200])
        return None
    return max(new, key=lambda p: p.stat().st_mtime)


def save(src: Path, dst: Path) -> bytes:
    img = cv2.imread(str(src))
    if img is None:
        raise RuntimeError("not an image")
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 93])
    dst.write_bytes(buf.tobytes())
    return buf.tobytes()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only")
    ap.add_argument("--attempts", type=int, default=3)
    args = ap.parse_args()
    summary = []
    try:
        _loop(args, summary)
    except QuotaExhausted as e:
        print(f"\nSTOPPED: Antigravity image quota exhausted ({e}). Re-run later; finished photos are kept and skipped.")
    _write_summary(summary)


def _loop(args, summary):
    for i, p in enumerate(PERSONAS):
        if args.only and args.only.lower() not in p["name"].lower():
            continue
        folder = OUT / slug(p["name"])
        folder.mkdir(parents=True, exist_ok=True)
        pj = folder / "profile.json"
        prof = json.loads(pj.read_text()) if pj.exists() else {}
        prof.update({"name": p["name"], "mobile": f"90000002{i + 1:02d}", "gender": p["gender"], "age": p["age"],
                     "height_cm": p["height"], "weight_kg": p["weight"], "city": p["city"], "preference": p["preference"],
                     "ai_generated": True, "provider": f"Google Antigravity agent ({MODEL}, built-in image tool)",
                     "note": "Fictitious person; photos are AI-generated (no real person). Sign up in FitIQ with this name, "
                             "mobile, height and weight, then upload the four photos."})
        prof.setdefault("photos", {}); prof.setdefault("quality", {})
        print(f"\n{p['name']}")
        for view in ("front", "side", "back", "angle45"):
            dst = folder / f"{view}.jpg"
            if view != "front" and not (folder / "front.jpg").exists():
                print(f"   {view:8s} skipped - no front photo to use as reference")
                continue
            if dst.exists():
                ok, q, _ = gate(dst.read_bytes(), p, view)
                if ok:
                    print(f"   {view:8s} exists, passes check - skipped")
                    prof["photos"][view] = dst.name
                    prof["quality"][view] = {"ok": True, "view_detected": q.get("view"), "issues": q.get("issues")}
                    continue
            last_issue = ""
            for k in range(args.attempts):
                if view == "front":
                    prompt = ("Use your built-in image generation tool to create ONE image and save it. " + gen08.prompt_for(p, "front", strict=k > 0)
                              + (f" The previous attempt failed a photo check ({last_issue}); fix that." if last_issue else ""))
                    src = run_agent(prompt, folder, cont=k > 0)
                else:
                    pron = "he" if p["gender"] == "male" else "she"
                    prompt = (f"Use your image generation tool with the photo ./front.jpg in the current directory as the reference image. "
                              f"Create ONE new photorealistic image of EXACTLY the same person - same face, hair, skin tone, body shape, height, "
                              f"same clothes and sneakers, same grey-wall room, wooden floor, lighting and camera distance - but {VIEW_EDIT[view].replace('he/she', pron)} "
                              f"{FRAMING}" + (f" The previous attempt failed a photo check ({last_issue}); fix that." if last_issue else ""))
                    src = run_agent(prompt, folder, cont=True)
                if src is None:
                    print(f"   {view:8s} attempt {k + 1}: no image (model busy?) - waiting 45 s")
                    time.sleep(45)
                    continue
                jpg = save(src, dst)
                ok, q, _ = gate(jpg, p, view)
                print(f"   {view:8s} attempt {k + 1}: FitIQ check {'PASS' if ok else 'fail'} (view={q.get('view')}, issues={q.get('issues')})")
                prof["photos"][view] = dst.name
                prof["quality"][view] = {"ok": ok, "view_detected": q.get("view"), "issues": q.get("issues")}
                if ok:
                    break
                last_issue = ", ".join(q.get("issues") or []) or f"detected as {q.get('view')} view"
                time.sleep(10)
        pj.write_text(json.dumps(prof, indent=2))
        passed = sum(1 for v in prof["quality"].values() if v.get("ok"))
        summary.append(f"{p['name']} (mobile {prof['mobile']}, {p['height']} cm): {passed}/4 photos pass FitIQ's check")
        print("  ->", summary[-1])


def _write_summary(summary):
    summary = []
    for i, p in enumerate(PERSONAS):
        pj = OUT / slug(p["name"]) / "profile.json"
        if pj.exists():
            prof = json.loads(pj.read_text())
            passed = sum(1 for v in prof.get("quality", {}).values() if v.get("ok"))
            summary.append(f"{p['name']} (mobile {prof.get('mobile')}, {p['height']} cm): {passed}/4 photos pass FitIQ's check")
    if summary:
        readme = OUT / "README.md"
        readme.write_text("# AI-generated demo users\n\nFictitious people. Photos generated with the local Google Antigravity agent "
                          "(Gemini image model). Each folder has front / side / back / angle45 photos and profile.json with the name, "
                          "dummy mobile, height, weight and city to use when you sign up in FitIQ.\n\n" + "\n".join(f"- {s}" for s in summary) + "\n")
        print("\n" + "\n".join(summary))


if __name__ == "__main__":
    main()
