import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { MeshoptSimplifier } from "meshoptimizer";
import type { WeaponId } from "@halogen/shared";
import { GUN_ASSETS, type GunAsset, type GunPart } from "../render/GunAssets";

/**
 * Gun converter + calibration viewer (dev only, /tools/guns.html). See GunAssets.ts.
 * `gunPreview(id)` draws side and top orthographic views of the converted gun
 * on a 1 cm grid with the spec points marked (grip R, support L, muzzle M,
 * eject E, sight line), so the spec can be measured and checked.
 */
const log = (s: string) => ((document.getElementById("log") as HTMLElement).textContent += s + "\n");

interface Piece {
  part: GunPart;
  geo: THREE.BufferGeometry;
  material: THREE.Material;
}

/** Skinned source (a game viewmodel rig): bake the node pose into the vertices so it can be used as a static mesh. */
const bakeSkin = (sm: THREE.SkinnedMesh, g: THREE.BufferGeometry) => {
  sm.skeleton.update();
  const bones = sm.skeleton.boneMatrices!;
  const si = g.getAttribute("skinIndex");
  const sw = g.getAttribute("skinWeight");
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  const nor = g.getAttribute("normal") as THREE.BufferAttribute | undefined;
  const bone = new THREE.Matrix4();
  const acc = new THREE.Matrix4();
  const full = new THREE.Matrix4();
  const nm = new THREE.Matrix3();
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    acc.elements.fill(0);
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k);
      if (w === 0) continue;
      bone.fromArray(bones, si.getComponent(i, k) * 16);
      for (let e = 0; e < 16; e++) acc.elements[e] += bone.elements[e] * w;
    }
    full.copy(sm.bindMatrixInverse).multiply(acc).multiply(sm.bindMatrix);
    v.fromBufferAttribute(pos, i).applyMatrix4(full);
    pos.setXYZ(i, v.x, v.y, v.z);
    if (nor) {
      nm.getNormalMatrix(full);
      v.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize();
      nor.setXYZ(i, v.x, v.y, v.z);
    }
  }
};

/** Load a source and bake every kept node into weapon space. */
const place = async (a: GunAsset): Promise<Piece[]> => {
  const gltf = await new GLTFLoader().loadAsync(`/__assets/${a.src}`);
  gltf.scene.updateMatrixWorld(true);
  const xf = new THREE.Matrix4().compose(new THREE.Vector3(), new THREE.Quaternion().setFromEuler(new THREE.Euler(...a.rotation)), new THREE.Vector3(a.scale, a.scale, a.scale));
  const out: Piece[] = [];
  for (const [name, part] of Object.entries(a.parts)) {
    const node = gltf.scene.getObjectByName(name);
    if (!node) {
      log(`  missing node ${name}`);
      continue;
    }
    const off = a.nodeOffset?.[name] ?? [0, 0, 0];
    node.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const g = m.geometry.clone();
      if ((m as THREE.SkinnedMesh).isSkinnedMesh) bakeSkin(m as THREE.SkinnedMesh, g);
      for (const k of Object.keys(g.attributes)) if (!["position", "normal", "uv"].includes(k)) g.deleteAttribute(k);
      const world = m.matrixWorld.clone();
      world.premultiply(new THREE.Matrix4().makeTranslation(off[0] - a.pivot[0], off[1] - a.pivot[1], off[2] - a.pivot[2]));
      world.premultiply(xf);
      g.applyMatrix4(world);
      if (!g.index) g.setIndex([...Array(g.getAttribute("position").count).keys()]);
      // Baked-in parts: move the triangles whose centre lies in a split box to that part.
      const splits = (a.split ?? []).filter((s) => s.node === name || s.node === m.name);
      if (splits.length) {
        const pos = g.getAttribute("position");
        const idx = g.index!.array;
        const keep: number[] = [];
        const moved = new Map<GunPart, number[]>();
        const c = new THREE.Vector3();
        for (let t = 0; t < idx.length; t += 3) {
          c.set(0, 0, 0);
          for (let k = 0; k < 3; k++) c.add(new THREE.Vector3().fromBufferAttribute(pos, idx[t + k]));
          c.multiplyScalar(1 / 3);
          const s = splits.find(
            (s) =>
              c.x >= s.min[0] && c.x <= s.max[0] && c.y >= s.min[1] && c.y <= s.max[1] && c.z >= s.min[2] && c.z <= s.max[2] && (!s.ring || (Math.hypot(c.x, c.y - s.ring.y) >= s.ring.r && Math.hypot(c.x, c.y - s.ring.y) <= s.ring.R)),
          );
          if (s?.part === "drop") continue;
          const list = s ? (moved.get(s.part as GunPart) ?? moved.set(s.part as GunPart, []).get(s.part as GunPart)!) : keep;
          list.push(idx[t], idx[t + 1], idx[t + 2]);
        }
        for (const [p, list] of moved) {
          const sub = g.clone();
          sub.setIndex(list);
          out.push({ part: p, geo: sub, material: m.material as THREE.Material });
          log(`  ${name}: ${list.length / 3} triangles → ${p}`);
        }
        g.setIndex(keep);
      }
      out.push({ part, geo: g, material: m.material as THREE.Material });
    });
  }
  return out;
};

const tris = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute("position").count) / 3;

/** Simplify keeping normals and UVs (seams survive). */
const simplify = (src: THREE.BufferGeometry, ratio: number, maxError = 0.01): THREE.BufferGeometry => {
  if (ratio >= 0.98) return src;
  const g = src.index ? src : (src.setIndex([...Array(src.getAttribute("position").count).keys()]), src);
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  const nor = g.getAttribute("normal") as THREE.BufferAttribute;
  const uv = g.getAttribute("uv") as THREE.BufferAttribute | undefined;
  const n = pos.count;
  const positions = new Float32Array(n * 3);
  const attrs = new Float32Array(n * 5);
  for (let i = 0; i < n; i++) {
    positions.set([pos.getX(i), pos.getY(i), pos.getZ(i)], i * 3);
    attrs.set([nor.getX(i), nor.getY(i), nor.getZ(i), uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0], i * 5);
  }
  const idx = new Uint32Array(g.index!.array);
  const target = Math.max(36, Math.floor((idx.length / 3) * ratio) * 3);
  const [res] = MeshoptSimplifier.simplifyWithAttributes(idx, positions, 3, attrs, 5, [0.5, 0.5, 0.5, 1.5, 1.5], null, target, maxError);
  const [remap, unique] = MeshoptSimplifier.compactMesh(res);
  const out = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(g.attributes)) {
    const src = a as THREE.BufferAttribute;
    const dst = new Float32Array(unique * src.itemSize);
    for (let i = 0; i < n; i++) {
      const r = remap[i];
      if (r === 0xffffffff) continue;
      for (let c = 0; c < src.itemSize; c++) dst[r * src.itemSize + c] = src.array[i * src.itemSize + c];
    }
    out.setAttribute(name, new THREE.BufferAttribute(dst, src.itemSize));
  }
  out.setIndex(new THREE.BufferAttribute(res, 1));
  return out;
};

/** Merge pieces per (key, material); key = part (first person) or "lod". */
const assemble = (pieces: Piece[], budget: number, byPart: boolean, pivots?: GunAsset["partPivot"]): THREE.Group => {
  const total = pieces.reduce((s, p) => s + tris(p.geo), 0);
  const ratio = Math.min(1, budget / total);
  const groups = new Map<string, { part: string; material: THREE.Material; geos: THREE.BufferGeometry[] }>();
  for (const p of pieces) {
    const part = byPart ? p.part : "lod";
    const key = `${part}|${p.material.uuid}`;
    if (!groups.has(key)) groups.set(key, { part, material: p.material, geos: [] });
    groups.get(key)!.geos.push(simplify(p.geo.index ? p.geo : p.geo, ratio));
  }
  const root = new THREE.Group();
  const holders = new Map<string, THREE.Group>();
  for (const { part, material, geos } of groups.values()) {
    const merged = mergeGeometries(geos.map((g) => (g.index ? g : g)), false)!;
    let h = holders.get(part);
    if (!h) {
      h = new THREE.Group();
      h.name = part;
      holders.set(part, h);
      root.add(h);
    }
    // Animated parts turn about their own pivot: the holder sits there, the mesh is offset back.
    const pv = byPart ? pivots?.[part as GunPart] : undefined;
    if (pv) {
      h.position.set(...pv);
      merged.translate(-pv[0], -pv[1], -pv[2]);
    }
    const mesh = new THREE.Mesh(merged, material);
    mesh.name = `${part}:${(material as THREE.MeshStandardMaterial).name || "mat"}`;
    h.add(mesh);
  }
  return root;
};

/** Pixels of a texture image (cached), for sampling albedo into vertex colours. */
const pixelCache = new Map<THREE.Texture, { data: Uint8ClampedArray; w: number; h: number }>();
const pixels = (t: THREE.Texture) => {
  let p = pixelCache.get(t);
  if (!p) {
    const w = 256,
      h = 256;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(t.image as CanvasImageSource, 0, 0, w, h);
    pixelCache.set(t, (p = { data: ctx.getImageData(0, 0, w, h).data, w, h }));
  }
  return p;
};

/**
 * Third-person model: one untextured mesh. Each vertex takes its material's
 * albedo sampled at its UV (linear colour), so the wood, steel and polymer
 * read at a distance; the client draws it with the operators' surface
 * material (one draw call, death dissolve, baked AO).
 */
const buildLod = (pieces: Piece[], budget: number): THREE.Group => {
  const total = pieces.reduce((s, p) => s + tris(p.geo), 0);
  const ratio = Math.min(1, budget / total);
  const geos: THREE.BufferGeometry[] = [];
  const col = new THREE.Color();
  for (const p of pieces) {
    // Seen from metres away: a looser error bound lets it reach the budget.
    const g = simplify(p.geo, ratio, 0.06).toNonIndexed();
    const m = p.material as THREE.MeshStandardMaterial;
    const uv = g.getAttribute("uv");
    const n = g.getAttribute("position").count;
    const out = new Float32Array(n * 3);
    const px = m.map?.image ? pixels(m.map) : null;
    for (let i = 0; i < n; i++) {
      col.copy(m.color ?? col.set(1, 1, 1));
      if (px && uv) {
        const u = ((uv.getX(i) % 1) + 1) % 1,
          v = ((uv.getY(i) % 1) + 1) % 1;
        const k = ((Math.min(px.h - 1, Math.floor(v * px.h)) * px.w + Math.min(px.w - 1, Math.floor(u * px.w))) * 4);
        col.multiply(new THREE.Color().setRGB(px.data[k] / 255, px.data[k + 1] / 255, px.data[k + 2] / 255, THREE.SRGBColorSpace));
      }
      col.toArray(out, i * 3);
    }
    const lean = new THREE.BufferGeometry();
    lean.setAttribute("position", g.getAttribute("position"));
    lean.setAttribute("normal", g.getAttribute("normal"));
    lean.setAttribute("color", new THREE.BufferAttribute(out, 3));
    geos.push(lean);
  }
  const root = new THREE.Group();
  const mesh = new THREE.Mesh(mergeGeometries(geos, false)!, new THREE.MeshStandardMaterial({ vertexColors: true }));
  mesh.name = "lod";
  root.add(mesh);
  return root;
};

/** JPEG for every texture except colour maps with alpha (exporter default is lossless PNG). */
const preferJpeg = (root: THREE.Object3D) =>
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (!m) return;
    for (const key of ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap"] as const) {
      const t = m[key];
      if (t) t.userData.mimeType = key === "map" && (m.transparent || m.alphaTest > 0) ? "image/png" : "image/jpeg";
    }
  });

const exportGlb = (root: THREE.Object3D, maxTextureSize: number) => new GLTFExporter().parseAsync(root, { binary: true, maxTextureSize }) as Promise<ArrayBuffer>;
const post = async (name: string, data: ArrayBuffer) => {
  await fetch(`/__assets/models/${name}`, { method: "POST", body: data });
  log(`  ${name}: ${(data.byteLength / 1048576).toFixed(2)} MB`);
};

/** `convertGuns(["hornet"])` rewrites only the named weapons; no argument converts every entry. */
const convert = async (only?: WeaponId[]) => {
  await MeshoptSimplifier.ready;
  for (const [id, a] of Object.entries(GUN_ASSETS) as [WeaponId, GunAsset][]) {
    if (only && !only.includes(id)) continue;
    log(`${id}: ${a.src}`);
    const pieces = await place(a);
    log(`  source ${pieces.reduce((s, p) => s + tris(p.geo), 0)} triangles`);
    const fp = assemble(pieces, a.tris, true, a.partPivot);
    let n = 0;
    fp.traverse((o) => ((o as THREE.Mesh).isMesh ? (n += tris((o as THREE.Mesh).geometry)) : 0));
    log(`  first person ${n} triangles`);
    preferJpeg(fp);
    await post(`gun-${id}.glb`, await exportGlb(fp, a.fpTexture ?? 1024));
    const lod = buildLod(
      pieces.filter((p) => !(p.material as THREE.MeshStandardMaterial).transparent),
      a.lodTris,
    );
    await post(`gun-${id}-lod.glb`, await exportGlb(lod, 16));
  }
  log("done");
};

/** Side (from +X) and top (from +Y) views on a 1 cm grid with the spec points. */
const preview = async (id: WeaponId) => {
  const a = GUN_ASSETS[id]!;
  const pieces = await place(a);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x30343a);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(1, 2, 1);
  scene.add(sun);
  // Animated parts tinted orange so splits can be checked.
  const tint = new THREE.MeshStandardMaterial({ color: 0xff8a30, roughness: 0.6 });
  for (const p of pieces) scene.add(new THREE.Mesh(p.geo, p.part === "static" ? p.material : tint));
  const box = new THREE.Box3().setFromObject(scene);
  log(`${id} bounds: min ${box.min.toArray().map((v) => v.toFixed(3))} max ${box.max.toArray().map((v) => v.toFixed(3))}`);
  const W = 1400,
    H = 520;
  const zMin = Math.min(box.min.z, -0.05) - 0.03,
    zMax = Math.max(box.max.z, 0.05) + 0.03;
  const span = zMax - zMin;
  const px = W / span; // pixels per metre
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H * 2;
  document.body.appendChild(canvas);
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  r.setScissorTest(true);
  const views: { cam: THREE.OrthographicCamera; y: number }[] = [];
  // Side view: camera on +X looking -X; screen right = -Z (muzzle right), up = +Y.
  const side = new THREE.OrthographicCamera(-W / 2 / px, W / 2 / px, H / 2 / px, -H / 2 / px, 0.01, 10);
  side.position.set(2, 0, (zMin + zMax) / 2);
  side.up.set(0, 1, 0);
  side.lookAt(0, 0, (zMin + zMax) / 2);
  views.push({ cam: side, y: 0 });
  // Top view: camera on +Y; screen right = -Z, screen up = -X (left side up).
  const top = new THREE.OrthographicCamera(-W / 2 / px, W / 2 / px, H / 2 / px, -H / 2 / px, 0.01, 10);
  top.position.set(0, 2, (zMin + zMax) / 2);
  top.up.set(-1, 0, 0);
  top.lookAt(0, 0, (zMin + zMax) / 2);
  views.push({ cam: top, y: H });
  for (const v of views) {
    r.setViewport(0, H * 2 - v.y - H, W, H);
    r.setScissor(0, H * 2 - v.y - H, W, H);
    r.render(scene, v.cam);
  }
  // Grid + markers in 2D.
  const c2 = document.createElement("canvas");
  c2.width = W;
  c2.height = H * 2;
  const ctx = c2.getContext("2d")!;
  ctx.drawImage(canvas, 0, 0);
  const zc = (zMin + zMax) / 2;
  const sx = (z: number) => W / 2 - (z - zc) * px;
  const sy = (y: number, view: number) => view * H + H / 2 - y * px;
  for (let view = 0; view < 2; view++) {
    for (let cm = Math.ceil(zMin * 100); cm <= zMax * 100; cm++) {
      ctx.strokeStyle = cm % 10 === 0 ? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.08)";
      ctx.beginPath();
      ctx.moveTo(sx(cm / 100), view * H);
      ctx.lineTo(sx(cm / 100), view * H + H);
      ctx.stroke();
      if (cm % 10 === 0) {
        ctx.fillStyle = "#fff";
        ctx.fillText(`z${cm}`, sx(cm / 100) + 2, view * H + 12);
      }
    }
    for (let cm = -25; cm <= 25; cm++) {
      ctx.strokeStyle = cm % 10 === 0 ? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.08)";
      ctx.beginPath();
      ctx.moveTo(0, sy(cm / 100, view));
      ctx.lineTo(W, sy(cm / 100, view));
      ctx.stroke();
      if (cm % 10 === 0) {
        ctx.fillStyle = "#fff";
        ctx.fillText(`${view ? "x" : "y"}${view ? -cm : cm}`, 2, sy(cm / 100, view) - 2);
      }
    }
  }
  const s = a.spec;
  const mark = (p: [number, number, number], label: string, color: string) => {
    for (let view = 0; view < 2; view++) {
      const y = view === 0 ? p[1] : -p[0];
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(sx(p[2]), sy(y, view), 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillText(label, sx(p[2]) + 7, sy(y, view) - 6);
    }
  };
  mark(s.gripRight, "R", "#ff5050");
  mark(s.supportGrip, "L", "#50a0ff");
  mark(s.muzzle, "M", "#ffd040");
  mark(s.ejectPort, "E", "#40ff90");
  mark([0, 0, 0], "O", "#ffffff");
  mark(s.trigger, "T", "#ff80ff");
  for (const [part, p] of Object.entries(a.partPivot ?? {})) mark(p, part, "#ff9040");
  ctx.strokeStyle = "#ffd040";
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.moveTo(0, sy(s.sightY, 0));
  ctx.lineTo(W, sy(s.sightY, 0));
  ctx.stroke();
  canvas.remove();
  r.dispose();
  return c2.toDataURL("image/jpeg", 0.85);
};

/** World-space bounds of every mesh node in a source (for setting up a new GunAsset). */
const bounds = async (src: string) => {
  const gltf = await new GLTFLoader().loadAsync(`/__assets/${src}`);
  gltf.scene.updateMatrixWorld(true);
  const out: string[] = [];
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const b = new THREE.Box3().setFromObject(m);
    out.push(`${m.name} (parent ${m.parent?.name}): ${b.min.toArray().map((v) => v.toFixed(3))} .. ${b.max.toArray().map((v) => v.toFixed(3))} tris ${tris(m.geometry)}`);
  });
  return out.join("\n");
};

document.getElementById("convert")!.addEventListener("click", () => convert().catch((e) => log(String(e?.stack ?? e))));
/** Dev helper: renders `gunPreview(id)` and saves it as public/maps/pv.jpg (delete it afterwards) so it can be opened as a file. */
const previewFile = async (id: WeaponId) => {
  log("");
  const blob = await (await fetch(await preview(id))).blob();
  await fetch("/__assets/maps/pv.jpg", { method: "POST", body: blob });
};

Object.assign(window, { convertGuns: convert, gunPreview: preview, gunBounds: bounds, gunPreviewFile: previewFile });
