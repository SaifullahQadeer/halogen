"""Copies/downsizes the Poly Haven scan textures into public/textures as scan_<i>_{diff,nor,rough}.jpg
(index = order in build-scans.ts). Run from the repo root.
scan_<i>_rough.jpg is the ARM map (G = roughness, the channel three.js reads)."""
import os
from PIL import Image

# (id, colour/normal size): the cliff faces are scaled up to 20 m and keep 1K.
SCANS = [("rock_face_01", 1024), ("rock_face_02", 1024), ("rock_07", 512),
         ("wooden_crate_02", 512), ("barrel_03", 512), ("Barrel_01", 512)]
for i, (r, size) in enumerate(SCANS):
    tex = f"assets-src/polyhaven/{r}/textures"
    for src, dst in [("diff", "diff"), ("nor_gl", "nor"), ("arm", "rough")]:
        name = next(f for f in os.listdir(tex) if f.endswith(f"_{src}_1k.jpg"))
        im = Image.open(os.path.join(tex, name)).convert("RGB")
        s = 512 if dst == "rough" else size
        if s != im.width:
            im = im.resize((s, s), Image.LANCZOS)
        out = f"apps/client/public/textures/scan_{i}_{dst}.jpg"
        im.save(out, quality=85)
        print(out, os.path.getsize(out) // 1024, "KB")
