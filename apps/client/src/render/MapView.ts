import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { BoxDef, CylinderDef, DecalKind, MapDef, MaterialId } from "@halogen/shared";
import { ambientApply, ambientParsGLSL, ambientUniforms } from "./AmbientField";
import type { MaterialLibrary, SurfaceDef } from "./Materials";
import { buildScans } from "./Scans";
import { MapModels } from "./MapModels";

/** Box geometry whose UVs are scaled to world metres per face. */
export const worldUvBox = (size: [number, number, number], tile: number): THREE.BufferGeometry => {
  const [w, h, d] = size;
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.getAttribute("uv") as THREE.BufferAttribute;
  // Face order: +x, -x, +y, -y, +z, -z (4 verts each).
  const dims: [number, number][] = [
    [d, h],
    [d, h],
    [w, d],
    [w, d],
    [w, h],
    [w, h],
  ];
  for (let f = 0; f < 6; f++) {
    for (let v = 0; v < 4; v++) {
      const i = f * 4 + v;
      uv.setXY(i, (uv.getX(i) * dims[f][0]) / tile, (uv.getY(i) * dims[f][1]) / tile);
    }
  }
  uv.needsUpdate = true;
  return g;
};

/**
 * Capped cylinder along `from → to` with world-scaled UVs: the side wraps a
 * whole number of repeats (seamless), caps are planar.
 */
const worldUvCylinder = (c: CylinderDef, tile: number): THREE.BufferGeometry => {
  const from = new THREE.Vector3(...c.from);
  const dir = new THREE.Vector3(...c.to).sub(from);
  const len = dir.length();
  const seg = c.radius >= 0.25 ? 18 : c.radius >= 0.12 ? 12 : 8;
  const g = new THREE.CylinderGeometry(c.radius, c.radius, len, seg, 1, false);
  const uv = g.getAttribute("uv") as THREE.BufferAttribute;
  const nrm = g.getAttribute("normal") as THREE.BufferAttribute;
  const around = Math.max(1, Math.round((Math.PI * 2 * c.radius) / tile));
  const cap = (c.radius * 2) / tile;
  for (let i = 0; i < uv.count; i++) {
    if (Math.abs(nrm.getY(i)) > 0.5) uv.setXY(i, uv.getX(i) * cap, uv.getY(i) * cap);
    else uv.setXY(i, uv.getX(i) * around, (uv.getY(i) * len) / tile);
  }
  uv.needsUpdate = true;
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  g.applyMatrix4(new THREE.Matrix4().compose(from.addScaledVector(dir, len / 2), q, new THREE.Vector3(1, 1, 1)));
  return g;
};

/** Decal kinds kept by the clean map look. */
const PLAIN_DECALS: ReadonlySet<DecalKind> = new Set<DecalKind>(["line", "arrow"]);

/** Rotates the floor-decal plane to face +Z (wall decals). */
const STAND_UP = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);

/** Atlas cell + roughness per decal kind (cells painted by TextureLibrary.decalAtlas). */
const DECAL_CELLS: Record<DecalKind, { cell: number; rough: number }> = {
  oil: { cell: 0, rough: 0.28 },
  crack: { cell: 1, rough: 0.95 },
  drain: { cell: 2, rough: 0.5 },
  line: { cell: 3, rough: 0.72 },
  puddle: { cell: 4, rough: 0.06 },
  tyre: { cell: 5, rough: 0.9 },
  scorch: { cell: 6, rough: 0.97 },
  manhole: { cell: 7, rough: 0.5 },
  stencilA: { cell: 8, rough: 0.8 },
  stencilB: { cell: 9, rough: 0.8 },
  arrow: { cell: 10, rough: 0.75 },
  grime: { cell: 11, rough: 0.95 },
};

export interface LampHandle {
  light: THREE.PointLight;
  baseIntensity: number;
}

interface Bucket {
  surf: SurfaceDef;
  shadow: boolean;
  name: string;
  geos: THREE.BufferGeometry[];
}

/** Fill a per-vertex colour attribute (for tinted shared materials). */
const tintGeometry = (g: THREE.BufferGeometry, c: THREE.Color) => {
  const n = g.getAttribute("position").count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    a[i * 3] = c.r;
    a[i * 3 + 1] = c.g;
    a[i * 3 + 2] = c.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(a, 3));
};

const WHITE = new THREE.Color(1, 1, 1);

/**
 * Static map visuals. Everything sharing a material is merged into one
 * draw call (shadow casters and non-casters kept apart); decals are a
 * single instanced mesh and lamp fixtures are merged per colour.
 */
export class MapView {
  readonly group = new THREE.Group();
  readonly lamps: LampHandle[] = [];
  private fx: THREE.Object3D[] = [];
  private cones: THREE.Object3D[] = [];
  /** Transparent decor that must stay out of the depth pre-pass. */
  get fxObjects(): THREE.Object3D[] {
    return this.fx;
  }

  constructor(map: MapDef, mats: MaterialLibrary) {
    // Mesh maps: the model itself (geometry is shared between loads; only this wrapper is removed).
    const model = map.model ? MapModels.get(map.model) : null;
    if (model) {
      const copy = model.clone();
      copy.userData.shared = true;
      if (map.modelOffset) copy.position.set(...map.modelOffset);
      this.group.add(copy);
    }
    const buckets = new Map<string, Bucket>();
    const push = (id: MaterialId, castShadow: boolean | undefined, g: THREE.BufferGeometry) => {
      const surf = mats.get(id);
      const shadow = (castShadow ?? true) && !surf.emissive;
      // Keyed by material object, so aliased ids (pipe → steel) share a draw call.
      const key = `${surf.material.uuid}|${shadow}`;
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = { surf, shadow, name: id, geos: [] }));
      if (surf.material.vertexColors) tintGeometry(g, surf.tint ?? WHITE);
      b.geos.push(g);
    };
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const boxGeo = (b: BoxDef, tile: number) => {
      const g = worldUvBox(b.size, tile);
      if (b.rot) q.set(b.rot[0], b.rot[1], b.rot[2], b.rot[3]);
      else q.identity();
      m4.compose(new THREE.Vector3(b.pos[0], b.pos[1], b.pos[2]), q, one);
      return g.applyMatrix4(m4);
    };
    for (const b of map.boxes) if (!b.hidden) push(b.mat, b.shadow, boxGeo(b, mats.get(b.mat).tile));
    for (const c of map.cylinders ?? []) if (!c.hidden) push(c.mat, c.shadow, worldUvCylinder(c, mats.get(c.mat).tile));
    // Post-lamp housings join the trim bucket.
    for (const l of map.lamps) {
      if (l.kind !== "post") continue;
      const head: BoxDef = { pos: [l.pos.x, l.pos.y + 0.05, l.pos.z], size: [1.1, 0.22, 0.6], mat: "trim" };
      push("trim", true, boxGeo(head, mats.get("trim").tile));
    }

    for (const { surf, shadow, name, geos } of buckets.values()) {
      const merged = mergeGeometries(geos, false);
      for (const g of geos) g.dispose();
      if (!merged) continue;
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, surf.material);
      mesh.castShadow = shadow;
      mesh.receiveShadow = !surf.emissive;
      mesh.matrixAutoUpdate = false;
      mesh.name = `map:${name}`;
      this.group.add(mesh);
    }

    // Scanned models: part of the map group, so the ambient field bakes them.
    for (const r of buildScans(map, mats)) this.group.add(r);
    this.buildLamps(map);
    this.buildDecals(map, mats);
    this.group.updateMatrixWorld(true);
  }

  /** Every floor decal in one instanced, alpha-blended draw call. */
  private buildDecals(map: MapDef, mats: MaterialLibrary) {
    // Clean look (DEADSHOT-style plain maps): only painted guide lines and arrows; no grime,
    // stains, cracks, puddles, scorch or tyre marks, and no wall stencils.
    const list = (map.decals ?? []).filter((d) => PLAIN_DECALS.has(d.kind));
    if (!list.length) return;
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    const cells = new Float32Array(list.length * 2);
    const mat = new THREE.MeshStandardMaterial({
      map: mats.tex.decalAtlas(),
      roughness: 1,
      metalness: 0,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.halAO = ambientUniforms.halAO;
      shader.uniforms.halAOExt = ambientUniforms.halAOExt;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec2 iDecal;\nvarying float vDecalRough;\nvarying vec3 vHalWorld;")
        .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvHalWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;")
        .replace(
          "#include <uv_vertex>",
          `#include <uv_vertex>
vMapUv = (uv + vec2(mod(iDecal.x, 4.0), floor(iDecal.x / 4.0))) * 0.25;
vDecalRough = iDecal.y;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\nvarying float vDecalRough;\nvarying vec3 vHalWorld;\n${ambientParsGLSL}`)
        .replace("#include <aomap_fragment>", `#include <aomap_fragment>\n${ambientApply()}`)
        .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = vDecalRough;")
        // The sky probe has no walls in it, so a glossy puddle would mirror open
        // sky even under a roof. (material.envMapIntensity is overridden by
        // scene.environmentIntensity, hence the shader-side scale.)
        .replace("#include <lights_fragment_maps>", "#include <lights_fragment_maps>\nradiance *= 0.12;");
    };
    mat.customProgramCacheKey = () => "hal-decal-2";
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const col = new THREE.Color();
    list.forEach((d, i) => {
      q.setFromAxisAngle(up, d.yaw);
      if (d.vertical) q.multiply(STAND_UP);
      m4.compose(new THREE.Vector3(d.pos[0], d.pos[1], d.pos[2]), q, new THREE.Vector3(d.size[0], 1, d.size[1]));
      mesh.setMatrixAt(i, m4);
      mesh.setColorAt(i, col.setHex(d.color ?? 0xffffff));
      cells[i * 2] = DECAL_CELLS[d.kind].cell;
      cells[i * 2 + 1] = DECAL_CELLS[d.kind].rough;
    });
    geo.setAttribute("iDecal", new THREE.InstancedBufferAttribute(cells, 2));
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.renderOrder = 1;
    mesh.matrixAutoUpdate = false;
    mesh.computeBoundingSphere();
    mesh.name = "map:decals";
    this.fx.push(mesh);
    this.group.add(mesh);
  }

  /** Point lights where requested; post-lamp panels and light cones merged per colour. */
  private buildLamps(map: MapDef) {
    const panels = new Map<number, THREE.BufferGeometry[]>();
    const cones = new Map<number, THREE.BufferGeometry[]>();
    const at = (geos: Map<number, THREE.BufferGeometry[]>, color: number, g: THREE.BufferGeometry) => {
      if (!geos.has(color)) geos.set(color, []);
      geos.get(color)!.push(g);
    };
    for (const l of map.lamps) {
      if (l.light) {
        const light = new THREE.PointLight(new THREE.Color(l.color), l.intensity, l.range, 1.6);
        light.position.set(l.pos.x, l.pos.y - (l.kind === "post" ? 0.4 : 0), l.pos.z);
        light.castShadow = false;
        this.group.add(light);
        this.lamps.push({ light, baseIntensity: l.intensity });
      }
      if (l.kind !== "post") continue;
      const panel = new THREE.PlaneGeometry(0.95, 0.45);
      panel.rotateX(Math.PI / 2);
      panel.translate(l.pos.x, l.pos.y - 0.065, l.pos.z);
      at(panels, l.color, panel);
      // Fake volumetric light cone.
      const h = l.pos.y - 0.1;
      const cone = new THREE.ConeGeometry(1, 1, 24, 1, true);
      cone.translate(0, -0.5, 0);
      cone.scale(3.2, h, 3.2);
      cone.translate(l.pos.x, l.pos.y - 0.08, l.pos.z);
      at(cones, l.color, cone);
    }
    const merge = (geos: THREE.BufferGeometry[]) => {
      const m = mergeGeometries(geos, false)!;
      for (const g of geos) g.dispose();
      m.computeBoundingSphere();
      return m;
    };
    for (const [color, geos] of panels) {
      const mat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: color, emissiveIntensity: 2.0 });
      const mesh = new THREE.Mesh(merge(geos), mat);
      mesh.matrixAutoUpdate = false;
      mesh.name = "map:lampPanels";
      this.group.add(mesh);
    }
    for (const [color, geos] of cones) {
      const mesh = new THREE.Mesh(
        merge(geos),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.055,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
          fog: true,
        }),
      );
      mesh.renderOrder = 2;
      mesh.matrixAutoUpdate = false;
      mesh.name = "map:lampCones";
      this.cones.push(mesh);
      this.fx.push(mesh);
      this.group.add(mesh);
    }
  }

  /** Free this view's geometry and its own materials (library materials are shared). */
  dispose(shared: Set<THREE.Material>) {
    this.group.removeFromParent();
    // Map models stay loaded for the next visit: detach them before releasing the rest.
    for (const c of [...this.group.children]) if (c.userData.shared) this.group.remove(c);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
      for (const mm of mats) if (!shared.has(mm)) mm.dispose();
    });
  }

  /** Quality decides whether point lights and light cones contribute. */
  update(_time: number, lightsEnabled: boolean, volumetrics: boolean) {
    for (const c of this.cones) c.visible = volumetrics;
    // Toggling visibility (not intensity) removes the per-fragment cost entirely.
    for (const l of this.lamps) l.light.visible = lightsEnabled;
  }
}
