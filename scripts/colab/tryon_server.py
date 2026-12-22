"""FitIQ try-on GPU server for Google Colab (or any CUDA machine).

Runs the open FASHN VTON v1.5 model (Apache-2.0) behind a small HTTP API, so the FitIQ server can send it
the rendered mannequin + the catalogue photo and get the photo-real look back in a few seconds.

  POST /tryon   header X-Token: <secret>   multipart: person (jpg), garment (jpg), category
       -> {"image": <base64 jpg>, "seg": <base64 png>, "seconds": 4.2}
  GET  /health  -> {"ok": true, "device": "cuda", "dtype": "float16"}

Inputs are synthetic mannequin renders and public catalogue photos only - no customer data.
"""
from __future__ import annotations

import base64
import hashlib
import io
import os
import time

import numpy as np
import torch
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from PIL import Image

from fashn_vton import TryOnPipeline

TOKEN = os.environ["FITIQ_TOKEN"]
WEIGHTS = os.environ.get("FITIQ_WEIGHTS", "/content/weights")
STEPS = int(os.environ.get("FITIQ_STEPS", "10"))
GUIDANCE = float(os.environ.get("FITIQ_GUIDANCE", "1.0"))     # 1.0 = one model pass per step (patched sampler)

dev = "cuda" if torch.cuda.is_available() else "cpu"
pipe = TryOnPipeline(weights_dir=WEIGHTS, device=dev)
if dev == "cuda" and torch.cuda.get_device_capability()[0] < 8 and os.environ.get("FITIQ_FP16", "1") == "1":   # pre-Ampere (T4): bf16 only emulated
    pipe.inference_dtype = torch.float16                     # T4: no bf16; fp16 is ~3x faster than fp32
    pipe.tryon_model.to(dtype=torch.float16)
app = FastAPI()


import inspect
_HAS_CACHE = "garment_cache_key" in inspect.signature(pipe.__call__).parameters   # patched pipeline?


def _run(person, garment, category, key):
    extra = {"garment_cache_key": key} if _HAS_CACHE else {}
    res = pipe(person_image=person, garment_image=garment, category=category, num_timesteps=STEPS,
               guidance_scale=GUIDANCE, garment_photo_type="model", seed=42, segmentation_free=False, **extra)
    return res.images[0].convert("RGB")


def _broken(img):
    a = np.asarray(img, np.float32)
    return not np.isfinite(a).all() or a.std() < 3.0


@app.get("/health")
def health():
    return {"ok": True, "device": dev, "dtype": str(pipe.inference_dtype).replace("torch.", ""), "steps": STEPS}


@app.post("/tryon")
async def tryon(person: UploadFile = File(...), garment: UploadFile = File(...), category: str = Form(...),
                x_token: str = Header(default="")):
    if x_token != TOKEN:
        raise HTTPException(401, "bad token")
    if category not in ("tops", "bottoms", "one-pieces"):
        raise HTTPException(400, "bad category")
    pb, gb = await person.read(), await garment.read()
    if max(len(pb), len(gb)) > 4_000_000:
        raise HTTPException(400, "image too large")
    p_img = Image.open(io.BytesIO(pb)).convert("RGB")
    g_img = Image.open(io.BytesIO(gb)).convert("RGB")
    key = hashlib.sha1(gb).hexdigest() + "|" + category
    t = time.time()
    img = _run(p_img, g_img, category, key)
    if _broken(img) and pipe.inference_dtype == torch.float16:   # fp16 overflow: switch to fp32 for good
        pipe.inference_dtype = torch.float32
        pipe.tryon_model.to(dtype=torch.float32)
        img = _run(p_img, g_img, category, key)
    if img.size != p_img.size:
        img = img.resize(p_img.size, Image.LANCZOS)
    # layer mask: R = upper garment, G = lower garment, B = skin (same as the local worker)
    lab = np.asarray(pipe.hp_model.predict(np.array(img)))
    if lab.shape[:2] != (img.size[1], img.size[0]):
        lab = np.array(Image.fromarray(lab.astype(np.uint8)).resize(img.size, Image.NEAREST))
    m = np.zeros(lab.shape[:2] + (3,), np.uint8)
    m[..., 0] = np.isin(lab, [3, 4, 10]) * 255
    m[..., 1] = np.isin(lab, [5, 6, 7]) * 255
    m[..., 2] = np.isin(lab, [1, 2, 12, 13, 14, 15, 16]) * 255
    jb, sb = io.BytesIO(), io.BytesIO()
    img.save(jb, "JPEG", quality=92)
    Image.fromarray(m).save(sb, "PNG")
    return {"image": base64.b64encode(jb.getvalue()).decode(), "seg": base64.b64encode(sb.getvalue()).decode(),
            "seconds": round(time.time() - t, 2)}
