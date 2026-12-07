"""
Builds the game data for the mesh maps from their glTF / GLB models:
  packages/shared/src/maps/mesh/<id>.ts : collision triangles (base64) and the minimap plan boxes.
The models are rotated +90 deg about Y (the client does the same to the visual), so the two team ends,
north / south in the files, lie west (blue) / east (red) as the game's team spawns expect.

Models by Riyan (@Riyan.Afridi), CC BY 4.0:
  arena      https://sketchfab.com/3d-models/fps-tdm-map-b4f318d2de4749a59b63c66c6a274585
  warehouse  https://sketchfab.com/3d-models/fps-tdm-map-version-2-7079ed1eb2164f9c95aceba833d17cf3
Model by novikto, CC BY 4.0:
  industrial https://sketchfab.com/3d-models/low-poly-industrial-zone-17816ea520cc40db9b094ec7779d2757
                (cropped to its main street, ground moved to y = 0, centred on the origin)

Run from the repository root: python apps/client/scripts/build-mesh-maps.py
"""
import base64
import json
import math
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
MODELS = ROOT / "apps/client/public/models/maps"
OUT = ROOT / "packages/shared/src/maps/mesh"
MAPS = {"arena": "map1.gltf", "warehouse": "map2.glb", "industrial": "map3.glb"}
# Maps cut out of a bigger model: the centre and half size (after the +90 turn), the ground height.
CROP = {"industrial": {"centre": (-31.0, 30.0), "half": (33.0, 30.0), "ground": 0.85}}
CELL = 1.0  # minimap plan resolution (m)


def load(path):
    raw = path.read_bytes()
    if path.suffix == ".glb":
        n = struct.unpack_from("<I", raw, 12)[0]
        gltf = json.loads(raw[20 : 20 + n])
        start = 20 + n
        length = struct.unpack_from("<I", raw, start)[0]
        return gltf, [raw[start + 8 : start + 8 + length]]
    gltf = json.loads(raw)
    return gltf, [base64.b64decode(b["uri"].split(",", 1)[1]) for b in gltf["buffers"]]


def read_accessor(gltf, buffers, index):
    a = gltf["accessors"][index]
    view = gltf["bufferViews"][a["bufferView"]]
    fmt, size = {5121: ("B", 1), 5123: ("H", 2), 5125: ("I", 4), 5126: ("f", 4)}[a["componentType"]]
    n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
    stride = view.get("byteStride") or n * size
    base = view.get("byteOffset", 0) + a.get("byteOffset", 0)
    data = buffers[view["buffer"]]
    return [struct.unpack_from("<" + fmt * n, data, base + i * stride) for i in range(a["count"])]


def mul(a, b):  # column-major 4x4
    return [sum(a[k * 4 + r] * b[c * 4 + k] for k in range(4)) for c in range(4) for r in range(4)]


def local_matrix(node):
    if "matrix" in node:
        return node["matrix"]
    tx, ty, tz = node.get("translation", [0, 0, 0])
    x, y, z, w = node.get("rotation", [0, 0, 0, 1])
    sx, sy, sz = node.get("scale", [1, 1, 1])
    return [
        (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
        2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
        2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
        tx, ty, tz, 1,
    ]


def triangles(gltf, buffers, crop=None):
    verts, index, tris = [], {}, []

    def vertex(p):
        key = (round(p[0], 3), round(p[1], 3), round(p[2], 3))
        if key not in index:
            index[key] = len(verts)
            verts.append(key)
        return index[key]

    def walk(i, parent):
        node = gltf["nodes"][i]
        m = mul(parent, local_matrix(node))
        if "mesh" in node:
            for prim in gltf["meshes"][node["mesh"]]["primitives"]:
                pos = read_accessor(gltf, buffers, prim["attributes"]["POSITION"])
                world = []
                for x, y, z in pos:
                    wx = m[0] * x + m[4] * y + m[8] * z + m[12]
                    wy = m[1] * x + m[5] * y + m[9] * z + m[13]
                    wz = m[2] * x + m[6] * y + m[10] * z + m[14]
                    p = (wz, wy, -wx)  # +90 deg about Y
                    if crop:
                        p = (p[0] - crop["centre"][0], p[1] - crop["ground"], p[2] - crop["centre"][1])
                    world.append(p)
                idx = [v[0] for v in read_accessor(gltf, buffers, prim["indices"])] if "indices" in prim else range(len(pos))
                idx = list(idx)
                for t in range(0, len(idx) - 2, 3):
                    corners = [world[idx[t + k]] for k in range(3)]
                    if crop:
                        # Keep every triangle that touches the cut-out (a big ground triangle may only pass through it).
                        if min(q[0] for q in corners) > crop["half"][0] + 1.5 or max(q[0] for q in corners) < -crop["half"][0] - 1.5:
                            continue
                        if min(q[2] for q in corners) > crop["half"][1] + 1.5 or max(q[2] for q in corners) < -crop["half"][1] - 1.5:
                            continue
                    a, b, c = (vertex(q) for q in corners)
                    if a != b and b != c and a != c:
                        tris.append((a, b, c))
        for child in node.get("children", []):
            walk(child, m)

    identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    for root in gltf["scenes"][gltf.get("scene", 0)]["nodes"]:
        walk(root, identity)
    return verts, tris


def plan_boxes(verts, tris):
    """Top height of the solid in each 1 m cell, merged into rectangles (minimap / map plan only)."""
    top = {}
    for a, b, c in tris:
        (ax, ay, az), (bx, by, bz), (cx, cy, cz) = verts[a], verts[b], verts[c]
        d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
        if abs(d) < 1e-9:
            continue
        for i in range(math.floor(min(ax, bx, cx) / CELL), math.floor(max(ax, bx, cx) / CELL) + 1):
            for j in range(math.floor(min(az, bz, cz) / CELL), math.floor(max(az, bz, cz) / CELL) + 1):
                px, pz = (i + 0.5) * CELL, (j + 0.5) * CELL
                l1 = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / d
                l2 = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / d
                if l1 < -1e-6 or l2 < -1e-6 or 1 - l1 - l2 < -1e-6:
                    continue
                y = l1 * ay + l2 * by + (1 - l1 - l2) * cy
                top[(i, j)] = max(top.get((i, j), -9), y)
    cells = {k: round(v * 2) / 2 for k, v in top.items() if v > 0.6}
    boxes = []
    for key in sorted(cells):
        if key not in cells:
            continue
        i, j = key
        h = cells[key]
        w = 1
        while cells.get((i + w, j)) == h:
            w += 1
        d = 1
        while all(cells.get((i + k, j + d)) == h for k in range(w)):
            d += 1
        for k in range(w):
            for m in range(d):
                cells.pop((i + k, j + m), None)
        boxes.append([round((i + w / 2) * CELL, 2), round((j + d / 2) * CELL, 2), w * CELL, d * CELL, h])
    return boxes


def b64(fmt, values):
    return base64.b64encode(struct.pack(f"<{len(values)}{fmt}", *values)).decode()


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for map_id, name in MAPS.items():
        gltf, buffers = load(MODELS / name)
        verts, tris = triangles(gltf, buffers, CROP.get(map_id))
        flat_v = [c for v in verts for c in v]
        flat_t = [i for t in tris for i in t]
        boxes = plan_boxes(verts, tris)
        extent = max(max(abs(v[0]), abs(v[2])) for v in verts)
        const = map_id.upper() + "_MESH"
        (OUT / f"{map_id}.ts").write_text(
            "// Generated by apps/client/scripts/build-mesh-maps.py. Do not edit.\n"
            f"export const {const} = {{\n"
            f'  positions: "{b64("f", flat_v)}",\n'
            f'  indices: "{b64("I", flat_t)}",\n'
            f"  /** [x, z, width, depth, top] of the solids, for the minimap. */\n"
            f"  plan: {json.dumps(boxes, separators=(',', ':'))} as [number, number, number, number, number][],\n"
            f"  extent: {round(extent, 2)},\n"
            "};\n",
            encoding="utf-8",
        )
        print(map_id, "verts", len(verts), "triangles", len(tris), "plan boxes", len(boxes), "extent", round(extent, 2))


if __name__ == "__main__":
    main()
