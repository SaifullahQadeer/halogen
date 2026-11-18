/**
 * Builds public/models/scans.glb from Poly Haven scans in assets-src/polyhaven
 * (CC0): cliff rocks, boulders, crates and drums. Every mesh node of a source
 * is merged (node transforms applied), simplified with meshoptimizer and
 * normalised to a unit box (x/z in [-0.5, 0.5], y in [0, 1]) so a map's
 * `ScanDef.size` scales it directly. Geometry only: the client builds the
 * materials from public/textures/scan_<i>_{diff,nor,rough}.jpg
 * (scripts/scan-textures.py). Index in SCANS = `ScanDef.model` = `SCAN` in
 * packages/shared/src/maps/types.ts.
 *
 *   npx tsx apps/client/scripts/build-scans.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MeshoptSimplifier } from "meshoptimizer";

const SRC = "assets-src/polyhaven";
const OUT = "apps/client/public/models/scans.glb";
export const SCANS: { id: string; tris: number }[] = [
  { id: "rock_face_01", tris: 2200 },
  { id: "rock_face_02", tris: 2200 },
  { id: "rock_07", tris: 1400 },
  { id: "wooden_crate_02", tris: 1600 },
  { id: "barrel_03", tris: 900 },
  { id: "Barrel_01", tris: 900 },
];

type Node = { mesh?: number; translation?: number[]; scale?: number[]; rotation?: number[] };
type Gltf = {
  nodes: Node[];
  meshes: { primitives: { attributes: Record<string, number>; indices: number }[] }[];
  accessors: { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string }[];
  bufferViews: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  buffers: { uri: string }[];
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

interface Mesh {
  pos: Float32Array;
  nor: Float32Array;
  uv: Float32Array;
  idx: Uint16Array;
}

const build = (id: string, tris: number): Mesh => {
  const dir = join(SRC, id);
  const file = [`${id}_1k.gltf`, `${id}.gltf`].find((f) => existsSync(join(dir, f)))!;
  const g = JSON.parse(readFileSync(join(dir, file), "utf8")) as Gltf;
  const bins = g.buffers.map((b) => readFileSync(join(dir, b.uri)));
  // Merge every mesh node (translation + scale; the scans used here carry no rotations).
  const P: number[] = [],
    Nn: number[] = [],
    Uv: number[] = [],
    I: number[] = [];
  for (const node of g.nodes) {
    if (node.mesh === undefined) continue;
    if (node.rotation && Math.abs(node.rotation[3]) < 0.9999) throw new Error(`${id}: rotated node not supported`);
    const t = node.translation ?? [0, 0, 0],
      s = node.scale ?? [1, 1, 1];
    for (const prim of g.meshes[node.mesh].primitives) {
      const pos = read(g, bins, prim.attributes.POSITION),
        nor = read(g, bins, prim.attributes.NORMAL),
        uv = read(g, bins, prim.attributes.TEXCOORD_0),
        idx = read(g, bins, prim.indices);
      const base = P.length / 3;
      for (let v = 0; v < pos.length / 3; v++) {
        P.push(pos[v * 3] * s[0] + t[0], pos[v * 3 + 1] * s[1] + t[1], pos[v * 3 + 2] * s[2] + t[2]);
        Nn.push(nor[v * 3], nor[v * 3 + 1], nor[v * 3 + 2]);
        Uv.push(uv[v * 2], uv[v * 2 + 1]);
      }
      for (const k of idx) I.push(k + base);
    }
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
    idx.length / 3 > tris ? MeshoptSimplifier.simplifyWithAttributes(idx, pos, 3, attrs, 5, [0.4, 0.4, 0.4, 1, 1], null, tris * 3, 0.02) : [idx, 0];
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
  // Normalise to the unit box; normals take the inverse scale.
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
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
  console.log(`${id}: ${idx.length / 3} -> ${res.length / 3} triangles, ${unique} vertices, error ${err.toFixed(4)}, source ${dims} m`);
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
writeGlb(SCANS.map((r) => build(r.id, r.tris)));
