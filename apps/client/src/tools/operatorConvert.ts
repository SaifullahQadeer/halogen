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
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { MeshoptSimplifier } from "meshoptimizer";

export type ClipKey =
  | "idle"
  | "walk"
  | "walkBack"
  | "strafeL"
  | "strafeR"
  | "run"
  | "sprint"
  | "crouchIdle"
  | "crouchWalk"
  | "jump"
  | "fire"
  | "reload"
  | "death";

/** Filename → clip role (first match wins, so specific rules come first). */
const RULES: [ClipKey, RegExp][] = [
  ["death", /death|dying|\bdie/],
  ["reload", /reload/],
  ["fire", /fir(e|ing)|shoot/],
  ["jump", /jump/],
  ["crouchWalk", /crouch.*(walk|move)|(walk|move).*crouch/],
  ["crouchIdle", /crouch/],
  ["sprint", /sprint/],
  ["strafeL", /(strafe|walk|run|jog).*left|left.*(strafe|walk|run)/],
  ["strafeR", /(strafe|walk|run|jog).*right|right.*(strafe|walk|run)/],
  ["walkBack", /back/],
  ["run", /\brun|jog/],
  ["walk", /walk/],
  ["idle", /idle/],
];

const roleOf = (file: string): ClipKey | null => {
  const n = file.toLowerCase().replace(/\.fbx$/, "").replace(/[_\-.]+/g, " ");
  for (const [k, re] of RULES) if (re.test(n)) return k;
  return null;
};

const TARGET_HEIGHT = 1.8;
/** Triangle budget per character: 8 skinned operators × 3 passes must fit an Intel HD 630. */
const TARGET_TRIANGLES = 16000;
/** In-match LOD: 8 skinned operators × 2 passes on an iGPU. The lobby keeps the full model. */
const MATCH_TRIANGLES = 6000;

/**
 * Weld duplicate vertices, then simplify each material group with meshoptimizer
 * (attribute-aware: normals and UVs keep seams and silhouettes). Simplification
 * only removes vertices, so skin indices/weights stay valid. Returns the result.
 */
const simplifySkinned = async (mesh: THREE.Mesh, budget: number): Promise<THREE.BufferGeometry> => {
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
  const attrs = new Float32Array(n * 5);
  for (let i = 0; i < n; i++) {
    positions[i * 3] = pos.getX(i);
    positions[i * 3 + 1] = pos.getY(i);
    positions[i * 3 + 2] = pos.getZ(i);
    attrs[i * 5] = nrm ? nrm.getX(i) : 0;
    attrs[i * 5 + 1] = nrm ? nrm.getY(i) : 0;
    attrs[i * 5 + 2] = nrm ? nrm.getZ(i) : 0;
    attrs[i * 5 + 3] = uv ? uv.getX(i) : 0;
    attrs[i * 5 + 4] = uv ? uv.getY(i) : 0;
  }
  const index = g.index!.array;
  const total = index.length / 3;
  const ratio = Math.min(1, budget / total);
  const out: number[] = [];
  const outGroups: { start: number; count: number; materialIndex: number }[] = [];
  for (const gr of groups.length ? groups : [{ start: 0, count: index.length, materialIndex: 0 }]) {
    const tri = new Uint32Array(index.slice(gr.start, gr.start + gr.count));
    const target = Math.max(3, Math.floor((tri.length * ratio) / 3) * 3);
    const [res] = MeshoptSimplifier.simplifyWithAttributes(tri, positions, 3, attrs, 5, [0.5, 0.5, 0.5, 1, 1], null, target, 0.03);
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

export const convertOperators = async (): Promise<Report> => {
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
    const obj = await loader.loadAsync(`/__assets/mixamo/${encodeURIComponent(f.name)}`);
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
  if (!chars.length) throw new Error("No character FBX (download one character With Skin, T-pose)");
  animRoot ??= chars[0].obj;
  const need: ClipKey[] = ["idle", "walk", "run", "jump", "reload", "death"];
  report.missing = (RULES.map((r) => r[0]) as ClipKey[]).filter((k) => !clips.has(k));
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
  const animBuf = await exportGlb(animExport, [...clips.values()]);
  report.animBytes = await post("operator-anims.glb", new Blob([animBuf]));
  log(`operator-anims.glb: ${clips.size} clips, ${(report.animBytes / 1048576).toFixed(2)} MB`);

  const manifest = {
    version: 1,
    anims: "operator-anims.glb",
    animHipsY: animHips?.position.y ?? 0,
    animFrame,
    clips: Object.fromEntries([...clips].map(([k, c]) => [k, c.duration])),
    characters: [] as { file: string; lod?: string; name: string; hipsY: number; frame: HipsFrame | null }[],
  };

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

declare global {
  interface Window {
    convertOperators?: typeof convertOperators;
  }
}
window.convertOperators = convertOperators;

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
