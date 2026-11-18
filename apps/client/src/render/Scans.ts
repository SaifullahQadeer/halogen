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

/** One instanced mesh per scanned model used by the map (visual only; colliders live in `map.boxes`). */
export const buildScans = (map: MapDef, mats: MaterialLibrary): THREE.InstancedMesh[] => {
  const byModel = new Map<number, NonNullable<MapDef["scans"]>>();
  for (const r of map.scans ?? []) {
    if (!byModel.has(r.model)) byModel.set(r.model, []);
    byModel.get(r.model)!.push(r);
  }
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const out: THREE.InstancedMesh[] = [];
  for (const [model, list] of byModel) {
    // The library keeps the source geometry; each map gets its own copy to dispose.
    const mesh = new THREE.InstancedMesh(ScanLibrary.geometry(model).clone(), mats.scan(model).material, list.length);
    list.forEach((r, i) => {
      q.setFromAxisAngle(up, r.yaw);
      m4.compose(pos.set(r.pos[0], r.pos[1], r.pos[2]), q, scale.set(r.size[0], r.size[1], r.size[2]));
      mesh.setMatrixAt(i, m4);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.name = `map:scan${model}`;
    out.push(mesh);
  }
  return out;
};
