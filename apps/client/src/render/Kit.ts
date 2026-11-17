import * as THREE from "three";
import { ambientApply, ambientParsGLSL, ambientUniforms } from "./AmbientField";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

/** Physically-based surface definitions shared by weapons and characters. */
export interface Surface {
  color: number;
  roughness: number;
  metalness: number;
  /** 0..1 camouflage fabric amount (characters only). */
  camo?: number;
  emissive?: number;
}

export const SURF = {
  anodized: { color: 0x2c2e31, roughness: 0.46, metalness: 0.65 },
  steel: { color: 0x3d4043, roughness: 0.32, metalness: 0.92 },
  darkSteel: { color: 0x1c1d1f, roughness: 0.4, metalness: 0.85 },
  polymer: { color: 0x1d1e20, roughness: 0.78, metalness: 0.02 },
  polymerTan: { color: 0x8a7a5c, roughness: 0.8, metalness: 0.02 },
  rubber: { color: 0x151515, roughness: 0.95, metalness: 0 },
  glass: { color: 0x0a1418, roughness: 0.05, metalness: 0.95 },
  brass: { color: 0xb08a3a, roughness: 0.3, metalness: 1 },
  reticle: { color: 0x000000, roughness: 1, metalness: 0, emissive: 0xff3b1f },
} satisfies Record<string, Surface>;

type V3 = [number, number, number];

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpE = new THREE.Euler();

/**
 * Geometry accumulator: parts are added with a surface and an optional
 * "part" name (animated sub-assemblies), then merged so a whole weapon or
 * character costs one draw call per part.
 */
export class Kit {
  private items: { geo: THREE.BufferGeometry; surf: Surface; part: string }[] = [];

  /** `low`: third-person LOD — plain boxes, fewer segments, no bevels or slot rows. */
  constructor(readonly low = false) {}

  add(geo: THREE.BufferGeometry, surf: Surface, pos: V3 = [0, 0, 0], rot: V3 = [0, 0, 0], part = "static", scale: V3 = [1, 1, 1]) {
    let g = geo.clone();
    for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal" && k !== "uv") g.deleteAttribute(k);
    if (!g.getAttribute("uv")) g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(g.getAttribute("position").count * 2), 2));
    // Keep everything indexed: far fewer vertex-shader invocations than flat triangles.
    if (!g.index) g = mergeVertices(g, 1e-5);
    tmpE.set(rot[0], rot[1], rot[2]);
    tmpQ.setFromEuler(tmpE);
    tmpM.compose(new THREE.Vector3(...pos), tmpQ, new THREE.Vector3(...scale));
    g.applyMatrix4(tmpM);
    this.items.push({ geo: g, surf, part });
    return this;
  }

  box(w: number, h: number, d: number, surf: Surface, pos: V3, rot: V3 = [0, 0, 0], part = "static", radius = -1) {
    const r = radius < 0 ? Math.min(w, h, d) * 0.18 : radius;
    const g = r > 0.0008 && !this.low ? new RoundedBoxGeometry(w, h, d, 2, r) : new THREE.BoxGeometry(w, h, d);
    return this.add(g, surf, pos, rot, part);
  }

  /** Cylinder along the weapon's Z axis. */
  tube(r: number, len: number, surf: Surface, pos: V3, part = "static", seg = 16, r2 = r) {
    const g = new THREE.CylinderGeometry(r2, r, len, this.low ? Math.min(seg, 8) : seg, 1);
    g.rotateX(Math.PI / 2);
    return this.add(g, surf, pos, [0, 0, 0], part);
  }

  /**
   * Side-profile extrusion: `pts` are [forward, up] pairs (forward = -Z),
   * extruded symmetrically along X with a small bevel — gives realistic
   * receiver / stock / grip silhouettes.
   */
  profile(pts: [number, number][], thickness: number, surf: Surface, pos: V3 = [0, 0, 0], part = "static", holes: [number, number][][] = [], bevel = 0.0018) {
    if (this.low) bevel = 0;
    const shape = new THREE.Shape(pts.map(([f, u]) => new THREE.Vector2(f, u)));
    for (const h of holes) shape.holes.push(new THREE.Path(h.map(([f, u]) => new THREE.Vector2(f, u))));
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: Math.max(0.0005, thickness - bevel * 2),
      bevelEnabled: bevel > 0,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: 1,
      curveSegments: 6,
    });
    g.translate(0, 0, -(thickness - bevel * 2) / 2);
    g.rotateY(Math.PI / 2); // shape x (forward) → -Z, extrusion → X
    g.computeVertexNormals();
    return this.add(g, surf, pos, [0, 0, 0], part);
  }

  /** Tapered cylinder (r0 at `from`, r1 at `to`). */
  limb(from: V3, to: V3, r0: number, r1: number, surf: Surface, part = "static", seg = 12) {
    const a = new THREE.Vector3(...from),
      b = new THREE.Vector3(...to);
    const len = a.distanceTo(b);
    const g = new THREE.CylinderGeometry(r1, r0, len, seg, 1);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    g.applyQuaternion(q);
    const m = a.add(b).multiplyScalar(0.5);
    return this.add(g, surf, [m.x, m.y, m.z], [0, 0, 0], part);
  }

  /** Capsule between two points (fingers, straps, rounded limbs). */
  capsule(from: V3, to: V3, r: number, surf: Surface, part = "static") {
    const a = new THREE.Vector3(...from),
      b = new THREE.Vector3(...to);
    const len = Math.max(0.0001, a.distanceTo(b));
    const g = new THREE.CapsuleGeometry(r, len, 3, 8);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    g.applyQuaternion(q);
    const m = a.add(b).multiplyScalar(0.5);
    return this.add(g, surf, [m.x, m.y, m.z], [0, 0, 0], part);
  }

  /** Ellipsoid (heads, pads, rounded gear). */
  blob(rx: number, ry: number, rz: number, surf: Surface, pos: V3, rot: V3 = [0, 0, 0], part = "static", ws = 14, hs = 10) {
    return this.add(new THREE.SphereGeometry(1, ws, hs), surf, pos, rot, part, [rx, ry, rz]);
  }

  /** Repeated thin slots/serrations along Z. */
  slots(count: number, from: number, step: number, w: number, h: number, d: number, surf: Surface, x: number, y: number, part = "static") {
    if (this.low) return this; // sub-pixel detail at third-person distances
    for (let i = 0; i < count; i++) this.box(w, h, d, surf, [x, y, from - i * step], [0, 0, 0], part, 0);
    return this;
  }

  parts(): string[] {
    return [...new Set(this.items.map((i) => i.part))];
  }

  /** Merge one part into a geometry carrying colour + surface attributes. */
  mergedPart(part: string): THREE.BufferGeometry | null {
    const list = this.items.filter((i) => i.part === part);
    if (!list.length) return null;
    const geos = list.map(({ geo, surf }) => {
      const n = geo.getAttribute("position").count;
      const col = new Float32Array(n * 3);
      const srf = new Float32Array(n * 3);
      const em = new Float32Array(n * 3);
      const c = new THREE.Color(surf.color);
      const e = new THREE.Color(surf.emissive ?? 0);
      for (let i = 0; i < n; i++) {
        col[i * 3] = c.r;
        col[i * 3 + 1] = c.g;
        col[i * 3 + 2] = c.b;
        srf[i * 3] = surf.roughness;
        srf[i * 3 + 1] = surf.metalness;
        srf[i * 3 + 2] = surf.camo ?? 0;
        em[i * 3] = e.r;
        em[i * 3 + 1] = e.g;
        em[i * 3 + 2] = e.b;
      }
      const g = geo.clone();
      g.setAttribute("color", new THREE.BufferAttribute(col, 3));
      g.setAttribute("aSurf", new THREE.BufferAttribute(srf, 3));
      g.setAttribute("aEmissive", new THREE.BufferAttribute(em, 3));
      return g;
    });
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    merged?.computeBoundingSphere();
    return merged;
  }

  dispose() {
    for (const i of this.items) i.geo.dispose();
    this.items = [];
  }
}

const noiseTex = (() => {
  let t: THREE.DataTexture | null = null;
  return () => {
    if (t) return t;
    const n = 64;
    const d = new Uint8Array(n * n * 4);
    let s = 9876;
    for (let i = 0; i < n * n; i++) {
      s = (s * 16807) % 2147483647;
      const v = 200 + ((s / 2147483647) * 55) | 0;
      d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
      d[i * 4 + 3] = 255;
    }
    t = new THREE.DataTexture(d, n, n);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.needsUpdate = true;
    return t;
  };
})();

/** Soft tileable grain (128², blurred) for tri-planar micro-bump on weapon surfaces. */
let detailTex: THREE.DataTexture | null = null;
const detailTexture = () => {
  if (detailTex) return detailTex;
  const n = 128;
  const raw = new Float32Array(n * n);
  let s = 424242;
  for (let i = 0; i < raw.length; i++) {
    s = (s * 16807) % 2147483647;
    raw[i] = s / 2147483647;
  }
  const d = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let a = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) a += raw[((y + dy + n) % n) * n + ((x + dx + n) % n)];
      const v = Math.round((a / 9) * 255);
      const i = (y * n + x) * 4;
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
  detailTex = new THREE.DataTexture(d, n, n);
  detailTex.wrapS = detailTex.wrapT = THREE.RepeatWrapping;
  detailTex.magFilter = THREE.LinearFilter;
  detailTex.minFilter = THREE.LinearMipmapLinearFilter;
  detailTex.generateMipmaps = true;
  detailTex.needsUpdate = true;
  return detailTex;
};

export interface SurfaceMaterialOptions {
  /** Camouflage texture sampled tri-planar in bind space (characters). */
  camo?: THREE.Texture | null;
  /** Fabric weave normal-ish modulation. */
  fabric?: boolean;
  /** Enable the per-instance dissolve (death) uniform. */
  dissolve?: boolean;
  /** First-person close-ups: tri-planar micro-bump (polymer stipple, machined metal) and edge wear. */
  detail?: boolean;
  /** World-space objects: darken indirect light from the baked sky-visibility field. */
  ambient?: boolean;
}

/**
 * One MeshStandardMaterial that reads colour, roughness, metalness, camo
 * amount and emissive per vertex — so a fully detailed weapon or character
 * renders in a single draw call. Clones share one compiled program.
 */
export const surfaceMaterial = (opts: SurfaceMaterialOptions = {}) => {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1, roughnessMap: noiseTex() });
  const dissolve = { value: 0 };
  m.userData.dissolve = dissolve;
  const key = `hal-surf-${opts.camo ? 1 : 0}-${opts.dissolve ? 1 : 0}-${opts.detail ? 1 : 0}-${opts.ambient ? 1 : 0}`;
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uDissolve = dissolve;
    if (opts.camo) shader.uniforms.uCamo = { value: opts.camo };
    if (opts.detail) shader.uniforms.uDetail = { value: detailTexture() };
    if (opts.ambient) {
      shader.uniforms.halAO = ambientUniforms.halAO;
      shader.uniforms.halAOExt = ambientUniforms.halAOExt;
    }
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec3 aSurf;
attribute vec3 aEmissive;
varying vec3 vSurf;
varying vec3 vEmis;
varying vec3 vBindPos;
varying vec3 vBindNrm;
${opts.ambient ? "varying vec3 vHalWorld;" : ""}`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vSurf = aSurf; vEmis = aEmissive; vBindPos = position; vBindNrm = normal;`,
      )
      .replace("#include <worldpos_vertex>", `#include <worldpos_vertex>\n${opts.ambient ? "vHalWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;" : ""}`);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vSurf;
varying vec3 vEmis;
varying vec3 vBindPos;
varying vec3 vBindNrm;
uniform float uDissolve;
${opts.camo ? "uniform sampler2D uCamo;" : ""}
${opts.detail ? "uniform sampler2D uDetail;" : ""}
${opts.ambient ? `varying vec3 vHalWorld;\n${ambientParsGLSL}` : ""}
float halH(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
${
  opts.dissolve
    ? `if (uDissolve > 0.0) { if (halH(floor(vBindPos * 60.0)) < uDissolve) discard; }`
    : ""
}
${
  opts.camo
    ? `if (vSurf.z > 0.0) {
  vec3 bw = abs(normalize(vBindNrm)); bw = bw / (bw.x + bw.y + bw.z);
  vec3 p = vBindPos * 4.2;
  vec3 camo = texture2D(uCamo, p.yz).rgb * bw.x + texture2D(uCamo, p.xz).rgb * bw.y + texture2D(uCamo, p.xy).rgb * bw.z;
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * camo * 2.1, vSurf.z);
}`
    : ""
}`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
roughnessFactor = clamp(vSurf.x * (0.85 + 0.3 * roughnessFactor), 0.04, 1.0);
${
  opts.detail
    ? `// Edge wear: bevels (where the normal turns fast on screen) are polished and lighter.
float halCurv = clamp(length(fwidth(normalize(vNormal))) * 4.0, 0.0, 1.0);
float halWear = smoothstep(0.3, 0.8, halCurv) * (1.0 - vSurf.z);
if (vSurf.y > 0.5) {
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.34, 0.35, 0.37), halWear * 0.55);
  roughnessFactor = max(0.12, roughnessFactor - halWear * 0.18);
} else {
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.9 + 0.012, halWear * 0.5);
}`
    : ""
}`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
${
  opts.detail
    ? `{
  // Tri-planar micro-bump in bind space (polymer stipple, finer grain on metal, weave on fabric).
  vec3 bw = abs(normalize(vBindNrm)); bw /= (bw.x + bw.y + bw.z);
  float sc = vSurf.z > 0.0 ? 140.0 : vSurf.y > 0.5 ? 110.0 : 70.0;
  vec3 p = vBindPos * sc;
  float hgt = texture2D(uDetail, p.yz).r * bw.x + texture2D(uDetail, p.xz).r * bw.y + texture2D(uDetail, p.xy).r * bw.z;
  float bumpScale = vSurf.y > 0.5 ? 0.00007 : 0.00016;
  vec2 dHd = vec2(dFdx(hgt), dFdy(hgt)) * bumpScale;
  vec3 sX = dFdx(-vViewPosition);
  vec3 sY = dFdy(-vViewPosition);
  vec3 R1 = cross(sY, normal);
  vec3 R2 = cross(normal, sX);
  float det = dot(sX, R1) * faceDirection;
  vec3 grad = sign(det) * (dHd.x * R1 + dHd.y * R2);
  normal = normalize(abs(det) * normal - grad);
}`
    : ""
}`,
      )
      .replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>\nmetalnessFactor = vSurf.y;`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\ntotalEmissiveRadiance += vEmis * 2.5;`)
      .replace("#include <aomap_fragment>", `#include <aomap_fragment>\n${opts.ambient ? ambientApply(0.65) : ""}`);
  };
  m.customProgramCacheKey = () => key;
  return m;
};

/**
 * Generic four-tone arid camouflage (blotch layers at three scales),
 * tileable, 256². Multiplied into fabric surfaces tri-planar.
 */
let camoTex: THREE.CanvasTexture | null = null;
export const camoTexture = () => {
  if (camoTex) return camoTex;
  const s = 256;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#8e8770";
  ctx.fillRect(0, 0, s, s);
  let seed = 4242;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const layers: [string, number, number][] = [
    ["#76705a", 34, 24],
    ["#5f5d47", 28, 18],
    ["#4c4636", 22, 13],
    ["#a39a80", 16, 9],
  ];
  for (const [col, count, size] of layers) {
    ctx.fillStyle = col;
    for (let i = 0; i < count; i++) {
      const x = rnd() * s,
        y = rnd() * s;
      for (const ox of [-s, 0, s])
        for (const oy of [-s, 0, s]) {
          ctx.beginPath();
          const r = size * (0.6 + rnd() * 0.8);
          for (let a = 0; a < Math.PI * 2; a += 0.6) {
            const rr = r * (0.6 + rnd() * 0.5);
            const px = x + ox + Math.cos(a) * rr * 1.4,
              py = y + oy + Math.sin(a) * rr;
            if (a === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fill();
        }
    }
  }
  // Fabric weave.
  const img = ctx.getImageData(0, 0, s, s);
  for (let y = 0; y < s; y++)
    for (let x = 0; x < s; x++) {
      const i = (y * s + x) * 4;
      const w = ((x + y) % 2 === 0 ? 6 : -6) + (rnd() - 0.5) * 10;
      img.data[i] = Math.max(0, Math.min(255, img.data[i] + w));
      img.data[i + 1] = Math.max(0, Math.min(255, img.data[i + 1] + w));
      img.data[i + 2] = Math.max(0, Math.min(255, img.data[i + 2] + w));
    }
  ctx.putImageData(img, 0, 0);
  camoTex = new THREE.CanvasTexture(c);
  camoTex.wrapS = camoTex.wrapT = THREE.RepeatWrapping;
  camoTex.colorSpace = THREE.SRGBColorSpace;
  camoTex.anisotropy = 4;
  return camoTex;
};
