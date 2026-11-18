"""Download Poly Haven (CC0) assets into assets-src/polyhaven/<id>/ (glTF + textures) or the tonemapped HDRI JPG."""
import json, os, sys, time, urllib.request
UA = {"User-Agent": "halogen-asset-fetch"}
def get(u): return json.load(urllib.request.urlopen(urllib.request.Request(u, headers=UA)))
def dl(url, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if os.path.exists(path): return
    t = time.time()
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA)) as r, open(path + ".part", "wb") as f:
        while True:
            b = r.read(1 << 20)
            if not b: break
            f.write(b)
    os.replace(path + ".part", path)
    print(f"{path}: {os.path.getsize(path)/1048576:.1f} MB in {time.time()-t:.0f}s", flush=True)
root = sys.argv[1]
for a in sys.argv[2:]:
    kind, _, aid = a.partition(":")
    f = get(f"https://api.polyhaven.com/files/{aid}")
    if kind == "hdri":
        dl(f["tonemapped"]["url"], os.path.join(root, aid, aid + "_tonemapped.jpg"))
    else:
        g = f["gltf"][kind]["gltf"]
        dl(g["url"], os.path.join(root, aid, os.path.basename(g["url"])))
        for rel, v in g.get("include", {}).items():
            dl(v["url"], os.path.join(root, aid, rel))
print("done", flush=True)
