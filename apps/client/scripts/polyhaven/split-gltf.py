"""Split a multi-mesh Poly Haven glTF into one glTF + bin per mesh (positions, normals, UVs, indices only),
so the browser tree baker can load one tree at a time.
Run from the repo root: python apps/client/scripts/polyhaven/split-gltf.py fir_tree_01"""
import copy, json, os, sys

aid = sys.argv[1]
d = f"assets-src/polyhaven/{aid}"
g = json.load(open(f"{d}/{aid}_1k.gltf"))
src = open(f"{d}/{g['buffers'][0]['uri']}", "rb")
KEEP = ("POSITION", "NORMAL", "TEXCOORD_0")
SIZE = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
COMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}

for node in g["nodes"]:
    if "mesh" not in node:
        continue
    name = node["name"].replace("_LOD0", "")
    out = {k: copy.deepcopy(g[k]) for k in ("asset", "materials", "textures", "images", "samplers") if k in g}
    out.update(scene=0, scenes=[{"nodes": [0]}], nodes=[{"name": name, "mesh": 0}], accessors=[], bufferViews=[])
    binf = open(f"{d}/{name}.bin", "wb")
    offset = 0

    def take(ai):
        global offset
        a = g["accessors"][ai]
        v = g["bufferViews"][a["bufferView"]]
        elem = SIZE[a["componentType"]] * COMP[a["type"]]
        stride = v.get("byteStride", elem)
        start = v.get("byteOffset", 0) + a.get("byteOffset", 0)
        src.seek(start)
        if stride == elem:
            data = src.read(elem * a["count"])
        else:
            raw = src.read(stride * (a["count"] - 1) + elem)
            data = b"".join(raw[i * stride : i * stride + elem] for i in range(a["count"]))
        binf.write(data)
        pad = (-len(data)) % 4
        binf.write(b"\0" * pad)
        out["bufferViews"].append({"buffer": 0, "byteOffset": offset, "byteLength": len(data)})
        offset += len(data) + pad
        na = {k: a[k] for k in ("componentType", "count", "type", "min", "max", "normalized") if k in a}
        na["bufferView"] = len(out["bufferViews"]) - 1
        out["accessors"].append(na)
        return len(out["accessors"]) - 1

    prims = []
    for p in g["meshes"][node["mesh"]]["primitives"]:
        attrs = {k: take(p["attributes"][k]) for k in KEEP if k in p["attributes"]}
        prims.append({"attributes": attrs, "indices": take(p["indices"]), "material": p["material"]})
    binf.close()
    out["meshes"] = [{"name": name, "primitives": prims}]
    out["buffers"] = [{"uri": f"{name}.bin", "byteLength": offset}]
    json.dump(out, open(f"{d}/{name}.gltf", "w"))
    print(name, f"{offset / 1048576:.0f} MB", sum(out["accessors"][p["indices"]]["count"] // 3 for p in prims), "triangles")
