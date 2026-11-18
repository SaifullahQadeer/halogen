"""Backdrop textures from a Poly Haven tonemapped HDRI (CC0): a high-resolution horizon band and a low-resolution full dome.
Run from the repo root: python apps/client/scripts/polyhaven/backdrop.py alps_field"""
import os, sys
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
aid = sys.argv[1]
im = Image.open(f"assets-src/polyhaven/{aid}/{aid}_tonemapped.jpg").convert("RGB")
W, H = im.size
# Band: source elevation +34 deg .. -6 deg (must match BAND_TOP / BAND_BOTTOM in render/Backdrop.ts).
top, bottom = round((90 - 34) / 180 * H), round((90 + 6) / 180 * H)
band = im.crop((0, top, W, bottom)).resize((6144, round(6144 * (bottom - top) / W)), Image.LANCZOS)
dome = im.resize((2048, 1024), Image.LANCZOS)
for name, img, q in [("band", band, 82), ("dome", dome, 80)]:
    out = f"apps/client/public/textures/backdrop_{aid}_{name}.jpg"
    img.save(out, quality=q, optimize=True, progressive=True)
    print(out, img.size, os.path.getsize(out) // 1024, "KB")
