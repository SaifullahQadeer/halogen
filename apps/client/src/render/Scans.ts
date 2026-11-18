import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { MapDef } from "@halogen/shared";
import type { MaterialLibrary } from "./Materials";

/**
 * Scanned models (Poly Haven, CC0: cliffs, boulders, crate, drums), built by scripts/build-scans.ts into
 * public/models/scans.glb: one mesh per model, each normalised to a unit box
 * (x/z in [-0.5, 0.5], y in [0, 1]) so `ScanDef.size` scales them directly.
 * Loaded once during the loading screen; maps draw them instanced, one draw
 * call per model.
 */
export class ScanLibrary {
  static geometries: THREE.BufferGeometry[] = [];

  static async load(): Promise<void> {
    if (ScanLibrary.geometries.length) return;
    try {
      const gltf = await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/scans.glb`);
      const out: THREE.BufferGeometry[] = [];
      gltf.scene.traverse((o) => {
        const m = o as THREE.Mesh;
        const i = /^scan(\d+)$/.exec(m.name)?.[1];
        if (m.isMesh && i !== undefined) out[+i] = m.geometry;
      });
      ScanLibrary.geometries = out;
    } catch (err) {
      console.warn("[scans] scans.glb unavailable, using procedural stand-ins", err);
    }
  }

  /** Model `i`, or a lumpy procedural stand-in when the GLB is missing. */
  static geometry(i: number): THREE.BufferGeometry {
    const g = ScanLibrary.geometries[i];
    if (g) return g;
    const s = new THREE.IcosahedronGeometry(0.5, 1);
    const p = s.getAttribute("position") as THREE.BufferAttribute;
    for (let k = 0; k < p.count; k++) {
      const n = 0.82 + 0.18 * Math.abs(Math.sin(k * 12.9898 + i * 78.233));
      p.setXYZ(k, p.getX(k) * n, (p.getY(k) * n + 0.5) * 1, p.getZ(k) * n);
    }
    s.computeVertexNormals();
    return s;
  }
}

/**
 * Instanced meshes for the map's scanned models (visual only; colliders live in
 * `map.boxes`). Grouped by model and shadow casting; the scenery ring around
 * the arena is also split into sixth-of-a-turn sectors, so each group has a
 * tight bounding sphere and the frustum culls the part behind the camera.
 */
export const buildScans = (map: MapDef, mats: MaterialLibrary): THREE.InstancedMesh[] => {
  const groups = new Map<string, { model: number; shadow: boolean; tint?: number; list: NonNullable<MapDef["scans"]> }>();
  for (const r of map.scans ?? []) {
    const shadow = r.shadow !== false;
    // Only the non-shadowing scenery ring is split (arena props stay one draw per model).
    const ring = !shadow && Math.hypot(r.pos[0], r.pos[2]) > 20;
    const sector = ring ? Math.floor(((Math.atan2(r.pos[2], r.pos[0]) + Math.PI) / (Math.PI * 2)) * 6) % 6 : -1;
    const key = `${r.model}|${shadow}|${sector}|${r.tint ?? ""}`;
    if (!groups.has(key)) groups.set(key, { model: r.model, shadow, tint: r.tint, list: [] });
    groups.get(key)!.list.push(r);
  }
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const out: THREE.InstancedMesh[] = [];
  for (const { model, shadow, tint, list } of groups.values()) {
    // The library keeps the source geometry; each map gets its own copy to dispose.
    const mesh = new THREE.InstancedMesh(ScanLibrary.geometry(model).clone(), mats.scan(model, tint).material, list.length);
    list.forEach((r, i) => {
      q.setFromAxisAngle(up, r.yaw);
      m4.compose(pos.set(r.pos[0], r.pos[1], r.pos[2]), q, scale.set(r.size[0], r.size[1], r.size[2]));
      mesh.setMatrixAt(i, m4);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.name = `map:scan${model}`;
    out.push(mesh);
  }
  return out;
};
