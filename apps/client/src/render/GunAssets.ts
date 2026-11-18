import * as THREE from "three";
import { finishUniforms, patchGunMaterial, setFinish, type FinishUniforms } from "./GunFinish";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { WeaponId } from "@halogen/shared";

/**
 * Scanned firearm models (Poly Haven, CC0) replacing the procedural guns.
 * `/tools/guns.html` (src/tools/gunConvert.ts) loads each source, moves it
 * into weapon space (forward -Z, +X right, origin at the trigger, metres),
 * keeps the parts named in `parts`, simplifies, and writes
 * public/models/gun-<id>.glb (first person: 1K textures, animated parts as
 * named child meshes) and gun-<id>-lod.glb (third person: one untextured mesh
 * with the albedo baked into vertex colours, drawn with the operators' surface
 * material: one draw call, death dissolve). `spec` holds the hand / sight / muzzle points
 * measured on the converted model; the procedural builder stays the fallback.
 */
export type GunPart = "static" | "mag" | "slide" | "bolt" | "pump";

export interface GunAsset {
  /** Source glTF/GLB under assets-src (dev server: /__assets/<src>). */
  src: string;
  /** Source node name → part; nodes not listed are dropped. */
  parts: Record<string, GunPart>;
  /** Source → weapon space: rotation (Euler XYZ, radians) and uniform scale, applied about `pivot` (source space), which lands at the origin. */
  rotation: [number, number, number];
  scale: number;
  pivot: [number, number, number];
  /** Extra per-node offset in source space before the transform (e.g. a magazine displayed beside the gun). */
  nodeOffset?: Record<string, [number, number, number]>;
  /** Pivot of an animated part in weapon space (the bolt turns about its own axis). Default: origin. */
  partPivot?: Partial<Record<GunPart, [number, number, number]>>;
  /**
   * Parts baked into another mesh (a magazine or pump modelled into the body):
   * triangles of `node` whose centre lies inside the weapon-space box move to `part`.
   */
  split?: {
    node: string;
    /** "drop" removes the triangles (props modelled beside the gun). */
    part: GunPart | "drop";
    min: [number, number, number];
    max: [number, number, number];
    /** Only triangles between `r` and `R` from the axis line (x = 0, y = `y`): a pump around its magazine tube, below the barrel. */
    ring?: { y: number; r: number; R: number };
  }[];
  /** First-person / third-person triangle budgets. */
  tris: number;
  lodTris: number;
  /** First-person texture size cap (default 1024; models with many materials use less). */
  fpTexture?: number;
  spec: {
    muzzle: [number, number, number];
    sightY: number;
    adsZ: number;
    gripRight: [number, number, number];
    supportGrip: [number, number, number];
    ejectPort: [number, number, number];
    gripAngle: number;
    /** Front of the trigger blade (index finger target). */
    trigger: [number, number, number];
  };
}

export const GUN_ASSETS: Partial<Record<WeaponId, GunAsset>> = {
  // "M4 Carbine" by SINNIK (Sketchfab, CC-BY 4.0).
  vanta: {
    src: "sketchfab/m4_carbine.glb",
    parts: { Object_3: "static" },
    rotation: [0, Math.PI, 0],
    scale: 0.09,
    pivot: [0, -0.32, -1.0],
    split: [
      // A spare magazine is modelled lying beside the rifle.
      { node: "Object_3", part: "drop", min: [0.05, -1, -1], max: [1, 1, 1] },
      { node: "Object_3", part: "mag", min: [-0.03, -0.2, -0.125], max: [0.03, -0.014, -0.03] },
    ],
    tris: 14000,
    lodTris: 1800,
    spec: {
      muzzle: [0, 0.05, -0.513],
      sightY: 0.107,
      adsZ: -0.17,
      gripRight: [0, -0.051, 0.065],
      supportGrip: [0, 0.03, -0.22],
      ejectPort: [0.015, 0.055, -0.03],
      gripAngle: 0.42,
      trigger: [0, -0.004, -0.006],
    },
  },
  // "Remington 870 Police Magnum 12 Gauge Shotgun" by 8sianDude (Sketchfab, CC-BY 4.0).
  breaker: {
    src: "sketchfab/remington_870_police_magnum_12_gauge_shotgun.glb",
    parts: { Object_4: "static" },
    rotation: [0, 0, 0],
    scale: 0.1,
    pivot: [0, -0.05, 1.24],
    // The forend slides on the magazine tube: split it off by its outer radius.
    split: [{ node: "Object_4", part: "pump", min: [-0.04, 0.005, -0.44], max: [0.04, 0.065, -0.25], ring: { y: 0.035, r: 0.014, R: 0.025 } }],
    tris: 14000,
    lodTris: 1800,
    spec: {
      muzzle: [0, 0.064, -0.615],
      sightY: 0.079,
      adsZ: -0.25,
      gripRight: [0, -0.043, 0.066],
      supportGrip: [0, 0.015, -0.34],
      ejectPort: [0.018, 0.063, -0.105],
      gripAngle: 0.6,
      trigger: [0, -0.004, -0.006],
    },
  },
  // "KOMRAD 12 SAIGA 12" by Danya (Sketchfab, CC-BY 4.0).
  ravager: {
    src: "sketchfab/komrad_12_saiga_12.glb",
    parts: {
      base_low_base_0: "static",
      butt_low_butt_0: "static",
      handle_low_handle_0: "static",
      handle2_low_Material007_0: "static",
      trigger_low_base_0: "static",
      fuse_low_base_0: "static",
      gate_low_base_0: "static",
      kronshteyn_low001_kronshteyn_0: "static",
      skope_low_skope_0: "static",
      lamp_low_lamp_0: "static",
      skore1_low_skore1_0: "mag",
    },
    rotation: [0, Math.PI / 2, 0],
    scale: 0.0031,
    pivot: [-42.7, -19.5, 0],
    // Eight materials: 512 px each keeps the download light.
    fpTexture: 512,
    tris: 14000,
    lodTris: 1800,
    spec: {
      muzzle: [0, 0.06, -0.654],
      sightY: 0.155,
      adsZ: -0.18,
      gripRight: [0, -0.055, 0.088],
      supportGrip: [0, 0.02, -0.34],
      ejectPort: [0.02, 0.067, -0.066],
      gripAngle: 0.35,
      trigger: [0, -0.004, -0.006],
    },
  },
  lance: {
    src: "polyhaven/bolt_action_rifle_7_62/bolt_action_rifle_7_62_2k.gltf",
    parts: {
      bolt_action_rifle_7_62: "static",
      bolt_action_rifle_7_62_scope: "static",
      bolt_action_rifle_7_62_wrap: "static",
      bolt_action_rifle_7_62_trigger: "static",
      bolt_action_rifle_7_62_bolt_a: "bolt",
      bolt_action_rifle_7_62_bolt_b: "bolt",
    },
    rotation: [0, Math.PI / 2, 0],
    scale: 1,
    pivot: [-0.29, -0.03, 0],
    fpTexture: 768,
    partPivot: { bolt: [0, 0.083, -0.03] },
    tris: 14000,
    lodTris: 1800,
    spec: {
      muzzle: [0, 0.077, -0.885],
      sightY: 0.115,
      adsZ: -0.26,
      gripRight: [0, -0.012, 0.062],
      supportGrip: [0, 0.042, -0.33],
      ejectPort: [0.015, 0.085, -0.04],
      gripAngle: 0.62,
      trigger: [0, -0.004, -0.006],
    },
  },
  sting: {
    src: "polyhaven/service_pistol/service_pistol_2k.gltf",
    parts: {
      service_pistol_pistol_a: "static",
      service_pistol_hammer_a: "static",
      service_pistol_trigger_a: "static",
      service_pistol_slide_a: "slide",
      service_pistol_magazine_loaded: "mag",
    },
    rotation: [0, Math.PI / 2, 0],
    scale: 1,
    pivot: [0.049, 0.02, 0],
    // The loaded magazine is modelled beside the pistol; seat it in the grip.
    nodeOffset: { service_pistol_magazine_loaded: [0.1, 0, 0] },
    tris: 12000,
    lodTris: 1200,
    spec: {
      muzzle: [0, 0.04, -0.125],
      sightY: 0.054,
      adsZ: -0.3,
      gripRight: [0, -0.025, 0.052],
      supportGrip: [-0.012, -0.045, 0.05],
      ejectPort: [0.012, 0.05, 0.0],
      gripAngle: 0.22,
      trigger: [0, -0.004, -0.006],
    },
  },
};

export interface LoadedGun {
  /** First-person model: children named by part (static, mag, slide, bolt, pump). */
  fp: THREE.Group;
  /** Third-person geometry in surfaceMaterial layout (color + aSurf + aEmissive). */
  lod: THREE.BufferGeometry;
}

/** Vertex-coloured LOD → the attribute layout `surfaceMaterial` (Kit.ts) reads. */
const surfaceGeometry = (scene: THREE.Object3D): THREE.BufferGeometry | null => {
  let g: THREE.BufferGeometry | null = null;
  scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !g) g = (o as THREE.Mesh).geometry;
  });
  if (!g) return null;
  const geo = g as THREE.BufferGeometry;
  const n = geo.getAttribute("position").count;
  const surf = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) surf.set([0.55, 0.3, 0], i * 3); // roughness, metalness, camo
  geo.setAttribute("aSurf", new THREE.BufferAttribute(surf, 3));
  geo.setAttribute("aEmissive", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  if (!geo.getAttribute("uv")) geo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  geo.computeBoundingSphere();
  return geo;
};

export class GunLibrary {
  static guns = new Map<WeaponId, LoadedGun>();
  private static finish = new Map<WeaponId, FinishUniforms>();

  /** Repaint the first-person models (viewmodel and lobby close-up share them). */
  static applyFinishes(byWeapon: Record<string, string>) {
    for (const [id, u] of GunLibrary.finish) setFinish(u, byWeapon[id]);
  }

  static async load() {
    const loader = new GLTFLoader();
    const base = `${import.meta.env.BASE_URL}models/`;
    await Promise.all(
      (Object.keys(GUN_ASSETS) as WeaponId[]).map(async (id) => {
        try {
          const [fp, lod] = await Promise.all([loader.loadAsync(`${base}gun-${id}.glb`), loader.loadAsync(`${base}gun-${id}-lod.glb`)]);
          // Reflection taming + paint finish, one uniform set per weapon (see GunFinish.ts).
          const u = finishUniforms();
          fp.scene.traverse((o) => {
            const m = (o as THREE.Mesh).material;
            for (const mat of Array.isArray(m) ? m : m ? [m] : []) {
              if (!(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial || mat.userData.finished) continue;
              mat.userData.finished = true;
              patchGunMaterial(mat as THREE.MeshStandardMaterial, u);
            }
          });
          GunLibrary.finish.set(id, u);
          const lodGeo = surfaceGeometry(lod.scene);
          if (lodGeo) GunLibrary.guns.set(id, { fp: fp.scene, lod: lodGeo });
        } catch {
          // Not converted yet: the procedural model is used.
        }
      }),
    );
  }
}
