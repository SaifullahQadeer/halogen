/**
 * Dev-only: converts the Mixamo FBX files in `assets-src/mixamo` into the
 * game's operator assets (served by the `halogen-asset-tools` Vite plugin):
 *
 *   public/models/operator-<name>.glb   one per character (mesh + skeleton, PBR, ≤1K textures)
 *   public/models/operator-anims.glb    every clip, shared by all characters (same Mixamo rig)
 *   public/models/operators.json        manifest read by `OperatorLibrary`
 *
 * Open http://localhost:5173/tools/operator.html and press Convert (or call
 * `window.convertOperators()`).
 */
import * as THREE from "three";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { MeshoptSimplifier } from "meshoptimizer";

/** Movement directions of the 8-way locomotion sets (character-relative: F = facing, L = its left). */
export type Dir = "F" | "B" | "L" | "R" | "FL" | "FR" | "BL" | "BR";
export type Gait = "walk" | "run" | "sprint" | "crouch";
export const DIRS: Dir[] = ["F", "B", "L", "R", "FL", "FR", "BL", "BR"];
export const GAITS: Gait[] = ["walk", "run", "sprint", "crouch"];

export type ClipKey =
  | "idle"
  | "aimIdle"
  | "walk"
  | "walkBack"
  | "strafeL"
  | "strafeR"
  | "run"
  | "sprint"
  | "crouchIdle"
  | "crouchWalk"
  | "jump"
  | "jumpUp"
  | "jumpLoop"
  | "jumpDown"
  | "slide"
  | "hit"
  | "fire"
  | "reload"
  | "death"
  | `${Gait}${Dir}`;

/** Filename → clip role (first match wins, so specific rules come first). */
const RULES: [ClipKey, RegExp][] = [
  ["death", /death|dying|\bdie/],
  ["reload", /reload/],
  ["fire", /fir(e|ing)|shoot/],
  ["slide", /slide/],
  ["hit", /\bhit\b|reaction|flinch/],
  ["jumpUp", /jump.*(up|start|begin)/],
  ["jumpLoop", /jump.*(loop|air|mid)/],
  ["jumpDown", /jump.*(down|land|end)/],
  ["jump", /jump/],
  ["crouchWalk", /crouch.*(walk|move)|(walk|move).*crouch/],
  ["crouchIdle", /crouch/],
  ["aimIdle", /idle.*aim|aim.*idle/],
  ["sprint", /sprint/],
  ["strafeL", /(strafe|walk|run|jog).*left|left.*(strafe|walk|run)/],
  ["strafeR", /(strafe|walk|run|jog).*right|right.*(strafe|walk|run)/],
  ["walkBack", /back/],
  ["run", /\brun|jog/],
  ["walk", /walk/],
  ["idle", /idle/],
];

/** "run forward left", "walk crouching backward" … → `runFL`, `crouchB` (the 8-way pack's names). */
const directional = (n: string): ClipKey | null => {
  const m = /^(walk|run|sprint)( crouch(?:ing)?)? ?(forward|backward|back)?[ ]?(left|right)?$/.exec(n.trim());
  if (!m || (!m[3] && !m[4])) return null;
  const gait: Gait = m[2] ? "crouch" : (m[1] as Gait);
  const dir = `${m[3] ? (m[3] === "forward" ? "F" : "B") : ""}${m[4] ? (m[4] === "left" ? "L" : "R") : ""}` as Dir;
  return `${gait}${dir}` as ClipKey;
};

const roleOf = (file: string): ClipKey | null => {
  const n = file.toLowerCase().replace(/\.fbx$/, "").replace(/[_\-.]+/g, " ");
  const d = directional(n);
  if (d) return d;
  for (const [k, re] of RULES) if (re.test(n)) return k;
  return null;
};

/** Every role the converter can produce (for the "missing" report). */
const ALL_KEYS: ClipKey[] = [
  ...(["idle", "aimIdle", "crouchIdle", "jumpUp", "jumpLoop", "jumpDown", "slide", "hit", "reload", "death"] as ClipKey[]),
  ...GAITS.flatMap((g) => DIRS.map((d) => `${g}${d}` as ClipKey)),
];

/** Unit vector (Mixamo space: +Z faces forward, +X is the character's left) a clip's direction points to. */
const DIR_VEC: Record<Dir, [number, number]> = {
  F: [0, 1],
  B: [0, -1],
  L: [1, 0],
  R: [-1, 0],
  FL: [Math.SQRT1_2, Math.SQRT1_2],
  FR: [-Math.SQRT1_2, Math.SQRT1_2],
  BL: [Math.SQRT1_2, -Math.SQRT1_2],
  BR: [-Math.SQRT1_2, -Math.SQRT1_2],
};

/**
 * Ground speed a locomotion clip was authored at, in hip-heights per second (multiply
 * by a character's hips height for m/s): while a foot is planted it slides backwards
 * under the hips at exactly the ground speed. Median over the planted samples of both feet.
 */
const measureGait = (root: THREE.Object3D, clip: THREE.AnimationClip, dir: Dir, hipsHeight: number): { speed: number; phase: number } => {
  const hips = findBone(root, "Hips");
  const feet = [findBone(root, "LeftFoot"), findBone(root, "RightFoot")];
  if (!hips || !feet[0] || !feet[1] || hipsHeight <= 0) return { speed: 0, phase: 0 };
  const mixer = new THREE.AnimationMixer(root);
  const action = mixer.clipAction(clip).play();
  const N = 90;
  const [dx, dz] = DIR_VEC[dir];
  const rel: { x: number; y: number; z: number }[][] = [[], []];
  const p = new THREE.Vector3();
  const h = new THREE.Vector3();
  for (let i = 0; i <= N; i++) {
    action.time = (i / N) * clip.duration;
    mixer.update(0);
    root.updateMatrixWorld(true);
    hips.getWorldPosition(h);
    for (let f = 0; f < 2; f++) {
      feet[f]!.getWorldPosition(p);
      rel[f].push({ x: p.x - h.x, y: p.y, z: p.z - h.z });
    }
  }
  const dt = clip.duration / N;
  const samples: number[] = [];
  for (let f = 0; f < 2; f++) {
    const ys = rel[f].map((r) => r.y);
    const lo = Math.min(...ys),
      hi = Math.max(...ys);
    for (let i = 1; i < N; i++) {
      if (rel[f][i].y > lo + (hi - lo) * 0.3) continue; // swing phase
      const vx = (rel[f][i + 1].x - rel[f][i - 1].x) / (2 * dt);
      const vz = (rel[f][i + 1].z - rel[f][i - 1].z) / (2 * dt);
      samples.push(-(vx * dx + vz * dz)); // the planted foot moves opposite to travel
    }
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(root);
  // Cycle anchor: when the left foot is furthest ahead along the travel direction. Blended
  // gaits are time-shifted so their anchors coincide (the clips start at different foot phases).
  let best = -Infinity,
    bestI = 0;
  for (let i = 0; i < N; i++) {
    const a = rel[0][i].x * dx + rel[0][i].z * dz;
    if (a > best) {
      best = a;
      bestI = i;
    }
  }
  if (samples.length < 4) return { speed: 0, phase: bestI / N };
  samples.sort((a, b) => a - b);
  return { speed: Math.max(0, samples[Math.floor(samples.length / 2)]) / hipsHeight, phase: bestI / N };
};

const TARGET_HEIGHT = 1.8;
/** Triangle budget per character: 8 skinned operators × 3 passes must fit an Intel HD 630. */
const TARGET_TRIANGLES = 16000;
/** In-match LOD: 8 skinned operators × 2 passes on an iGPU. The lobby keeps the full model. */
const MATCH_TRIANGLES = 6000;

/**
 * Drops triangles buried inside another surface of the same mesh (skin under a mask, a shirt under a
 * vest, hair under a helmet). Left in, they poke through the outer layer once the mesh is simplified.
 * A triangle is buried when a ray along its outward normal reaches the BACK face of another triangle
 * within `maxDist` metres (a neighbouring finger shows its front face and is kept).
 */
const pruneHidden = (mesh: THREE.Mesh, maxDist = 0.04): number => {
  const g = mesh.geometry;
  const pos = g.getAttribute("position");
  const nrm = g.getAttribute("normal");
  const idx = g.index!.array;
  const nTri = idx.length / 3;
  const md = maxDist / mesh.getWorldScale(new THREE.Vector3()).x;
  const cell = md;
  const key = (x: number, y: number, z: number) => (x + 4096) + (y + 4096) * 8192 + (z + 4096) * 8192 * 8192;
  const grid = new Map<number, number[]>();
  const P = new Float32Array(nTri * 9);
  const N = new Float32Array(nTri * 3);
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3(),
    e1 = new THREE.Vector3(),
    e2 = new THREE.Vector3(),
    n = new THREE.Vector3(),
    vn = new THREE.Vector3();
  for (let t = 0; t < nTri; t++) {
    a.fromBufferAttribute(pos, idx[t * 3]);
    b.fromBufferAttribute(pos, idx[t * 3 + 1]);
    c.fromBufferAttribute(pos, idx[t * 3 + 2]);
    a.toArray(P, t * 9);
    b.toArray(P, t * 9 + 3);
    c.toArray(P, t * 9 + 6);
    n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a)).normalize();
    if (nrm) {
      vn.fromBufferAttribute(nrm, idx[t * 3]).add(c.fromBufferAttribute(nrm, idx[t * 3 + 1])).add(e1.fromBufferAttribute(nrm, idx[t * 3 + 2]));
      if (n.dot(vn) < 0) n.negate();
    }
    n.toArray(N, t * 3);
    const lo = [Math.min(P[t * 9], P[t * 9 + 3], P[t * 9 + 6]), Math.min(P[t * 9 + 1], P[t * 9 + 4], P[t * 9 + 7]), Math.min(P[t * 9 + 2], P[t * 9 + 5], P[t * 9 + 8])];
    const hi = [Math.max(P[t * 9], P[t * 9 + 3], P[t * 9 + 6]), Math.max(P[t * 9 + 1], P[t * 9 + 4], P[t * 9 + 7]), Math.max(P[t * 9 + 2], P[t * 9 + 5], P[t * 9 + 8])];
    for (let x = Math.floor(lo[0] / cell); x <= Math.floor(hi[0] / cell); x++)
      for (let y = Math.floor(lo[1] / cell); y <= Math.floor(hi[1] / cell); y++)
        for (let z = Math.floor(lo[2] / cell); z <= Math.floor(hi[2] / cell); z++) {
          const k = key(x, y, z);
          const l = grid.get(k);
          if (l) l.push(t);
          else grid.set(k, [t]);
        }
  }
  const hidden = new Uint8Array(nTri);
  const seen = new Set<number>();
  // Is there a back face of another triangle (facing the way this one does) within md above (ox,oy,oz)?
  const buriedAt = (t: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) => {
    seen.clear();
    for (let s = 0; s <= 6; s++) {
      const f = (s / 6) * md;
      const k = key(Math.floor((ox + dx * f) / cell), Math.floor((oy + dy * f) / cell), Math.floor((oz + dz * f) / cell));
      const list = grid.get(k);
      if (!list) continue;
      for (const j of list) {
        if (j === t || seen.has(j)) continue;
        seen.add(j);
        // The other triangle must face the same way as this one (we sit behind it).
        if (N[j * 3] * dx + N[j * 3 + 1] * dy + N[j * 3 + 2] * dz < 0.2) continue;
        // Möller–Trumbore, two-sided.
        const ax = P[j * 9],
          ay = P[j * 9 + 1],
          az = P[j * 9 + 2];
        const e1x = P[j * 9 + 3] - ax,
          e1y = P[j * 9 + 4] - ay,
          e1z = P[j * 9 + 5] - az;
        const e2x = P[j * 9 + 6] - ax,
          e2y = P[j * 9 + 7] - ay,
          e2z = P[j * 9 + 8] - az;
        const px = dy * e2z - dz * e2y,
          py = dz * e2x - dx * e2z,
          pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det;
        const tx = ox - ax,
          ty = oy - ay,
          tz = oz - az;
        const u = (tx * px + ty * py + tz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = ty * e1z - tz * e1y,
          qy = tz * e1x - tx * e1z,
          qz = tx * e1y - ty * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (tt > md * 0.02 && tt < md) return true;
      }
    }
    return false;
  };
  for (let t = 0; t < nTri; t++) {
    const dx = N[t * 3],
      dy = N[t * 3 + 1],
      dz = N[t * 3 + 2];
    const cx = (P[t * 9] + P[t * 9 + 3] + P[t * 9 + 6]) / 3,
      cy = (P[t * 9 + 1] + P[t * 9 + 4] + P[t * 9 + 7]) / 3,
      cz = (P[t * 9 + 2] + P[t * 9 + 5] + P[t * 9 + 8]) / 3;
    // Buried only if the centre and all three corners are: a half-covered triangle stays.
    let buried = buriedAt(t, cx + dx * md * 0.01, cy + dy * md * 0.01, cz + dz * md * 0.01, dx, dy, dz);
    for (let v = 0; v < 3 && buried; v++) {
      const sx = cx + (P[t * 9 + v * 3] - cx) * 0.85,
        sy = cy + (P[t * 9 + v * 3 + 1] - cy) * 0.85,
        sz = cz + (P[t * 9 + v * 3 + 2] - cz) * 0.85;
      buried = buriedAt(t, sx + dx * md * 0.01, sy + dy * md * 0.01, sz + dz * md * 0.01, dx, dy, dz);
    }
    hidden[t] = buried ? 1 : 0;
  }
  const out: number[] = [];
  const groups = g.groups.length ? g.groups : [{ start: 0, count: idx.length, materialIndex: 0 }];
  const keptGroups: { start: number; count: number; materialIndex: number }[] = [];
  let removed = 0;
  for (const gr of groups) {
    const start = out.length;
    for (let i = gr.start; i < gr.start + gr.count; i += 3) {
      if (hidden[i / 3]) {
        removed++;
        continue;
      }
      out.push(idx[i], idx[i + 1], idx[i + 2]);
    }
    keptGroups.push({ start, count: out.length - start, materialIndex: gr.materialIndex ?? 0 });
  }
  g.setIndex(out);
  g.clearGroups();
  for (const gr of keptGroups) g.addGroup(gr.start, gr.count, gr.materialIndex);
  return removed;
};

/**
 * Weld duplicate vertices, then simplify each material group with meshoptimizer
 * (attribute-aware: normals and UVs keep seams and silhouettes). Simplification
 * only removes vertices, so skin indices/weights stay valid. Returns the result.
 */
const simplifySkinned = async (mesh: THREE.Mesh, budget: number, lockBorder = false, permissive = false, uvWeight = 6): Promise<THREE.BufferGeometry> => {
  await MeshoptSimplifier.ready;
  const src = mesh.geometry;
  const groups = src.groups.map((g) => ({ ...g }));
  // Weld: FBX geometry has three unique vertices per triangle.
  const keep = ["position", "normal", "uv", "skinIndex", "skinWeight"];
  const bare = new THREE.BufferGeometry();
  for (const k of keep) {
    const a = src.getAttribute(k);
    if (a) bare.setAttribute(k, a);
  }
  bare.setIndex(src.index);
  const g = mergeVertices(bare, 1e-4);
  const pos = g.getAttribute("position");
  const nrm = g.getAttribute("normal");
  const uv = g.getAttribute("uv");
  const n = pos.count;
  const positions = new Float32Array(n * 3);
  // Skin data joins the error metric: a collapse across bones (a fingertip into the next finger, a thumb into the
  // palm) is penalised, so hands, elbows and knees keep their shape when the mesh is bent.
  const sw = g.getAttribute("skinWeight");
  const si = g.getAttribute("skinIndex");
  const A = 10;
  const attrs = new Float32Array(n * A);
  for (let i = 0; i < n; i++) {
    positions[i * 3] = pos.getX(i);
    positions[i * 3 + 1] = pos.getY(i);
    positions[i * 3 + 2] = pos.getZ(i);
    attrs[i * A] = nrm ? nrm.getX(i) : 0;
    attrs[i * A + 1] = nrm ? nrm.getY(i) : 0;
    attrs[i * A + 2] = nrm ? nrm.getZ(i) : 0;
    attrs[i * A + 3] = uv ? uv.getX(i) : 0;
    attrs[i * A + 4] = uv ? uv.getY(i) : 0;
    if (sw && si) {
      let best = 0,
        bi = 0;
      for (let c = 0; c < 4; c++) {
        const w = sw.getComponent(i, c);
        attrs[i * A + 5 + c] = w;
        if (w > best) {
          best = w;
          bi = si.getComponent(i, c);
        }
      }
      attrs[i * A + 9] = bi / 64; // dominant bone
    }
  }
  const index = g.index!.array;
  const total = index.length / 3;
  const ratio = Math.min(1, budget / total);
  const out: number[] = [];
  const outGroups: { start: number; count: number; materialIndex: number }[] = [];
  for (const gr of groups.length ? groups : [{ start: 0, count: index.length, materialIndex: 0 }]) {
    const tri = new Uint32Array(index.slice(gr.start, gr.start + gr.count));
    const target = Math.max(3, Math.floor((tri.length * ratio) / 3) * 3);
    const [res] = MeshoptSimplifier.simplifyWithAttributes(tri, positions, 3, attrs, A, [1, 1, 1, uvWeight, uvWeight, 0.8, 0.8, 0.8, 0.8, 6], null, target, 0.1, [...(lockBorder ? ["LockBorder" as const] : []), ...(permissive ? ["Permissive" as const] : [])]);
    outGroups.push({ start: out.length, count: res.length, materialIndex: gr.materialIndex ?? 0 });
    for (const v of res) out.push(v);
  }
  // Drop vertices no triangle uses any more.
  // compactMesh rewrites the indices in place and returns old → new vertex ids (~0 = unused).
  const idx = new Uint32Array(out);
  const [remap, unique] = MeshoptSimplifier.compactMesh(idx);
  const result = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(g.attributes)) {
    const attr = a as THREE.BufferAttribute;
    const Arr = attr.array.constructor as new (n: number) => THREE.TypedArray;
    const arr = new Arr(unique * attr.itemSize);
    for (let o = 0; o < remap.length; o++) {
      const nI = remap[o];
      if (nI === 0xffffffff) continue;
      for (let c = 0; c < attr.itemSize; c++) arr[nI * attr.itemSize + c] = attr.array[o * attr.itemSize + c];
    }
    result.setAttribute(name, new THREE.BufferAttribute(arr, attr.itemSize, attr.normalized));
  }
  result.setIndex(new THREE.BufferAttribute(idx, 1));
  for (const gr of outGroups) result.addGroup(gr.start, gr.count, gr.materialIndex);
  return result;
};

/** Where a rig's hips live: parent rotation/scale and rest height, in its file's root frame. */
export interface HipsFrame {
  parentQuat: [number, number, number, number];
  parentScale: number;
  height: number;
}
const hipsFrame = (hips: THREE.Object3D | null): HipsFrame | null => {
  if (!hips?.parent) return null;
  const q = hips.parent.getWorldQuaternion(new THREE.Quaternion());
  const s = hips.parent.getWorldScale(new THREE.Vector3()).x;
  return { parentQuat: q.toArray() as [number, number, number, number], parentScale: s, height: hips.getWorldPosition(new THREE.Vector3()).y };
};

interface Report {
  characters: { file: string; out: string; triangles: number; meshes: number; materials: number; bones: number; bytes: number }[];
  clips: Record<string, { file: string; duration: number }>;
  skipped: string[];
  missing: ClipKey[];
  animBytes: number;
}

const log = (msg: string) => {
  console.log(`[operator] ${msg}`);
  const el = document.getElementById("log");
  if (el) el.textContent += `${msg}\n`;
};

const hasSkin = (o: THREE.Object3D) => {
  let n = 0;
  o.traverse((c) => {
    if ((c as THREE.SkinnedMesh).isSkinnedMesh) n += (c as THREE.SkinnedMesh).geometry.getAttribute("position").count;
  });
  return n;
};

const findBone = (o: THREE.Object3D, suffix: string) => {
  let hit: THREE.Object3D | null = null;
  o.traverse((c) => {
    if (!hit && c.name.toLowerCase().endsWith(suffix.toLowerCase()) && ((c as THREE.Bone).isBone || c.type === "Object3D")) hit = c;
  });
  return hit as THREE.Object3D | null;
};

/** Specular/gloss map → roughness map (inverted luminance), JPEG on export. */
const invertTexture = (t: THREE.Texture): THREE.Texture | null => {
  const img = t.image as CanvasImageSource & { width: number; height: number };
  if (!img?.width) return null;
  const s = Math.min(1024, img.width);
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const g = c.getContext("2d")!;
  g.drawImage(img, 0, 0, s, s);
  const d = g.getImageData(0, 0, s, s);
  for (let i = 0; i < d.data.length; i += 4) {
    const l = 0.299 * d.data[i] + 0.587 * d.data[i + 1] + 0.114 * d.data[i + 2];
    const r = 255 - l * 0.85;
    d.data[i] = d.data[i + 1] = d.data[i + 2] = r;
    d.data[i + 3] = 255;
  }
  g.putImageData(d, 0, 0);
  const out = new THREE.CanvasTexture(c);
  out.flipY = t.flipY;
  out.wrapS = t.wrapS;
  out.wrapT = t.wrapT;
  out.userData.mimeType = "image/jpeg";
  return out;
};

/** Loose PBR textures in assets-src/mixamo/textures, matched to materials by name prefix. */
let looseFiles: string[] = [];
const texLoader = new THREE.TextureLoader();
const loose = async (material: string, kinds: RegExp): Promise<THREE.Texture | null> => {
  const base = material.replace(/\.\d+$/, "").toLowerCase();
  const f = looseFiles.find((n) => n.toLowerCase().startsWith(base) && kinds.test(n));
  if (!f) return null;
  const t = await texLoader.loadAsync(`/__assets/mixamo/textures/${encodeURIComponent(f)}`);
  t.flipY = true; // FBX UV convention (GLTFExporter flips the image on export)
  t.userData.mimeType = /\.png$/i.test(f) && /eyelash/i.test(f) ? "image/png" : "image/jpeg";
  return t;
};

/** Fill missing maps from loose texture files (FBX files often reference textures by absolute path). */
const applyLoose = async (std: THREE.MeshStandardMaterial) => {
  if (!looseFiles.length) return;
  const map = std.map ?? (await loose(std.name, /base_?colou?r|albedo|diffuse/i));
  if (map) {
    map.colorSpace = THREE.SRGBColorSpace;
    std.map = map;
    std.color.set(0xffffff);
  }
  std.normalMap ??= await loose(std.name, /normal/i);
  const rough = await loose(std.name, /rough/i);
  if (rough) {
    std.roughnessMap = rough;
    std.roughness = 1;
  }
  const metal = await loose(std.name, /metal/i);
  if (metal) {
    std.metalnessMap = metal;
    std.metalness = 1;
  }
  if (/eyelash/i.test(std.name)) {
    std.alphaTest = 0.5;
    if (std.map) std.alphaMap = null;
  }
};

const toStandard = (m: THREE.Material): THREE.MeshStandardMaterial => {
  const src = m as THREE.MeshPhongMaterial;
  const std = new THREE.MeshStandardMaterial({
    name: src.name,
    color: src.map ? 0xffffff : (src.color ?? new THREE.Color(0x808080)),
    map: src.map ?? null,
    normalMap: src.normalMap ?? null,
    roughness: 0.8,
    metalness: 0,
    side: THREE.FrontSide,
  });
  // Cut-outs (hair cards, straps) use alpha test: no blending, stays in the depth pre-pass.
  if (src.alphaMap || src.transparent || src.opacity < 1) {
    std.alphaMap = src.alphaMap ?? null;
    std.alphaTest = 0.5;
  }
  if (src.specularMap) {
    const r = invertTexture(src.specularMap);
    if (r) {
      std.roughnessMap = r;
      std.roughness = 1;
    }
  }
  if (src.emissiveMap) {
    std.emissiveMap = src.emissiveMap;
    std.emissive = new THREE.Color(0xffffff);
  }
  for (const t of [std.map, std.normalMap]) if (t) t.userData.mimeType = std.alphaTest > 0 && t === std.map ? "image/png" : "image/jpeg";
  if (std.map) std.map.colorSpace = THREE.SRGBColorSpace;
  return std;
};

/** Remove root drift (start→end) from the hips XZ, keeping sway and height. */
const detrendHips = (clip: THREE.AnimationClip) => {
  const tr = clip.tracks.find((t) => /hips\.position$/i.test(t.name));
  if (!tr) return;
  const v = tr.values;
  const n = tr.times.length;
  if (n < 2) return;
  const x0 = v[0],
    z0 = v[2],
    x1 = v[(n - 1) * 3],
    z1 = v[(n - 1) * 3 + 2];
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1);
    v[i * 3] -= (x1 - x0) * f;
    v[i * 3 + 2] -= (z1 - z0) * f;
  }
};

const post = async (name: string, body: BodyInit) => {
  const r = await fetch(`/__assets/models/${name}`, { method: "POST", body });
  if (!r.ok) throw new Error(`save ${name}: ${r.status}`);
  return ((await r.json()) as { bytes: number }).bytes;
};

const exportGlb = (root: THREE.Object3D, animations: THREE.AnimationClip[], maxTextureSize = 1024) =>
  new GLTFExporter().parseAsync(root, { binary: true, animations, onlyVisible: false, maxTextureSize }) as Promise<ArrayBuffer>;

/**
 * three's FBXLoader decides where the node list ends from the file size and a fixed
 * footer length; Mixamo's FBX 7.7 files sometimes have a footer one byte longer and the
 * loader then parses the footer as a node. Trimming a byte or two from the end fixes it.
 */
const loadFbx = async (loader: FBXLoader, name: string): Promise<THREE.Group> => {
  const buf = await (await fetch(`/__assets/mixamo/${encodeURIComponent(name)}`)).arrayBuffer();
  let err: unknown;
  for (let trim = 0; trim <= 16; trim++) {
    try {
      return loader.parse(trim ? buf.slice(0, buf.byteLength - trim) : buf, "/__assets/mixamo/");
    } catch (e) {
      err = e;
    }
  }
  throw err;
};

/**
 * `clipsOnly`: rebuild only `operator-anims.glb` and the clip entries of `operators.json` (anims, frame, speeds, phases,
 * clips); the characters already listed there (e.g. the operator built by convertCharacterGlb) are kept as they are.
 */
export const convertOperators = async (opt: { clipsOnly?: boolean } = {}): Promise<Report> => {
  const list = (await (await fetch("/__assets/mixamo")).json()) as { files: { name: string; size: number }[] };
  looseFiles = ((await (await fetch("/__assets/mixamo/textures")).json()) as { files: string[] }).files;
  if (!list.files.length) throw new Error("No .fbx files in assets-src/mixamo");
  const loader = new FBXLoader();
  const report: Report = { characters: [], clips: {}, skipped: [], missing: [], animBytes: 0 };
  const chars: { file: string; obj: THREE.Group }[] = [];
  const clips = new Map<ClipKey, THREE.AnimationClip>();
  let animRoot: THREE.Group | null = null;

  for (const f of list.files) {
    log(`loading ${f.name} (${(f.size / 1048576).toFixed(1)} MB)`);
    const obj = await loadFbx(loader, f.name);
    const role = roleOf(f.name);
    const skin = hasSkin(obj);
    if (!role && skin > 0) {
      chars.push({ file: f.name, obj });
      continue;
    }
    if (!role) {
      report.skipped.push(`${f.name} (no role)`);
      continue;
    }
    const clip = [...obj.animations].sort((a, b) => b.duration - a.duration)[0];
    if (!clip) {
      report.skipped.push(`${f.name} (no animation)`);
      continue;
    }
    if (clips.has(role)) {
      report.skipped.push(`${f.name} (duplicate ${role})`);
      continue;
    }
    clip.name = role;
    // Only the hips may translate: other bones' position keys are in the source rig's
    // units and would stretch a rig exported at a different scale (e.g. from Blender).
    clip.tracks = clip.tracks.filter((t) => !/\.scale$/.test(t.name) && (!/\.position$/.test(t.name) || /hips\.position$/i.test(t.name)));
    if (role !== "death") detrendHips(clip);
    clip.optimize();
    clips.set(role, clip);
    report.clips[role] = { file: f.name, duration: +clip.duration.toFixed(3) };
    if (!animRoot && !skin) animRoot = obj;
    if (!chars.length && skin && !animRoot) chars.push({ file: f.name, obj }); // skinned animation as fallback character
  }
  if (!chars.length && !opt.clipsOnly) throw new Error("No character FBX (download one character With Skin, T-pose)");
  animRoot ??= chars[0]?.obj ?? null;
  if (!animRoot) throw new Error("No skeleton to export the clips with");
  const need: ClipKey[] = ["idle", "aimIdle", "runF", "runB", "runL", "runR", "jumpLoop", "reload", "death"];
  report.missing = ALL_KEYS.filter((k) => !clips.has(k));
  for (const k of need) if (!clips.has(k)) log(`warning: no "${k}" clip — the game falls back to the nearest one`);

  // Shared clip file: the rest skeleton plus every clip.
  const animHips = findBone(animRoot, "Hips");
  animRoot.updateMatrixWorld(true);
  const animFrame = hipsFrame(animHips);
  const animExport = new THREE.Group();
  animExport.name = "operator-anims";
  const skel = animHips ? animHips.clone(true) : animRoot.clone(true);
  skel.traverse((c) => {
    for (const ch of [...c.children]) if ((ch as THREE.Mesh).isMesh) c.remove(ch);
  });
  animExport.add(skel);
  // Authored ground speed of every directional locomotion clip (hip-heights per second).
  const speeds: Record<string, number> = {};
  const phases: Record<string, number> = {};
  if (animFrame && animFrame.height > 0) {
    const probe = animRoot.clone(true);
    for (const [k, c] of clips) {
      const m = /^(walk|run|sprint|crouch)(F|B|L|R|FL|FR|BL|BR)$/.exec(k);
      if (!m) continue;
      const g = measureGait(probe, c, m[2] as Dir, animFrame.height);
      speeds[k] = +g.speed.toFixed(4);
      phases[k] = +g.phase.toFixed(4);
      log(`  ${k}: ${(g.speed * 0.9348).toFixed(2)} m/s @ 0.93 m hips, anchor ${g.phase.toFixed(2)}`);
    }
  }
  const animBuf = await exportGlb(animExport, [...clips.values()]);
  report.animBytes = await post("operator-anims.glb", new Blob([animBuf]));
  log(`operator-anims.glb: ${clips.size} clips, ${(report.animBytes / 1048576).toFixed(2)} MB`);

  const manifest = {
    version: 1,
    anims: "operator-anims.glb",
    animHipsY: animHips?.position.y ?? 0,
    animFrame,
    speeds,
    phases,
    clips: Object.fromEntries([...clips].map(([k, c]) => [k, c.duration])),
    characters: [] as { file: string; lod?: string; name: string; hipsY: number; frame: HipsFrame | null }[],
  };

  if (opt.clipsOnly) {
    // Keep the shipped characters (and any extra fields such as fistFingers) exactly as they are.
    const old = (await (await fetch(`/models/operators.json?t=${Date.now()}`)).json()) as typeof manifest;
    const merged = { ...old, ...manifest, characters: old.characters };
    await post("operators.json", JSON.stringify(merged, null, 2));
    log(`operators.json written (clips only, ${merged.characters.length} characters kept)`);
    if (report.skipped.length) log(`skipped: ${report.skipped.join(", ")}`);
    return report;
  }

  for (const { file, obj } of chars) {
    obj.animations = [];
    const props: THREE.Object3D[] = [];
    obj.traverse((c) => {
      if ((c as THREE.Mesh).isMesh && !(c as THREE.SkinnedMesh).isSkinnedMesh) props.push(c);
    });
    for (const c of props) c.removeFromParent();
    if (props.length) log(`removed ${props.length} unskinned prop meshes (held weapon etc.)`);
    obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj, true);
    const h = box.max.y - box.min.y;
    const s = TARGET_HEIGHT / h;
    obj.scale.multiplyScalar(s);
    obj.position.set(-((box.min.x + box.max.x) / 2) * s, -box.min.y * s, -((box.min.z + box.max.z) / 2) * s);
    let triangles = 0,
      meshes = 0,
      bones = 0;
    const mats = new Map<THREE.Material, THREE.MeshStandardMaterial>();
    const meshList: THREE.Mesh[] = [];
    obj.traverse((c) => {
      if ((c as THREE.Mesh).isMesh) meshList.push(c as THREE.Mesh);
    });
    obj.traverse((c) => {
      if ((c as THREE.Bone).isBone) bones++;
      const mesh = c as THREE.Mesh;
      if (!mesh.isMesh) return;
      meshes++;
      const idx = mesh.geometry.index;
      triangles += (idx ? idx.count : mesh.geometry.getAttribute("position").count) / 3;
      const conv = (m: THREE.Material) => {
        let out = mats.get(m);
        if (!out) mats.set(m, (out = toStandard(m)));
        return out;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(conv) : conv(mesh.material);
      mesh.castShadow = mesh.receiveShadow = true;
    });
    for (const std of new Set(mats.values())) await applyLoose(std);
    // One draw per material: FBX material groups are often interleaved, which glTF
    // exports as many primitives (8 skinned draws instead of 2). Sort the triangles
    // by material, and drop eyelashes (hidden under masks, alpha-tested, not worth a draw).
    for (const mesh of meshList) {
      const g = mesh.geometry;
      const mlist = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      if (g.groups.length < 2) continue;
      if (!g.index) g.setIndex(Array.from({ length: g.getAttribute("position").count }, (_, i) => i)); // FBXLoader output is non-indexed
      const src = g.index!.array;
      const keep = mlist.map((m) => !/eyelash/i.test(m.name));
      const byMat = mlist.map(() => [] as number[]);
      for (const gr of g.groups) {
        const mi = gr.materialIndex ?? 0;
        if (!keep[mi]) continue;
        for (let i = gr.start; i < gr.start + gr.count; i++) byMat[mi].push(src[i]);
      }
      const out: number[] = [];
      const mats2: THREE.Material[] = [];
      g.clearGroups();
      byMat.forEach((tris, mi) => {
        if (!tris.length) return;
        g.addGroup(out.length, tris.length, mats2.length);
        mats2.push(mlist[mi]);
        for (const v of tris) out.push(v);
      });
      g.setIndex(out);
      mesh.material = mats2.length === 1 ? mats2[0] : mats2;
      log(`${mesh.name}: ${mats2.length} material groups, ${out.length / 3} triangles`);
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh && out.length / 3 > TARGET_TRIANGLES * 1.1) {
        const before = out.length / 3;
        const simple = await simplifySkinned(mesh, TARGET_TRIANGLES);
        mesh.geometry.dispose();
        mesh.geometry = simple;
        log(`${mesh.name}: simplified ${before} → ${simple.index!.count / 3} triangles, ${simple.getAttribute("position").count} vertices`);
      }
    }
    void meshList;
    const root = new THREE.Group();
    root.name = "operator";
    root.add(obj);
    const slug = file
      .replace(/\.fbx$/i, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 32);
    const out = `operator-${slug || "char"}.glb`;
    const buf = await exportGlb(root, []);
    const bytes = await post(out, new Blob([buf]));
    const hips = findBone(obj, "Hips");
    root.updateMatrixWorld(true);
    const frame = hipsFrame(hips);
    // Match LOD from the same skeleton: simplified further, normal/metal maps dropped, 512 px textures.
    for (const mesh of meshList) {
      if (!(mesh as THREE.SkinnedMesh).isSkinnedMesh) continue;
      const lodGeo = await simplifySkinned(mesh, MATCH_TRIANGLES);
      mesh.geometry.dispose();
      mesh.geometry = lodGeo;
      const lite = (m: THREE.Material) => {
        const c = (m as THREE.MeshStandardMaterial).clone();
        c.normalMap = null;
        c.metalnessMap = null;
        c.metalness = 0;
        return c;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(lite) : lite(mesh.material);
      log(`${mesh.name}: match LOD ${lodGeo.index!.count / 3} triangles`);
    }
    const lodOut = out.replace(/\.glb$/, "-lod.glb");
    const lodBytes = await post(lodOut, new Blob([await exportGlb(root, [], 512)]));
    log(`${lodOut}: ${(lodBytes / 1048576).toFixed(2)} MB`);
    manifest.characters.push({ file: out, lod: lodOut, name: file.replace(/\.fbx$/i, ""), hipsY: hips?.position.y ?? manifest.animHipsY, frame });
    report.characters.push({ file, out, triangles: Math.round(triangles), meshes, materials: mats.size, bones, bytes });
    log(`${out}: ${Math.round(triangles)} tris, ${meshes} meshes, ${mats.size} materials, ${bones} bones, ${(bytes / 1048576).toFixed(2)} MB (scale ${s.toFixed(4)})`);
  }
  await post("operators.json", JSON.stringify(manifest, null, 2));
  log(`operators.json written (${manifest.characters.length} characters)`);
  if (report.skipped.length) log(`skipped: ${report.skipped.join(", ")}`);
  return report;
};

/**
 * A Mixamo-rigged character that ships as a glTF (Sketchfab "GLB" download, e.g. in
 * `assets-src/sketchfab/`) instead of an FBX. Only the character files and its entry in
 * `operators.json` are rewritten: the clip file and the measured gait speeds stay.
 *
 *   full model  (lobby, posed hero): every triangle, 2K colour + normal, 1K occlusion/rough/metal
 *   match LOD   (-lod.glb):          `lodTriangles` over all skinned meshes, 1K colour + normal, 512 px roughness
 *
 * Bone names `mixamorig:Hips_63` (Sketchfab appends a node id) become `mixamorigHips`, the
 * names Mixamo's clips and `RiggedAvatar.findBone` use.
 */
export interface GlbCharacterOptions {
  source?: string;
  name?: string;
  fullColor?: number;
  fullNormal?: number;
  fullOrm?: number;
  lodColor?: number;
  lodNormal?: number;
  lodRough?: number;
  lodTriangles?: number;
  /** Fraction of the LOD triangle budget given to each skinned mesh, in file order (default: by triangle count). */
  lodShare?: number[];
  /** Per skinned mesh: let the simplifier collapse across UV seams (smoother counts, texture swim on faces). */
  lodPermissive?: boolean[];
  /** Per skinned mesh: UV error weight (higher = less texture swim, fewer triangles removed). */
  lodUvWeight?: number[];
  /** Drop triangles buried under another layer before simplifying (default on), and how deep (m) counts as buried. */
  lodPrune?: boolean;
  lodPruneDist?: number;
}

const resizedTexture = (t: THREE.Texture, size: number, mime: string, grey = false): THREE.Texture => {
  const img = t.image as CanvasImageSource & { width: number; height: number };
  const s = Math.min(size, img.width);
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const g = c.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(img, 0, 0, s, s);
  if (grey) {
    // Roughness only (green channel of an occlusion/roughness/metal map) as a grey map.
    const d = g.getImageData(0, 0, s, s);
    for (let i = 0; i < d.data.length; i += 4) d.data[i] = d.data[i + 2] = d.data[i + 1];
    g.putImageData(d, 0, 0);
  }
  const out = new THREE.CanvasTexture(c);
  out.flipY = t.flipY;
  out.wrapS = t.wrapS;
  out.wrapT = t.wrapT;
  out.colorSpace = t.colorSpace;
  out.userData.mimeType = mime;
  return out;
};

export const convertCharacterGlb = async (opt: GlbCharacterOptions = {}) => {
  const source = opt.source ?? "sketchfab/swat_operator_4k_remaster.glb";
  const name = opt.name ?? "character";
  const lodBudget = opt.lodTriangles ?? 8000;
  log(`loading ${source}`);
  const gltf = await new GLTFLoader().loadAsync(`/__assets/${source}`);
  const obj = gltf.scene;
  obj.traverse((o) => {
    if (/^mixamorig/.test(o.name)) o.name = o.name.replace(/_\d+$/, "");
  });
  // Held weapon and other unskinned props, hidden eyelash cards.
  const drop: THREE.Object3D[] = [];
  obj.traverse((c) => {
    const m = c as THREE.Mesh;
    if (!m.isMesh) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    if (!(m as THREE.SkinnedMesh).isSkinnedMesh || mats.every((x) => /eyelash/i.test(x.name))) drop.push(c);
  });
  for (const c of drop) c.removeFromParent();
  log(`removed ${drop.length} prop / eyelash meshes`);
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj, true);
  const s = TARGET_HEIGHT / (box.max.y - box.min.y);
  obj.scale.multiplyScalar(s);
  obj.updateMatrixWorld(true);
  const hips0 = findBone(obj, "Hips")!;
  const hp = hips0.getWorldPosition(new THREE.Vector3());
  // Feet on y = 0, the hips centred on the origin (the held pose shifts the bounding box forward).
  obj.position.set(-hp.x, -box.min.y * s, -hp.z);
  obj.updateMatrixWorld(true);
  const meshes: THREE.SkinnedMesh[] = [];
  obj.traverse((c) => {
    if ((c as THREE.SkinnedMesh).isSkinnedMesh) meshes.push(c as THREE.SkinnedMesh);
  });
  const triCount = (m: THREE.Mesh) => (m.geometry.index ? m.geometry.index.count : m.geometry.getAttribute("position").count) / 3;
  const total = meshes.reduce((n, m) => n + triCount(m), 0);
  log(`${meshes.length} skinned meshes, ${Math.round(total)} triangles, scale ${s.toFixed(4)}`);

  const buildMaterial = (src: THREE.MeshStandardMaterial, lod: boolean): THREE.MeshStandardMaterial => {
    const m = new THREE.MeshStandardMaterial({ name: src.name.replace(/\.\d+$/, ""), side: THREE.FrontSide, roughness: 1, metalness: 0 });
    if (src.map) m.map = resizedTexture(src.map, lod ? (opt.lodColor ?? 1024) : (opt.fullColor ?? 2048), "image/jpeg");
    if (src.normalMap) {
      m.normalMap = resizedTexture(src.normalMap, lod ? (opt.lodNormal ?? 1024) : (opt.fullNormal ?? 2048), "image/jpeg");
      m.normalScale.copy(src.normalScale);
    }
    if (src.roughnessMap) {
      if (lod) {
        m.roughnessMap = resizedTexture(src.roughnessMap, opt.lodRough ?? 512, "image/jpeg", true);
      } else {
        // One occlusion (R) / roughness (G) / metal (B) map.
        const orm = resizedTexture(src.roughnessMap, opt.fullOrm ?? 1024, "image/jpeg");
        m.roughnessMap = m.metalnessMap = orm;
        m.metalness = 1;
        if (src.aoMap) m.aoMap = orm;
      }
    } else m.roughness = src.roughness;
    if (!lod && src.emissiveMap) {
      m.emissiveMap = resizedTexture(src.emissiveMap, 512, "image/png");
      m.emissive.set(0xffffff);
      m.emissiveIntensity = 1;
    }
    return m;
  };
  const sources = new Map<THREE.SkinnedMesh, THREE.MeshStandardMaterial>();
  for (const m of meshes) sources.set(m, (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial);

  const root = new THREE.Group();
  root.name = "operator";
  root.add(obj);
  for (const m of meshes) {
    m.material = buildMaterial(sources.get(m)!, false);
    m.castShadow = m.receiveShadow = true;
  }
  const out = `operator-${name}.glb`;
  const fullBytes = await post(out, new Blob([await exportGlb(root, [], 2048)]));
  log(`${out}: ${(fullBytes / 1048576).toFixed(2)} MB`);
  obj.updateMatrixWorld(true);
  const hips = findBone(obj, "Hips");
  const frame = hipsFrame(hips);
  const hipsY = hips?.position.y ?? 0;

  // Match LOD: same skeleton, same UVs, so the full model's normal map still fits the simplified mesh.
  const counts = meshes.map(triCount);
  // Body (uniform, gloves, boots) and head gear get half each: the head gear is 76 % of the source triangles but mostly buried detail.
  const shares = opt.lodShare ?? (meshes.length === 2 ? [0.5, 0.5] : counts.map((c) => c / total));
  let lodTotal = 0;
  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i];
    if (opt.lodPrune ?? true) log(`${m.name}: ${pruneHidden(m, opt.lodPruneDist ?? 0.04)} buried triangles dropped`);
    const geo = await simplifySkinned(m, Math.round(lodBudget * shares[i]), false, opt.lodPermissive?.[i] ?? i === 0, opt.lodUvWeight?.[i] ?? (i === 0 ? 6 : 40));
    m.geometry.dispose();
    m.geometry = geo;
    m.material = buildMaterial(sources.get(m)!, true);
    lodTotal += geo.index!.count / 3;
    log(`${m.name}: LOD ${geo.index!.count / 3} triangles, ${geo.getAttribute("position").count} vertices`);
  }
  const lodOut = out.replace(/\.glb$/, "-lod.glb");
  const lodBytes = await post(lodOut, new Blob([await exportGlb(root, [], Math.max(opt.lodColor ?? 1024, opt.lodNormal ?? 1024))]));
  log(`${lodOut}: ${(lodBytes / 1048576).toFixed(2)} MB, ${Math.round(lodTotal)} triangles`);

  const manifest = (await (await fetch(`/models/operators.json?${Date.now()}`, { cache: "no-store" })).json()) as {
    characters: { file: string; lod?: string; name: string; hipsY: number; frame: HipsFrame | null }[];
  };
  manifest.characters = [{ file: out, lod: lodOut, name, hipsY, frame }];
  await post("operators.json", JSON.stringify(manifest, null, 2));
  log(`operators.json updated: ${name}, hips ${frame?.height.toFixed(4)} m, parent scale ${frame?.parentScale.toFixed(4)}`);
  return { full: Math.round(total), lod: Math.round(lodTotal), fullBytes, lodBytes, hips: frame };
};

declare global {
  interface Window {
    convertOperators?: typeof convertOperators;
    convertCharacterGlb?: typeof convertCharacterGlb;
  }
}
window.convertOperators = convertOperators;
window.convertCharacterGlb = convertCharacterGlb;

const btn = document.getElementById("convert") as HTMLButtonElement | null;
btn?.addEventListener("click", async () => {
  btn.disabled = true;
  try {
    const r = await convertOperators();
    log(JSON.stringify(r, null, 2));
  } catch (e) {
    log(`ERROR: ${(e as Error).message}`);
  } finally {
    btn.disabled = false;
  }
});
fetch("/__assets/mixamo")
  .then((r) => r.json())
  .then((l: { files: { name: string; size: number }[] }) => {
    log(l.files.length ? `Found ${l.files.length} FBX files:` : "No FBX files in assets-src/mixamo yet.");
    for (const f of l.files) log(`  ${f.name}  →  ${roleOf(f.name) ?? "character?"}`);
  });
