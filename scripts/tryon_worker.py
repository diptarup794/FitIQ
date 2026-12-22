"""Photo-real try-on worker (FASHN VTON v1.5, Apache-2.0), run in the separate .venv-tryon.

Long-lived: loads the model once, then reads one JSON job per line on stdin
  {"id": ..., "person": "/abs/mannequin.jpg", "garment": "/abs/catalogue.jpg", "category": "tops|bottoms|one-pieces", "out": "/abs/out.jpg"}
and answers one JSON line per job on stdout: {"id": ..., "ok": true, "seconds": 61.0} or {"id": ..., "ok": false, "error": "..."}.

The person image is the FitIQ mannequin (rendered in the browser) wearing the chosen size in plain grey cloth;
masked mode erases the grey garment and paints the catalogue garment into exactly that outline (the size's shape),
keeping the mannequin. 8 steps without guidance: ~20 s per image on an Apple M5. Inputs are local files only; nothing is sent to an outside service.
Runs bf16 on the Apple GPU (MPS).
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("HF_HOME", str(ROOT / "runtime" / "tryon" / "hf"))
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
os.environ.setdefault("FITIQ_MPS_BF16", "1")
os.environ.setdefault("FITIQ_CANCEL_FILE", str(ROOT / "runtime" / "tryon_cancel"))   # touched by the server to interrupt
STEPS = int(os.environ.get("FITIQ_TRYON_STEPS", "10"))      # 10 with guidance: prints and colours stay true
GUIDANCE = float(os.environ.get("FITIQ_TRYON_GUIDANCE", "1.5"))   # 1.5: without guidance light prints wash out (a white
# kurta with a pink floral print came out a pale pink blur); ~2x the time of the single pass (1.0)


def say(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main():
    import torch
    from PIL import Image
    from fashn_vton import TryOnPipeline

    dev = "mps" if torch.backends.mps.is_available() else ("cuda" if torch.cuda.is_available() else "cpu")
    t0 = time.time()
    pipe = TryOnPipeline(weights_dir=str(ROOT / "runtime" / "tryon" / "weights"), device=dev)
    say({"ready": True, "device": dev, "load_s": round(time.time() - t0, 1)})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        job = json.loads(line)
        t = time.time()
        try:
            Path(os.environ["FITIQ_CANCEL_FILE"]).unlink(missing_ok=True)
            person = Image.open(job["person"]).convert("RGB")
            res = pipe(person_image=person, garment_image=Image.open(job["garment"]).convert("RGB"),
                       category=job["category"], num_timesteps=STEPS, guidance_scale=GUIDANCE,
                       garment_photo_type="model", seed=int(job.get("seed", 42)), segmentation_free=False,
                       garment_cache_key=f'{job["garment"]}|{job["category"]}')
            img = res.images[0].convert("RGB")
            if img.size != person.size:
                img = img.resize(person.size, Image.LANCZOS)
            out = Path(job["out"])
            import numpy as np
            lab = np.asarray(pipe.hp_model.predict(np.array(img)))
            if lab.shape[:2] != (img.size[1], img.size[0]):
                lab = np.array(Image.fromarray(lab.astype(np.uint8)).resize(img.size, Image.NEAREST))
            # the figure's cut-out (everything the parser does not call background), for standing it on the showroom stage
            from PIL import ImageFilter
            matte = Image.fromarray(((lab != 0) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2))
            mt = out.with_name(out.stem + ".matte.tmp.png")
            matte.save(mt)
            mt.replace(out.with_name(out.stem + ".matte.png"))
            # the parser's labels (which pixels are the garment): the showroom hangers cut the real garment out of it
            pt = out.with_name(out.stem + ".parse.tmp.png")
            Image.fromarray(lab.astype(np.uint8)).save(pt)
            pt.replace(out.with_name(out.stem + ".parse.png"))
            if job.get("seg", True):                           # the still "On you" picture needs no layer mask
                # what the picture shows where: R = upper garment (top/dress), G = lower garment (pants/skirt), B = skin.
                # The 3D view uses it to paint each layer only from its own pixels and to cut the hem where the photo does.
                m = np.zeros(lab.shape[:2] + (3,), np.uint8)
                m[..., 0] = np.isin(lab, [3, 4, 10]) * 255
                m[..., 1] = np.isin(lab, [5, 6, 7]) * 255
                m[..., 2] = np.isin(lab, [1, 2, 12, 13, 14, 15, 16]) * 255
                seg_tmp = out.with_name(out.stem + ".seg.tmp.png")
                Image.fromarray(m).save(seg_tmp)
                seg_tmp.replace(out.with_name(out.stem + ".seg.png"))
            tmp = out.with_suffix(".tmp.jpg")
            img.save(tmp, quality=92)
            tmp.replace(out)                                   # atomic: readers never see half a file
            say({"id": job.get("id"), "ok": True, "seconds": round(time.time() - t, 1)})
        except Exception as e:                                 # report and keep serving
            say({"id": job.get("id"), "ok": False, "error": f"{type(e).__name__}: {e}"[:300]})
        # hand the GPU's scratch memory back between jobs: on a 16 GB Mac an idle worker holding it pushes the
        # rest of the system (and then the model itself) into swap, which is what makes a look take minutes
        import gc
        gc.collect()
        if dev == "mps":
            torch.mps.empty_cache()
        elif dev == "cuda":
            torch.cuda.empty_cache()


if __name__ == "__main__":
    main()
