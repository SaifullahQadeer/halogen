"""Writes public/textures/scan_<i>_{diff,nor,rough}.jpg (index = order in build-scans.ts). Run from the repo root
after build-scans.ts. Poly Haven sources are read from their 1k JPEGs; GLB sources (Sketchfab) from the images
build-scans.ts extracted into assets-src/scan-tex. scan_<i>_rough.jpg is the ARM / metallic-roughness map
(G = roughness, the channel three.js reads)."""
import os
from PIL import Image

# (Poly Haven id, or None for a texture extracted from a GLB source; colour/normal size).
SCANS = [
    ("namaqualand_cliff_01", 1024),
    ("namaqualand_boulder_04", 1024),
    ("namaqualand_boulder_03", 512),
    (None, 512),  # crate (Wooden Boxes, MaX3Dd)
    ("barrel_03", 512),
    ("Barrel_01", 512),
    (None, 512),  # crate_long
    (None, 512),  # container_frame (Freight shipping container - Rusted, Sousinho)
    (None, 1024),  # container_doors
    (None, 1024),  # container_sides
]
for i, (r, size) in enumerate(SCANS):
    for src, dst in [("diff", "diff"), ("nor_gl", "nor"), ("arm", "rough")]:
        if r:
            tex = f"assets-src/polyhaven/{r}/textures"
            path = os.path.join(tex, next(f for f in os.listdir(tex) if f.endswith(f"_{src}_1k.jpg")))
        else:
            path = next((f"assets-src/scan-tex/scan_{i}_{dst}.{e}" for e in ("png", "jpg") if os.path.exists(f"assets-src/scan-tex/scan_{i}_{dst}.{e}")), None)
            if not path:
                print("missing", i, dst)
                continue
        im = Image.open(path).convert("RGB")
        s = 512 if dst == "rough" else size
        if s != im.width:
            im = im.resize((s, s), Image.LANCZOS)
        out = f"apps/client/public/textures/scan_{i}_{dst}.jpg"
        im.save(out, quality=85)
        print(out, os.path.getsize(out) // 1024, "KB")
