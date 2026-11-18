/**
 * Builds public/models/scans.glb from scanned / modelled props in assets-src
 * (Poly Haven CC0 rocks and drums; Sketchfab CC-BY crates and container). The
 * kept mesh nodes of a source are merged (scene-graph transforms applied), simplified with meshoptimizer and
 * normalised to a unit box (x/z in [-0.5, 0.5], y in [0, 1]) so a map's
 * `ScanDef.size` scales it directly. Geometry only: the client builds the
 * materials from public/textures/scan_<i>_{diff,nor,rough}.jpg
 * (scripts/scan-textures.py). Index in SCANS = `ScanDef.model` = `SCAN` in
 * packages/shared/src/maps/types.ts.
 *
 *   npx tsx apps/client/scripts/build-scans.ts
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MeshoptSimplifier } from "meshoptimizer";

const OUT = "apps/client/public/models/scans.glb";
/** Colour / normal / roughness images pulled out of GLB sources, for scan-textures.py. */
const TEX_OUT = "assets-src/scan-tex";

interface ScanSource {
  id: string;
  tris: number;
  /** Source under assets-src (default: polyhaven/<id>/<id>_1k.gltf). */
  src?: string;
  /** Keep only nodes whose name matches. */
  nodes?: RegExp;
  /** Keep only primitives using this material (multi-material sources become several models). */
  material?: string;
  /** Normalise by the bounds of the whole source, so parts split by material stay aligned. */
  sharedBounds?: boolean;
}

/** Index = `ScanDef.model` = `SCAN` in packages/shared/src/maps/types.ts (keep scan-textures.py in the same order). */
export const SCANS: ScanSource[] = [
  // Budgets keep a whole cliff ring under ~60k triangles per pass; normal maps carry the detail.
  { id: "namaqualand_cliff_01", tris: 1800 },
  { id: "namaqualand_boulder_04", tris: 900 },
  { id: "namaqualand_boulder_03", tris: 900 },
  // "Wooden Boxes" by MaX3Dd (Sketchfab, CC-BY 4.0): square crate, long crate.
  { id: "crate", tris: 600, src: "sketchfab/wooden_boxes.glb", nodes: /^box1_/ },
  { id: "barrel_03", tris: 400 },
  { id: "Barrel_01", tris: 400 },
  { id: "crate_long", tris: 700, src: "sketchfab/wooden_boxes.glb", nodes: /^box2_/ },
  // "Freight shipping container - Rusted" by Sousinho (Sketchfab, CC-BY 4.0), one model per material.
  { id: "container_frame", tris: 1400, src: "sketchfab/container_rusted.glb", material: "frame", sharedBounds: true },
  { id: "container_doors", tris: 1600, src: "sketchfab/container_rusted.glb", material: "front_doors", sharedBounds: true },
  { id: "container_sides", tris: 400, src: "sketchfab/container_rusted.glb", material: "corrugated_sides", sharedBounds: true },
];

type Node = { name?: string; mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; scale?: number[]; rotation?: number[] };
type Gltf = {
  scene?: number;
  scenes: { nodes: number[] }[];
  nodes: Node[];
  meshes: { primitives: { attributes: Record<string, number>; indices: number; material?: number }[] }[];
  materials?: { name?: string; pbrMetallicRoughness?: { baseColorTexture?: { index: number }; metallicRoughnessTexture?: { index: number } }; normalTexture?: { index: number } }[];
  textures?: { source: number }[];
  images?: { uri?: string; bufferView?: number; mimeType?: string }[];
  accessors: { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string }[];
  bufferViews: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  buffers: { uri?: string }[];
};
const COMP: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

const read = (g: Gltf, bins: Buffer[], i: number): Float32Array | Uint32Array => {
  const a = g.accessors[i];
  const v = g.bufferViews[a.bufferView];
  const n = COMP[a.type];
  const size = a.componentType === 5126 || a.componentType === 5125 ? 4 : a.componentType === 5123 ? 2 : 1;
  const stride = v.byteStride ?? n * size;
  const buf = bins[v.buffer];
  const base = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const out = a.componentType === 5126 ? new Float32Array(a.count * n) : new Uint32Array(a.count * n);
  for (let k = 0; k < a.count; k++)
    for (let c = 0; c < n; c++) {
      const o = base + k * stride + c * size;
      out[k * n + c] =
        a.componentType === 5126 ? buf.readFloatLE(o) : a.componentType === 5125 ? buf.readUInt32LE(o) : a.componentType === 5123 ? buf.readUInt16LE(o) : buf.readUInt8(o);
    }
  return out;
};

/** Column-major 4×4 helpers (glTF convention). */
type M4 = number[];
const mul = (a: M4, b: M4): M4 => {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};
const trs = (n: Node): M4 => {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
};

const load = (s: ScanSource) => {
  const path = s.src ? join("assets-src", s.src) : (() => {
    const dir = join("assets-src/polyhaven", s.id);
    return join(dir, [`${s.id}_1k.gltf`, `${s.id}.gltf`].find((f) => existsSync(join(dir, f)))!);
  })();
  let g: Gltf, bins: Buffer[];
  if (path.endsWith(".glb")) {
    const b = readFileSync(path);
    const jl = b.readUInt32LE(12);
    g = JSON.parse(b.subarray(20, 20 + jl).toString("utf8"));
    const binStart = 20 + jl + 8;
    bins = [b.subarray(binStart, binStart + b.readUInt32LE(20 + jl))];
  } else {
    g = JSON.parse(readFileSync(path, "utf8"));
    const dir = path.replace(/[^/\\]+$/, "");
    bins = g.buffers.map((x) => readFileSync(join(dir, x.uri!)));
  }
  return { g, bins, path };
};

interface Mesh {
  pos: Float32Array;
  nor: Float32Array;
  uv: Float32Array;
  idx: Uint16Array;
}

const build = (s: ScanSource, index: number): Mesh => {
  const { g, bins, path } = load(s);
  const matName = (m?: number) => (m === undefined ? "" : (g.materials?.[m]?.name ?? "").replace(/\s+/g, "_"));
  const P: number[] = [],
    Nn: number[] = [],
    Uv: number[] = [],
    I: number[] = [];
  const all = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  let texMat: number | undefined;
  // Walk the scene graph so Sketchfab's root matrices (Z-up → Y-up, cm → m) apply.
  const visit = (ni: number, parent: M4, keep: boolean) => {
    const node = g.nodes[ni];
    const world = mul(parent, trs(node));
    const ok = keep || !s.nodes || s.nodes.test(node.name ?? "");
    if (node.mesh !== undefined)
      for (const prim of g.meshes[node.mesh].primitives) {
        const pos = read(g, bins, prim.attributes.POSITION),
          nor = read(g, bins, prim.attributes.NORMAL),
          uv = read(g, bins, prim.attributes.TEXCOORD_0),
          idx = read(g, bins, prim.indices);
        const take = ok && (!s.material || matName(prim.material) === s.material);
        const base = P.length / 3;
        for (let v = 0; v < pos.length / 3; v++) {
          const [x, y, z] = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
          const wx = world[0] * x + world[4] * y + world[8] * z + world[12],
            wy = world[1] * x + world[5] * y + world[9] * z + world[13],
            wz = world[2] * x + world[6] * y + world[10] * z + world[14];
          for (const [c, val] of [wx, wy, wz].entries()) {
            all[c] = Math.min(all[c], val);
            all[c + 3] = Math.max(all[c + 3], val);
          }
          if (!take) continue;
          const [a, b, c] = [nor[v * 3], nor[v * 3 + 1], nor[v * 3 + 2]];
          const nx = world[0] * a + world[4] * b + world[8] * c,
            ny = world[1] * a + world[5] * b + world[9] * c,
            nz = world[2] * a + world[6] * b + world[10] * c;
          const l = Math.hypot(nx, ny, nz) || 1;
          P.push(wx, wy, wz);
          Nn.push(nx / l, ny / l, nz / l);
          Uv.push(uv[v * 2], uv[v * 2 + 1]);
        }
        if (!take) continue;
        texMat ??= prim.material;
        for (const k of idx) I.push(k + base);
      }
    for (const c of node.children ?? []) visit(c, world, ok);
  };
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const r of g.scenes[g.scene ?? 0].nodes) visit(r, identity, false);
  // GLB sources carry their textures: extract this material's maps for scan-textures.py.
  if (path.endsWith(".glb") && texMat !== undefined) {
    const m = g.materials![texMat];
    mkdirSync(TEX_OUT, { recursive: true });
    const save = (tex: { index: number } | undefined, kind: string) => {
      if (!tex) return;
      const img = g.images![g.textures![tex.index].source];
      const v = g.bufferViews[img.bufferView!];
      const ext = img.mimeType === "image/jpeg" ? "jpg" : "png";
      writeFileSync(join(TEX_OUT, `scan_${index}_${kind}.${ext}`), bins[0].subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength));
    };
    save(m.pbrMetallicRoughness?.baseColorTexture, "diff");
    save(m.normalTexture, "nor");
    save(m.pbrMetallicRoughness?.metallicRoughnessTexture, "rough");
  }
  const pos = new Float32Array(P),
    nor = new Float32Array(Nn),
    uv = new Float32Array(Uv),
    idx = new Uint32Array(I);
  const vc = pos.length / 3;
  // Simplify with normals + UVs as attributes so seams and shading survive.
  const attrs = new Float32Array(vc * 5);
  for (let v = 0; v < vc; v++) attrs.set([nor[v * 3], nor[v * 3 + 1], nor[v * 3 + 2], uv[v * 2], uv[v * 2 + 1]], v * 5);
  const [res, err] =
    idx.length / 3 > s.tris ? MeshoptSimplifier.simplifyWithAttributes(idx, pos, 3, attrs, 5, [0.4, 0.4, 0.4, 1, 1], null, s.tris * 3, 0.06) : [idx, 0];
  // compactMesh rewrites `res` in place and returns old → new vertex ids (~0 = unused).
  const [remap, unique] = MeshoptSimplifier.compactMesh(res);
  const OP = new Float32Array(unique * 3),
    ON = new Float32Array(unique * 3),
    OU = new Float32Array(unique * 2);
  for (let v = 0; v < vc; v++) {
    const r = remap[v];
    if (r === 0xffffffff) continue;
    OP.set(pos.subarray(v * 3, v * 3 + 3), r * 3);
    ON.set(nor.subarray(v * 3, v * 3 + 3), r * 3);
    OU.set(uv.subarray(v * 2, v * 2 + 2), r * 2);
  }
  // Normalise to the unit box (own bounds, or the whole source's); normals take the inverse scale.
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  if (s.sharedBounds) {
    lo.splice(0, 3, all[0], all[1], all[2]);
    hi.splice(0, 3, all[3], all[4], all[5]);
  } else
    for (let v = 0; v < unique; v++)
      for (let c = 0; c < 3; c++) {
        lo[c] = Math.min(lo[c], OP[v * 3 + c]);
        hi[c] = Math.max(hi[c], OP[v * 3 + c]);
      }
  const k = [0, 1, 2].map((c) => 1 / (hi[c] - lo[c]));
  for (let v = 0; v < unique; v++) {
    OP[v * 3] = (OP[v * 3] - lo[0]) * k[0] - 0.5;
    OP[v * 3 + 1] = (OP[v * 3 + 1] - lo[1]) * k[1];
    OP[v * 3 + 2] = (OP[v * 3 + 2] - lo[2]) * k[2] - 0.5;
    const nx = ON[v * 3] / k[0],
      ny = ON[v * 3 + 1] / k[1],
      nz = ON[v * 3 + 2] / k[2];
    const l = Math.hypot(nx, ny, nz) || 1;
    ON.set([nx / l, ny / l, nz / l], v * 3);
  }
  const dims = hi.map((h, c) => (h - lo[c]).toFixed(3)).join(" x ");
  console.log(`${index} ${s.id}: ${idx.length / 3} -> ${res.length / 3} triangles, ${unique} vertices, error ${err.toFixed(4)}, bounds ${dims}`);
  return { pos: OP, nor: ON, uv: OU, idx: Uint16Array.from(res) };
};

const writeGlb = (meshes: Mesh[]) => {
  const chunks: Buffer[] = [];
  let offset = 0;
  const views: object[] = [],
    accessors: object[] = [];
  const push = (arr: Float32Array | Uint16Array, type: string, comp: number, target: number, minmax?: [number[], number[]]) => {
    const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
    const pad = (4 - (b.length % 4)) % 4;
    views.push({ buffer: 0, byteOffset: offset, byteLength: b.length, target });
    chunks.push(b, Buffer.alloc(pad));
    offset += b.length + pad;
    accessors.push({ bufferView: views.length - 1, componentType: comp, count: arr.length / COMP[type], type, ...(minmax ? { min: minmax[0], max: minmax[1] } : {}) });
    return accessors.length - 1;
  };
  const gltfMeshes = meshes.map((m, i) => {
    const lo = [Infinity, Infinity, Infinity],
      hi = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < m.pos.length; v += 3)
      for (let c = 0; c < 3; c++) {
        lo[c] = Math.min(lo[c], m.pos[v + c]);
        hi[c] = Math.max(hi[c], m.pos[v + c]);
      }
    const POSITION = push(m.pos, "VEC3", 5126, 34962, [lo, hi]);
    const NORMAL = push(m.nor, "VEC3", 5126, 34962);
    const TEXCOORD_0 = push(m.uv, "VEC2", 5126, 34962);
    const indices = push(m.idx, "SCALAR", 5123, 34963);
    return { name: `scan${i}`, primitives: [{ attributes: { POSITION, NORMAL, TEXCOORD_0 }, indices }] };
  });
  const bin = Buffer.concat(chunks);
  const json = {
    asset: { version: "2.0", generator: "halogen build-scans" },
    scene: 0,
    scenes: [{ nodes: meshes.map((_, i) => i) }],
    nodes: meshes.map((_, i) => ({ name: `scan${i}`, mesh: i })),
    meshes: gltfMeshes,
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  };
  let js = Buffer.from(JSON.stringify(json));
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  const chunkHeader = (len: number, type: number) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  const glb = Buffer.concat([header, chunkHeader(js.length, 0x4e4f534a), js, chunkHeader(bin.length, 0x004e4942), bin]);
  writeFileSync(OUT, glb);
  console.log(`${OUT}: ${(glb.length / 1024).toFixed(0)} KB`);
};

await MeshoptSimplifier.ready;
writeGlb(SCANS.map((r, i) => build(r, i)));
