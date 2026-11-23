import * as THREE from "three";
import type { MaterialId } from "@halogen/shared";
import { ambientApply, ambientParsGLSL, ambientUniforms } from "./AmbientField";
import { TextureLibrary, type PhotoId, type TextureSet } from "./Textures";

/**
 * Slight negative LOD bias on surface textures: the scene often renders below
 * native resolution (dynamic resolution) and is then upscaled, which would
 * otherwise pick blurrier mips than the final image needs.
 */
const LOD_BIAS = "-0.4";
const biasedMap = THREE.ShaderChunk.map_fragment.replace("texture2D( map, vMapUv )", `texture2D( map, vMapUv, ${LOD_BIAS} )`);
const biasedNormal = THREE.ShaderChunk.normal_fragment_maps.replace(/texture2D\( normalMap, vNormalMapUv \)/g, `texture2D( normalMap, vNormalMapUv, ${LOD_BIAS} )`);
const biasedRough = THREE.ShaderChunk.roughnessmap_fragment.replace("texture2D( roughnessMap, vRoughnessMapUv )", `texture2D( roughnessMap, vRoughnessMapUv, ${LOD_BIAS} )`);

export interface SurfaceDef {
  material: THREE.MeshStandardMaterial;
  /** World metres covered by one texture repeat. */
  tile: number;
  emissive: boolean;
  /** Per-vertex tint for materials shared between ids (vertexColors on). */
  tint?: THREE.Color;
}

/** Tileable value-noise texture (sampled instead of procedural hashing — far cheaper on iGPUs). */
let noiseTex: THREE.DataTexture | null = null;
export const worldNoise = () => {
  if (noiseTex) return noiseTex;
  const n = 128;
  const raw = new Float32Array(n * n);
  let seed = 1234567;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < raw.length; i++) raw[i] = rnd();
  // Blur once so bilinear sampling reads as soft value noise.
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let acc = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) acc += raw[((y + dy + n) % n) * n + ((x + dx + n) % n)];
      const v = Math.round((acc / 9) * 255);
      const i = (y * n + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  noiseTex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  noiseTex.wrapS = noiseTex.wrapT = THREE.RepeatWrapping;
  noiseTex.magFilter = THREE.LinearFilter;
  noiseTex.minFilter = THREE.LinearMipmapLinearFilter;
  noiseTex.generateMipmaps = true;
  noiseTex.needsUpdate = true;
  return noiseTex;
};

/**
 * Adds world-space macro variation (so tiled textures don't read as
 * repetitive) and the baked sky-visibility field (ambient occlusion and
 * shelter under roofs) to a standard material.
 */
const addWorldVariation = (m: THREE.MeshStandardMaterial) => {
  const tex = worldNoise();
  m.onBeforeCompile = (shader) => {
    shader.uniforms.halNoise = { value: tex };
    shader.uniforms.halAO = ambientUniforms.halAO;
    shader.uniforms.halAOExt = ambientUniforms.halAOExt;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vHalWorld;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
#ifdef USE_INSTANCING
vHalWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
vHalWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vHalWorld;
uniform sampler2D halNoise;
${ambientParsGLSL}`,
      )
      .replace("#include <map_fragment>", biasedMap)
      .replace("#include <normal_fragment_maps>", biasedNormal)
      .replace("#include <roughnessmap_fragment>", biasedRough)
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
float halN = texture2D(halNoise, (vHalWorld.xz + vHalWorld.y * 0.4) * 0.0014).r * 0.6 + texture2D(halNoise, vHalWorld.xz * 0.007).r * 0.4;
diffuseColor.rgb *= 0.88 + 0.2 * halN;`,
      )
      .replace("#include <aomap_fragment>", `#include <aomap_fragment>\n${ambientApply()}`);
  };
  m.customProgramCacheKey = () => "hal-world-2";
};

export class MaterialLibrary {
  readonly tex: TextureLibrary;
  private surfaces = new Map<MaterialId, SurfaceDef>();
  private drumSurface: SurfaceDef | null = null;
  private scanSurfaces = new Map<string, SurfaceDef>();

  constructor(anisotropy: number) {
    this.tex = new TextureLibrary(anisotropy);
  }

  /** Every material this library created (kept across map changes). */
  materials(): Set<THREE.Material> {
    const s = new Set<THREE.Material>();
    for (const d of this.surfaces.values()) s.add(d.material);
    if (this.drumSurface) s.add(this.drumSurface.material);
    for (const r of this.scanSurfaces.values()) s.add(r.material);
    return s;
  }

  get(id: MaterialId): SurfaceDef {
    let s = this.surfaces.get(id);
    if (!s) {
      s = this.create(id);
      this.surfaces.set(id, s);
    }
    return s;
  }

  /**
   * Material for scanned model `i` (UV-mapped photo colour + normal map;
   * a neutral stone fallback when the textures are missing). Instanced.
   */
  scan(i: number, tint?: number): SurfaceDef {
    const key = `${i}|${tint ?? ""}`;
    const hit = this.scanSurfaces.get(key);
    if (hit) return hit;
    const id = `scan_${i}` as PhotoId;
    // Rocks (scans 0–2) are desert granite scans: pull their orange towards the grey-beige of alpine granite.
    // Tinted scans (containers) are repainted, keeping a little of the rust and grime.
    const tx =
      tint !== undefined ? this.tex.photoTinted(id, tint, 0.3, 1.25) : i <= 2 ? this.tex.photoTinted(id, 0xe6dccb, 0.35, 1.22) : this.tex.photo(id);
    if (tx)
      for (const t of [tx.map, tx.normalMap, tx.roughnessMap])
        if (t) {
          // Repeat: some scans tile their UVs (the container's corrugated sides).
          t.wrapS = t.wrapT = THREE.RepeatWrapping;
          t.flipY = false; // glTF UV convention (the tinted colour map is a fresh canvas texture)
          t.needsUpdate = true;
        }
    const s = tx
      ? this.std({ map: tx.map, normalMap: tx.normalMap, roughnessMap: tx.roughnessMap, roughness: tx.roughnessMap ? 1 : 0.9, metalness: 0 }, 1)
      : this.std({ color: 0x7a746b, roughness: 0.92, metalness: 0, flatShading: true }, 1);
    this.scanSurfaces.set(key, s);
    return s;
  }

  private std(params: THREE.MeshStandardMaterialParameters, tile: number, _contact = true): SurfaceDef {
    const m = new THREE.MeshStandardMaterial(params);
    addWorldVariation(m);
    return { material: m, tile, emissive: false };
  }

  /** Standard PBR surface from a photo set (null when the set isn't loaded). */
  private photoStd(tx: TextureSet | null, tile: number, params: THREE.MeshStandardMaterialParameters = {}): SurfaceDef | null {
    if (!tx) return null;
    // Painted style: matte, no metal reflections, so surfaces show their painted colour.
    if (TextureLibrary.painted) return this.std({ map: tx.map, ...params, roughness: 0.92, metalness: 0 }, tile);
    return this.std({ map: tx.map, normalMap: tx.normalMap, roughnessMap: tx.roughnessMap, roughness: 1, metalness: 0, ...params }, tile);
  }

  /** Photo-scanned surfaces first; procedural textures remain the fallback. */
  private createPhoto(id: MaterialId): SurfaceDef | null {
    const t = this.tex;
    const p = (pid: PhotoId) => t.photo(pid);
    const tint = (pid: PhotoId, c: number, keep = 0.15, gain = 1, flat = 0) => t.photoTinted(pid, c, keep, gain, flat);
    switch (id) {
      case "floor":
        return this.photoStd(tint("concrete_floor_worn_001", 0xb3afa7, 0.4, 1.22), 3.2);
      case "concrete":
        return this.photoStd(tint("concrete_wall_008", 0xb3b2ae, 0.4, 1.0), 4.8);
      case "concreteDark":
        return this.photoStd(tint("concrete_wall_008", 0x8d8b87, 0.4, 0.85), 4.8);
      case "precast":
        return this.photoStd(p("precast_concrete_wall"), 4.0);
      case "metal":
        return this.photoStd(p("metal_plate"), 1.6, { metalness: 0.4, color: 0xc8c8c8 });
      case "brick":
        return this.photoStd(p("red_brick_03"), 1.1);
      case "cladding":
        return this.photoStd(p("worn_corrugated_iron"), 2.2, { metalness: 0.3 });
      case "shutter":
        return this.photoStd(p("painted_metal_shutter"), 2.6, { metalness: 0.3 });
      case "rustMetal":
        return this.photoStd(p("rusty_metal_02"), 1.5, { metalness: 0.5 });
      case "ammoCrate":
        return this.photoStd(p("green_metal_rust"), 1.0, { metalness: 0.25 });
      case "containerGreen":
        return this.photoStd(p("container_side"), 2.6, { metalness: 0.35, color: 0xb0b8a8 });
      case "containerRust":
        return this.photoStd(tint("container_side", 0x8f3a26), 2.6, { metalness: 0.35 });
      case "containerRed":
        return this.photoStd(tint("container_side", 0xa52b1f), 2.6, { metalness: 0.35 });
      case "containerTeal":
        return this.photoStd(tint("container_side", 0x2f6e68), 2.6, { metalness: 0.35 });
      case "containerBlue":
        return this.photoStd(tint("container_side", 0x2b5482), 2.6, { metalness: 0.35 });
      case "containerSand":
        return this.photoStd(tint("container_side", 0xb08c55), 2.6, { metalness: 0.35 });
      case "pallet":
        return this.photoStd(tint("weathered_planks", 0xc9a77c, 0.35, 1.5), 1.2);
      case "woodCrate":
        return this.photoStd(tint("weathered_planks", 0xd8b98a, 0.3, 1.7), 1.0);
      case "woodFrame":
        return this.photoStd(tint("weathered_planks", 0xb28c5c, 0.4, 1.25), 1.0);
      case "dirt":
        return this.photoStd(tint("dry_ground_rocks", 0x9a8b74, 0.5, 1.0), 4.5);
      case "grass":
        return this.photoStd(tint("dry_ground_rocks", 0x6c8a44, 0.35, 1.0), 4.5);
      case "plaster":
        return this.photoStd(tint("concrete_wall_008", 0xdad2bd, 0.3, 1.18), 4.8);
      case "roofTile":
        return this.photoStd(tint("worn_corrugated_iron", 0x80402f, 0.4, 0.95), 2.2);
      // HARBOR palette: pale lavender slabs, blue painted steel, warm stucco, lavender ribbed panels, grey containers.
      case "paving":
        return this.photoStd(t.paving(tint("concrete_floor_worn_001", 0xd6d1da, 0.2, 1.2)), 8.8);
      case "asphalt":
        return this.photoStd(tint("concrete_floor_worn_001", 0x7b7e8c, 0.25, 1.1), 3.2);
      case "paintBlue":
        return this.photoStd(tint("worn_corrugated_iron", 0x3f6fb8, 0.3, 1.1, 0.55), 2.2);
      case "stucco":
        return this.photoStd(tint("concrete_wall_008", 0xdcd0d4, 0.12, 1.25), 4.8);
      case "ribbed":
        return this.photoStd(tint("worn_corrugated_iron", 0xb9b5c6, 0.35, 1.1, 0.55), 2.2);
      case "paintRed":
        return this.photoStd(tint("worn_corrugated_iron", 0xd9634a, 0.25, 1.1, 0.55), 2.2);
      // HOMESTEAD in the same family: flat clean greens, cream plaster, warm clay, painted white wood, pale honey planks.
      case "lawn":
        return this.photoStd(tint("dry_ground_rocks", 0x86b44e, 0.2, 1.15, 0.6), 6.0);
      case "hedge":
        return this.photoStd(tint("dry_ground_rocks", 0x4f9a42, 0.15, 1.05, 0.6), 2.0);
      case "cream":
        return this.photoStd(tint("concrete_wall_008", 0xf1e3c4, 0.1, 1.25, 0.4), 4.8);
      case "clay":
        return this.photoStd(tint("worn_corrugated_iron", 0xdc7a45, 0.2, 1.1, 0.55), 2.2);
      case "whiteWood":
        return this.photoStd(tint("weathered_planks", 0xfff8ee, 0.05, 2.4, 0.8), 1.6);
      case "woodPale":
        return this.photoStd(tint("weathered_planks", 0xf2cf94, 0.12, 2.1, 0.6), 1.2);
      case "padBlue":
        return this.photoStd(tint("concrete_floor_worn_001", 0x4f7fc0, 0.25, 1.05), 3.2);
      case "padRed":
        return this.photoStd(tint("concrete_floor_worn_001", 0xc0574f, 0.25, 1.05), 3.2);
      default:
        return null;
    }
  }

  private create(id: MaterialId): SurfaceDef {
    const photo = this.createPhoto(id);
    if (photo) return photo;
    const t = this.tex;
    switch (id) {
      case "floor": {
        const tx = t.floor();
        return this.std({ map: tx.map, normalMap: tx.normalMap, roughnessMap: tx.roughnessMap, roughness: 1, metalness: 0 }, 4, false);
      }
      case "precast":
        return this.get("concrete");
      case "concrete":
      case "concreteDark": {
        const tx = t.concrete(id === "concreteDark");
        return this.std(
          { map: tx.map, normalMap: tx.normalMap, roughnessMap: tx.roughnessMap, normalScale: new THREE.Vector2(0.6, 0.6), roughness: 1, metalness: 0 },
          2.4,
        );
      }
      case "metal": {
        const tx = t.treadPlate();
        return this.std(
          { map: tx.map, normalMap: tx.normalMap, roughnessMap: tx.roughnessMap, color: 0xb4b4b4, roughness: 1, metalness: 0.55, envMapIntensity: 0.6 },
          1.2,
        );
      }
      case "metalDark": {
        const tx = t.paintedSteel();
        // Paint is a dielectric: low metalness keeps it from mirroring the sky.
        return this.std({ map: tx.map, normalMap: tx.normalMap, roughnessMap: tx.roughnessMap, roughness: 0.95, metalness: 0.12 }, 2);
      }
      case "trim":
        return this.std({ color: 0x1d2026, roughness: 0.38, metalness: 0.7 }, 1);
      case "rubber":
        return this.std({ color: 0x1b1b1d, roughness: 0.95, metalness: 0 }, 1);
      case "hazard": {
        const tx = t.hazard();
        return this.std({ map: tx.map, roughness: 0.7, metalness: 0.1 }, 1, false);
      }
      case "crate": {
        const tx = t.crate();
        return this.std({ map: tx.map, normalMap: tx.normalMap, roughness: 0.62, metalness: 0.15 }, 1.1);
      }
      case "containerRust":
      case "containerTeal":
      case "containerSand":
      case "containerRed":
      case "containerBlue":
      case "containerGreen": {
        const kind = id === "containerTeal" || id === "containerGreen" || id === "containerBlue" ? "teal" : id === "containerSand" ? "sand" : "rust";
        const tx = t.container(kind);
        return this.std({ map: tx.map, normalMap: tx.normalMap, roughnessMap: tx.roughnessMap, roughness: 1, metalness: 0.45 }, 2.6);
      }
      case "drumBlue":
      case "drumRust":
      case "drumOlive": {
        // One shared drum material tinted per vertex: three colours, one draw call.
        // One texture repeat = drum height, so the rolling hoops line up.
        if (!this.drumSurface) {
          const tx = t.drum("#d8d8d8");
          this.drumSurface = this.std({ map: tx.map, normalMap: tx.normalMap, roughness: 0.55, metalness: 0.45, vertexColors: true }, 0.88);
        }
        const tint = new THREE.Color(id === "drumBlue" ? "#2d5a8c" : id === "drumRust" ? "#94452a" : "#5d6a40");
        return { ...this.drumSurface, tint };
      }
      // Aliases share a draw call with an existing surface.
      case "pipe":
        return this.get("metalDark");
      case "paintYellow":
        return this.get("hazard");
      case "cladding": {
        const tx = t.cladding();
        return this.std({ map: tx.map, normalMap: tx.normalMap, roughnessMap: tx.roughnessMap, roughness: 1, metalness: 0.35 }, 2);
      }
      case "glass": {
        const tx = t.glazing();
        return this.std({ map: tx.map, normalMap: tx.normalMap, roughnessMap: tx.roughnessMap, roughness: 1, metalness: 0.2 }, 1.2, false);
      }
      case "brick": {
        const tx = t.brick();
        return this.std({ map: tx.map, normalMap: tx.normalMap, normalScale: new THREE.Vector2(0.8, 0.8), roughness: 0.92, metalness: 0 }, 1.35);
      }
      case "shutter":
      case "rustMetal":
        return this.get("metalDark");
      case "ammoCrate":
        return this.get("crate");
      case "railYellow":
        return this.std({ color: 0xd9a21b, roughness: 0.5, metalness: 0.3 }, 1);
      case "woodCrate":
      case "woodFrame":
      case "pallet": {
        const tx = t.pallet();
        return this.std({ map: tx.map, normalMap: tx.normalMap, roughness: 0.88, metalness: 0 }, 1.2);
      }
      case "grating": {
        const tx = t.grating();
        return this.std({ map: tx.map, normalMap: tx.normalMap, roughness: 0.6, metalness: 0.6 }, 0.5, false);
      }
      case "dirt":
        return this.std({ color: 0x8a7558, roughness: 1, metalness: 0 }, 4);
      case "grass":
        return this.std({ color: 0x5d7a3a, roughness: 1, metalness: 0 }, 4);
      case "plaster":
        return this.std({ color: 0xcfc8b4, roughness: 0.95, metalness: 0 }, 3);
      case "roofTile":
        return this.std({ color: 0x7a3a2c, roughness: 0.9, metalness: 0 }, 3);
      case "paving":
        return this.std({ map: t.paving(null).map, roughness: 0.95, metalness: 0 }, 8.8);
      case "asphalt":
        return this.std({ color: 0x4a4c56, roughness: 0.95, metalness: 0 }, 3);
      case "paintBlue":
        return this.std({ color: 0x3b64a8, roughness: 0.85, metalness: 0 }, 2);
      case "stucco":
        return this.std({ color: 0xcbc0bf, roughness: 0.95, metalness: 0 }, 3);
      case "ribbed":
        return this.std({ color: 0xb0acbd, roughness: 0.9, metalness: 0 }, 2);
      case "paintRed":
        return this.std({ color: 0xc4553f, roughness: 0.85, metalness: 0 }, 2);
      case "lawn":
        return this.std({ color: 0x7aa84a, roughness: 1, metalness: 0 }, 6);
      case "hedge":
        return this.std({ color: 0x4a8f3d, roughness: 1, metalness: 0 }, 2);
      case "cream":
        return this.std({ color: 0xe4d7ba, roughness: 0.95, metalness: 0 }, 3);
      case "clay":
        return this.std({ color: 0xcf6b42, roughness: 0.9, metalness: 0 }, 2);
      case "whiteWood":
        return this.std({ color: 0xeeeae0, roughness: 0.9, metalness: 0 }, 2);
      case "woodPale":
        return this.std({ color: 0xd9b985, roughness: 0.9, metalness: 0 }, 2);
      case "padBlue":
        return this.std({ color: 0x3f6aa6, roughness: 0.9, metalness: 0 }, 3);
      case "padRed":
        return this.std({ color: 0xa8483f, roughness: 0.9, metalness: 0 }, 3);
      case "glowOrange":
      case "glowTeal": {
        const color = id === "glowOrange" ? 0xff7a2e : 0x3fe0d0;
        const m = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: color, emissiveIntensity: 1.5, roughness: 1, metalness: 0 });
        return { material: m, tile: 1, emissive: true };
      }
    }
  }
}
