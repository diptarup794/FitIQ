"""Export the realistic body base meshes for the 3D try-on (run once, in .venv-tryon).

Source: Anny (NAVER LABS Europe, Apache-2.0) with its MakeHuman-derived default topology (CC0).
The non-commercial SMPL/SMPL-X topologies are never used.

For each gender we export, in a relaxed standing pose (arms down by the sides):
  * base mesh (average weight / muscle, adult)
  * morph deltas: weight low/high, muscle low/high (+ bust low/high for women)
  * triangle faces and a per-vertex body-part label from the dominant skinning bone
Coordinates are converted to the app's frame: centimetres, Y up, +Z facing the viewer, feet at y = 0.
The browser blends the morphs towards the customer's Fit Profile, then rescales the mesh so height,
inseam and every measured circumference are exact (see frontend/src/components/bodyMesh.js).

    .venv-tryon/bin/python -I scripts/export_body_mesh.py
writes frontend/public/models/body_{male,female}.json + .bin
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("ANNY_CACHE_DIR", str(ROOT / "runtime" / "anny_cache"))
OUT = ROOT / "frontend" / "public" / "models"

# body-part labels (stored as uint8 per vertex)
LABELS = ["torso", "neck", "head", "upperarm_L", "upperarm_R", "forearm_L", "forearm_R", "hand_L", "hand_R",
          "thigh_L", "thigh_R", "calf_L", "calf_R", "foot_L", "foot_R"]


# joints exported (posed bone heads), appended after the vertices in every array
JOINTS = ["upperarm01.L", "lowerarm01.L", "wrist.L", "upperarm01.R", "lowerarm01.R", "wrist.R",
          "upperleg01.L", "lowerleg01.L", "foot.L", "upperleg01.R", "lowerleg01.R", "foot.R", "neck01", "head"]


def bone_label(name: str) -> str:
    side = "L" if name.endswith(".L") else "R" if name.endswith(".R") else ""
    base = name.split(".")[0]
    if base.startswith(("upperarm",)):
        return f"upperarm_{side}"
    if base.startswith(("lowerarm",)):
        return f"forearm_{side}"
    if base.startswith(("wrist", "finger", "metacarpal", "thumb")):
        return f"hand_{side}"
    if base.startswith("upperleg"):
        return f"thigh_{side}"
    if base.startswith("lowerleg"):
        return f"calf_{side}"
    if base.startswith(("foot", "toe")):
        return f"foot_{side}"
    if base.startswith("neck"):
        return "neck"
    if base.startswith(("head", "jaw", "eye", "orbicularis", "oris", "tongue", "levator", "temporalis", "risorius",
                        "special", "nose", "cheek", "ear", "brow", "lip", "mouth")):
        return "head"
    return "torso"                                   # root, pelvis, spine, clavicle, shoulder, breast


def main():
    import roma
    import torch
    from anny import Anny

    try:
        m = Anny(phenotypes="all")
    except Exception:
        m = Anny()
    labels_avail = list(m.phenotype_labels)
    faces = m.get_triangular_faces().numpy().astype(np.uint16)
    bones = list(m.bone_labels)

    # per-vertex label from the strongest skinning bone (fingers -> hand etc.)
    w = m.vertex_bone_weights.numpy()
    idx = m.vertex_bone_indices.numpy()
    dom = idx[np.arange(len(idx)), w.argmax(1)]
    lab = np.array([LABELS.index(bone_label(bones[b])) for b in dom], np.uint8)

    JIDX = [bones.index(b) for b in JOINTS]

    def rot(vec):
        T = torch.eye(4, dtype=torch.float64)[None].clone()
        T[:, :3, :3] = roma.rotvec_to_rotmat(torch.tensor([vec], dtype=torch.float64))
        return T

    def pose_for(gender: float) -> dict:
        """Relaxed standing pose, arms by the sides. Men: hands beside the thighs, elbows a little bent.
        Women: arms held slightly further out and straighter (a softer, fashion-form stance that also
        lets skirts and dresses hang clear of the hands)."""
        up, fore = (32, 25) if gender < 0.5 else (21, 10)
        pose = {}
        for side, sg in (("L", 1), ("R", -1)):
            pose[f"upperarm01.{side}"] = rot([0, np.deg2rad(up) * sg, 0])
            pose[f"lowerarm01.{side}"] = rot([np.deg2rad(fore), 0, 0])
        return pose

    def mesh(gender: float, **kw):
        pk = {k: torch.full((1,), 0.5, dtype=torch.float64) for k in labels_avail}
        pk["gender"][:] = gender
        pk["age"][:] = 0.5                           # adult (Anny default; ~25-30 years)
        if "proportions" in pk:
            pk["proportions"][:] = 0.3
        for k, v in kw.items():
            if k in pk:
                pk[k][:] = v
        o = m(pose_parameters=pose_for(gender), phenotype_kwargs=pk)
        v = o["vertices"][0].numpy()
        j = o["bone_poses"][0, JIDX, :3, 3].numpy()            # posed bone heads (joints)
        # Anny: metres, Z up, front = -Y  ->  app: cm, Y up, front = +Z, feet at 0
        conv = lambda a: np.stack([a[:, 0], a[:, 2], -a[:, 1]], 1) * 100.0
        out, jo = conv(v), conv(j)
        y0 = out[:, 1].min()
        out[:, 1] -= y0
        jo[:, 1] -= y0
        return np.concatenate([out, jo]).astype(np.float32)    # joints appended after the vertices

    OUT.mkdir(parents=True, exist_ok=True)
    for name, g in (("male", 0.0), ("female", 1.0)):
        base = mesh(g)
        targets = {"weight_lo": mesh(g, weight=0.0), "weight_hi": mesh(g, weight=1.0),
                   "muscle_lo": mesh(g, muscle=0.0), "muscle_hi": mesh(g, muscle=1.0)}
        if name == "female" and "cupsize" in labels_avail:
            targets |= {"bust_lo": mesh(g, cupsize=0.0), "bust_hi": mesh(g, cupsize=1.0)}
        parts, offset, header = [], 0, {"vertices": int(len(base) - len(JOINTS)), "faces": int(len(faces)), "labels": LABELS,
                                       "joints": JOINTS,
                                       "source": "Anny (Apache-2.0), MakeHuman topology (CC0)", "arrays": {}}

        def add(key, arr, dtype):
            nonlocal offset
            b = np.ascontiguousarray(arr, dtype=dtype).tobytes()
            pad = (-len(b)) % 4
            header["arrays"][key] = {"offset": offset, "dtype": np.dtype(dtype).name, "length": int(np.asarray(arr).size)}
            parts.append(b + b"\0" * pad)
            offset += len(b) + pad

        add("position", base, np.float32)
        for k, t in targets.items():
            add(f"morph:{k}", t - base, np.float32)
        add("index", faces, np.uint16)
        add("label", lab, np.uint8)
        (OUT / f"body_{name}.bin").write_bytes(b"".join(parts))
        (OUT / f"body_{name}.json").write_text(json.dumps(header, indent=1))
        h = base[: -len(JOINTS), 1].max()
        print(name, "height", round(float(h), 1), "cm", "targets", list(targets), "bytes", offset)
    print("labels", {LABELS[i]: int((lab == i).sum()) for i in range(len(LABELS))})


if __name__ == "__main__":
    main()
