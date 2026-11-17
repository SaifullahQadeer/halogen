import * as THREE from "three";
import { Pass, FullScreenQuad } from "three/addons/postprocessing/Pass.js";

/**
 * The single full-screen pass at the end of the frame. On integrated GPUs
 * every extra full-screen pass costs 1–2.5 ms, so tone mapping, sRGB
 * output, FXAA and the cinematic grade are fused into one shader:
 *  - ACES filmic tone mapping (same curve/exposure as three.js)
 *  - optional FXAA on the tone-mapped image
 *  - optional grade: contrast curve, split tone, vignette, film grain,
 *    damage pulse (desaturation, red edges, chromatic fringe)
 */
const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const fragmentShader = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform vec2 uInvRes;
  uniform float uExposure, uTime, uDamage, uLowHealth, uSharpen;
  varying vec2 vUv;

  vec3 RRTAndODTFit(vec3 v) {
    vec3 a = v * (v + 0.0245786) - 0.000090537;
    vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
    return a / b;
  }
  vec3 toneMap(vec3 color) {
    const mat3 ACESInputMat = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
    const mat3 ACESOutputMat = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
    color *= uExposure / 0.6;
    color = ACESInputMat * color;
    color = RRTAndODTFit(color);
    color = ACESOutputMat * color;
    color = clamp(color, 0.0, 1.0);
    // linear → sRGB
    return mix(color * 12.92, pow(color, vec3(0.41666)) * 1.055 - 0.055, step(0.0031308, color));
  }
  vec3 hdr(vec2 uv) { return texture2D(tDiffuse, uv).rgb; }
  vec3 tap(vec2 uv) { return toneMap(hdr(uv)); }
  float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
  /** Cheap perceptual luma of an HDR sample (no tone-map per tap). */
  float lumaH(vec3 c) { float l = dot(c, vec3(0.2126, 0.7152, 0.0722)) * uExposure; return l / (1.0 + l); }

  #ifdef USE_FXAA
  // FXAA in HDR space with compressed luma: one tone-map per pixel instead of nine.
  vec3 fxaa(vec2 uv) {
    vec3 rgbM = hdr(uv);
    vec3 rgbNW = hdr(uv + vec2(-0.5, -0.5) * uInvRes);
    vec3 rgbNE = hdr(uv + vec2(0.5, -0.5) * uInvRes);
    vec3 rgbSW = hdr(uv + vec2(-0.5, 0.5) * uInvRes);
    vec3 rgbSE = hdr(uv + vec2(0.5, 0.5) * uInvRes);
    float lNW = lumaH(rgbNW), lNE = lumaH(rgbNE), lSW = lumaH(rgbSW), lSE = lumaH(rgbSE), lM = lumaH(rgbM);
    float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
    float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
    if (lMax - lMin < max(0.0312, lMax * 0.125)) return rgbM; // flat area: skip
    vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
    float reduce = max((lNW + lNE + lSW + lSE) * 0.03125, 1.0 / 128.0);
    float rcpMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + reduce);
    dir = clamp(dir * rcpMin, -8.0, 8.0) * uInvRes;
    vec3 a = 0.5 * (hdr(uv + dir * (1.0 / 3.0 - 0.5)) + hdr(uv + dir * (2.0 / 3.0 - 0.5)));
    vec3 b = a * 0.5 + 0.25 * (hdr(uv - dir * 0.5) + hdr(uv + dir * 0.5));
    float lB = lumaH(b);
    return (lB < lMin || lB > lMax) ? a : b;
  }
  #endif

  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + uTime * 7.0) * 43758.5453); }

  void main() {
    vec2 uv = vUv;
    vec2 c = uv - 0.5;
    float r2 = dot(c, c);
    vec3 col;
    #ifdef USE_GRADE
    if (uDamage > 0.02) {
      float f = uDamage * 0.016 * r2;
      col = vec3(tap(uv + c * f).r, tap(uv).g, tap(uv - c * f).b);
    } else
    #endif
    {
      #ifdef USE_FXAA
      col = toneMap(fxaa(uv));
      #else
      col = tap(uv);
      #endif
    }
    // Contrast-adaptive sharpening (AMD CAS, luma) one source texel out: puts back
    // the detail FXAA and the dynamic-resolution upscale soften, without halos.
    {
      float lM = lumaH(hdr(uv));
      float lN = lumaH(hdr(uv + vec2(0.0, uInvRes.y)));
      float lS = lumaH(hdr(uv - vec2(0.0, uInvRes.y)));
      float lE = lumaH(hdr(uv + vec2(uInvRes.x, 0.0)));
      float lW = lumaH(hdr(uv - vec2(uInvRes.x, 0.0)));
      float mn = min(lM, min(min(lN, lS), min(lE, lW)));
      float mx = max(lM, max(max(lN, lS), max(lE, lW)));
      float amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 1e-4), 0.0, 1.0));
      float w = -amp / mix(8.0, 4.5, uSharpen);
      float lSharp = (lM + w * (lN + lS + lE + lW)) / (1.0 + 4.0 * w);
      col *= clamp(lSharp / max(lM, 1e-4), 0.7, 1.4);
    }
    #ifdef USE_GRADE
    col = mix(col, col * col * (3.0 - 2.0 * col), 0.2);
    float l = luma(col);
    col += mix(vec3(-0.012, 0.0, 0.018), vec3(0.02, 0.008, -0.012), smoothstep(0.15, 0.75, l));
    float hurt = clamp(uDamage * 0.8 + uLowHealth * 0.5, 0.0, 1.0);
    col = mix(col, vec3(l), hurt * 0.45);
    col += vec3(0.35, 0.0, 0.02) * hurt * smoothstep(0.08, 0.5, r2);
    col *= 1.0 - smoothstep(0.22, 0.75, r2) * 0.14;
    col += (hash(uv * 1024.0) - 0.5) * 0.006 * (1.0 - l * 0.6);
    #endif
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }`;

export class FinalPass extends Pass {
  private readonly quad: FullScreenQuad;
  private readonly material: THREE.ShaderMaterial;
  private damage = 0;

  constructor(opts: { fxaa: boolean; grade: boolean; exposure: number }) {
    super();
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uInvRes: { value: new THREE.Vector2(1, 1) },
        uExposure: { value: opts.exposure },
        uTime: { value: 0 },
        uDamage: { value: 0 },
        uLowHealth: { value: 0 },
        uSharpen: { value: 0.4 },
      },
      defines: { ...(opts.fxaa ? { USE_FXAA: "" } : {}), ...(opts.grade ? { USE_GRADE: "" } : {}) },
      vertexShader,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  hurt(amount: number) {
    this.damage = Math.min(1, this.damage + amount);
  }
  setSharpen(v: number) {
    this.material.uniforms.uSharpen.value = v;
  }
  setLowHealth(v: number) {
    this.material.uniforms.uLowHealth.value = v;
  }
  update(time: number) {
    this.material.uniforms.uTime.value = time % 100;
    this.damage = Math.max(0, this.damage - 0.035);
    this.material.uniforms.uDamage.value = this.damage;
  }

  override setSize(width: number, height: number) {
    (this.material.uniforms.uInvRes.value as THREE.Vector2).set(1 / width, 1 / height);
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    this.material.uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  override dispose() {
    this.material.dispose();
    this.quad.dispose();
  }
}
