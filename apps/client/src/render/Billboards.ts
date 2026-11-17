import * as THREE from "three";

/** Shared viewport height (drawing-buffer px), updated on resize. */
export const viewportUniform = { value: 1080 };

export interface BillboardOptions {
  max: number;
  /** World size (m) of each quad before the pixel cap. */
  size: number;
  /** Projected size cap in pixels (prevents near-camera overdraw blowups). */
  maxPx: number;
  color?: number;
  opacity?: number;
  /** Per-instance RGB colour attribute (sparks). */
  perInstanceColor?: boolean;
  /** Per-instance size multiplier + alpha (smoke/dust puffs). */
  perInstanceSizeAlpha?: boolean;
  /** Fade out within this distance of the camera (motes). */
  nearFade?: number;
  farFade?: number;
  additive?: boolean;
}

/**
 * Camera-facing particles as instanced quads. Replaces THREE.Points, whose
 * point sprites are emulated (slowly) on ANGLE/D3D11 — 70 embers cost ~5 ms
 * on an Intel HD 630 as points, ~0.1 ms as instanced quads.
 */
export class Billboards {
  readonly mesh: THREE.Mesh;
  readonly offsets: Float32Array;
  readonly colors: Float32Array | null;
  readonly sizeAlpha: Float32Array | null;
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly offsetAttr: THREE.InstancedBufferAttribute;
  private readonly colorAttr: THREE.InstancedBufferAttribute | null;
  private readonly saAttr: THREE.InstancedBufferAttribute | null;

  constructor(o: BillboardOptions) {
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = quad.index;
    this.geo.setAttribute("position", quad.getAttribute("position"));
    this.offsets = new Float32Array(o.max * 3);
    this.offsetAttr = new THREE.InstancedBufferAttribute(this.offsets, 3);
    this.offsetAttr.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute("iOffset", this.offsetAttr);
    if (o.perInstanceColor) {
      this.colors = new Float32Array(o.max * 3);
      this.colorAttr = new THREE.InstancedBufferAttribute(this.colors, 3);
      this.colorAttr.setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute("iColor", this.colorAttr);
    } else {
      this.colors = null;
      this.colorAttr = null;
    }
    if (o.perInstanceSizeAlpha) {
      this.sizeAlpha = new Float32Array(o.max * 2);
      this.saAttr = new THREE.InstancedBufferAttribute(this.sizeAlpha, 2);
      this.saAttr.setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute("iSA", this.saAttr);
    } else {
      this.sizeAlpha = null;
      this.saAttr = null;
    }
    this.geo.instanceCount = 0;
    const near = o.nearFade ?? 0;
    const far = o.farFade ?? 0;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(o.color ?? 0xffffff) },
        uOpacity: { value: o.opacity ?? 1 },
        uSize: { value: o.size },
        uMaxPx: { value: o.maxPx },
        uViewH: viewportUniform,
      },
      defines: {
        ...(o.perInstanceColor ? { PER_INSTANCE_COLOR: "" } : {}),
        ...(o.perInstanceSizeAlpha ? { PER_INSTANCE_SA: "" } : {}),
        ...(near > 0 ? { NEAR_FADE: near.toFixed(3) } : {}),
        ...(far > 0 ? { FAR_FADE: far.toFixed(3) } : {}),
      },
      vertexShader: /* glsl */ `
        attribute vec3 iOffset;
        #ifdef PER_INSTANCE_COLOR
        attribute vec3 iColor;
        #endif
        #ifdef PER_INSTANCE_SA
        attribute vec2 iSA;
        #endif
        uniform float uSize, uMaxPx, uViewH;
        varying vec2 vUv;
        varying vec3 vCol;
        varying float vA;
        void main() {
          vec4 mv = modelViewMatrix * vec4(iOffset, 1.0);
          float d = max(-mv.z, 0.01);
          float pxPerM = projectionMatrix[1][1] * uViewH * 0.5 / d;
          float size = uSize;
          #ifdef PER_INSTANCE_SA
          size *= iSA.x;
          #endif
          float s = min(size, uMaxPx / pxPerM);
          mv.xy += position.xy * s;
          vUv = position.xy;
          #ifdef PER_INSTANCE_COLOR
          vCol = iColor;
          #else
          vCol = vec3(1.0);
          #endif
          vA = 1.0;
          #ifdef PER_INSTANCE_SA
          vA = iSA.y;
          #endif
          #ifdef NEAR_FADE
          vA *= smoothstep(NEAR_FADE * 0.4, NEAR_FADE, d);
          #endif
          #ifdef FAR_FADE
          vA *= 1.0 - smoothstep(FAR_FADE * 0.7, FAR_FADE, d);
          #endif
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        varying vec3 vCol;
        varying float vA;
        void main() {
          float r = length(vUv) * 2.0;
          if (r > 1.0) discard;
          float f = 1.0 - r * r;
          gl_FragColor = vec4(uColor * vCol * f, uOpacity * vA * f);
        }`,
      transparent: true,
      depthWrite: false,
      blending: o.additive === false ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
  }

  set count(n: number) {
    this.geo.instanceCount = n;
  }
  get count() {
    return this.geo.instanceCount;
  }

  /** Flag the first `n` instances for upload. */
  commit(n = this.geo.instanceCount) {
    this.offsetAttr.addUpdateRange(0, n * 3);
    this.offsetAttr.needsUpdate = true;
    if (this.colorAttr) {
      this.colorAttr.addUpdateRange(0, n * 3);
      this.colorAttr.needsUpdate = true;
    }
    if (this.saAttr) {
      this.saAttr.addUpdateRange(0, n * 2);
      this.saAttr.needsUpdate = true;
    }
  }
}
