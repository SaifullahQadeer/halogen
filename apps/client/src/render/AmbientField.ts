import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";

/**
 * Baked sky visibility for the static map, from a top-down height field.
 *
 * At load the map is rendered from above into a height texture, then a
 * horizon search (HBAO on a height field) gives, per texel, how much sky the
 * top surface can see. Materials sample it to darken *indirect* light only:
 * the base of walls and props, alleys between containers, and anything under
 * a roof or overhang (tunnels, under the bridge) — the depth cue the scene
 * was missing. One texture fetch per pixel; no runtime passes.
 *
 * A CPU copy answers "is the player under cover / in the sun's shadow" so the
 * first-person weapon (rendered in its own scene) is lit consistently.
 */
const N = 1024;

/** Shared by every material that reads the field; the value is swapped after baking. */
export const ambientUniforms = {
  halAO: { value: placeholder() as THREE.Texture },
  halAOExt: { value: 44 },
};

function placeholder() {
  // Height 0, full sky visibility.
  const t = new THREE.DataTexture(new Uint8Array([0, 255, 0, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
}

export const ambientParsGLSL = /* glsl */ `
uniform sampler2D halAO;
uniform float halAOExt;
`;

/**
 * Applies the field to `reflectedLight` (insert after <aomap_fragment>).
 * Needs `vHalWorld` (world position) and `vNormal` (view-space normal).
 * `shelter` = indirect light left under full cover (characters keep more, so
 * enemies stay readable in tunnels).
 */
export const ambientApply = (shelter = 0.42) => /* glsl */ `
{
  vec3 halN = inverseTransformDirection( normalize( vNormal ), viewMatrix );
  float halUp = smoothstep( 0.55, 0.9, halN.y );
  // Walls look at the ground just in front of them.
  vec2 halP = vHalWorld.xz + ( 1.0 - halUp ) * halN.xz * 0.45;
  vec2 halUv = vec2( halP.x + halAOExt, halAOExt - halP.y ) / ( 2.0 * halAOExt );
  vec2 halHV = texture2D( halAO, halUv ).rg;
  float halAbove = vHalWorld.y - halHV.x;
  // Under a roof / overhang: the open sky is gone. High, narrow things (gantry
  // beams, wall pipes) barely shade the ground, so cover fades out above ~4 m.
  float halCover = smoothstep( -0.3, -1.1, halAbove ) * ( 1.0 - smoothstep( -3.8, -6.5, halAbove ) );
  // Ground occlusion fades out up the wall.
  float halVis = mix( halHV.y, 1.0, smoothstep( 0.0, 2.6, halAbove ) );
  halVis = mix( halVis, ${shelter.toFixed(2)}, halCover );
  reflectedLight.indirectDiffuse *= halVis;
  reflectedLight.indirectSpecular *= mix( 1.0, halVis * halVis, 0.85 );
}
`;

const quadVS = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export class AmbientField {
  readonly ext: number;
  private target: THREE.WebGLRenderTarget | null = null;
  private heights: Float32Array | null = null;
  private vis: Float32Array | null = null;

  constructor(ext: number) {
    this.ext = ext;
  }

  get texture() {
    return this.target?.texture ?? null;
  }

  /** Render the height field, run the horizon search, blur, read back. */
  bake(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
    const E = this.ext;
    const opts = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, depthBuffer: true };
    const hRT = new THREE.WebGLRenderTarget(N, N, opts);
    const aRT = new THREE.WebGLRenderTarget(N, N, { ...opts, depthBuffer: false });

    // 1) Height of the highest surface per texel (layer 0 only: no FX, sky, decals).
    const cam = new THREE.OrthographicCamera(-E, E, E, -E, 1, 260);
    cam.position.set(0, 140, 0);
    cam.up.set(0, 0, -1);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    cam.layers.set(0);
    const heightMat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        varying float vY;
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          vY = w.y;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        varying float vY;
        void main() { gl_FragColor = vec4(vY, 0.0, 0.0, 1.0); }`,
    });
    const prevOverride = scene.overrideMaterial;
    const prevTarget = renderer.getRenderTarget();
    const prevShadow = renderer.shadowMap.needsUpdate;
    const prevClear = renderer.getClearColor(new THREE.Color());
    const prevAlpha = renderer.getClearAlpha();
    const prevAuto = renderer.autoClear;
    const prevBg = scene.background;
    const prevFog = scene.fog;
    // The override shader has no instancing: keep instanced meshes (skyline, FX) out.
    const hidden: THREE.Object3D[] = [];
    scene.traverse((o) => {
      if ((o as THREE.InstancedMesh).isInstancedMesh && o.visible) {
        hidden.push(o);
        o.visible = false;
      }
    });
    scene.overrideMaterial = heightMat;
    scene.background = null;
    scene.fog = null;
    renderer.shadowMap.needsUpdate = false;
    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 1);
    renderer.setRenderTarget(hRT);
    renderer.render(scene, cam);
    scene.overrideMaterial = prevOverride;
    scene.background = prevBg;
    scene.fog = prevFog;
    for (const o of hidden) o.visible = true;

    // 2) Horizon search: cosine-weighted sky visibility of each texel's top surface.
    const texel = (2 * E) / N;
    const aoMat = new THREE.ShaderMaterial({
      uniforms: { tH: { value: hRT.texture }, uExt: { value: E }, uTexel: { value: texel } },
      vertexShader: quadVS,
      fragmentShader: /* glsl */ `
        uniform sampler2D tH;
        uniform float uExt, uTexel;
        varying vec2 vUv;
        float H(vec2 uv) { return texture2D(tH, uv).r; }
        void main() {
          float h0 = H(vUv);
          float worldPerUv = 2.0 * uExt;
          float jitter = fract(sin(dot(vUv, vec2(12.9898, 78.233))) * 43758.5453);
          const int DIRS = 12;
          const int STEPS = 10;
          float occ = 0.0;
          for (int i = 0; i < DIRS; i++) {
            float a = (float(i) + jitter) * 6.2831853 / float(DIRS);
            vec2 dir = vec2(cos(a), sin(a));
            float maxS = 0.0;
            for (int k = 1; k <= STEPS; k++) {
              float t = float(k) / float(STEPS);
              float d = 7.0 * t * t + uTexel * 1.5;
              float dh = H(vUv + dir * (d / worldPerUv)) - h0;
              maxS = max(maxS, dh / sqrt(dh * dh + d * d));
            }
            occ += maxS * maxS; // cosine-weighted (Lambert) sky loss
          }
          float vis = 1.0 - occ / float(DIRS);
          gl_FragColor = vec4(h0, vis, 0.0, 1.0);
        }`,
    });
    const q1 = new FullScreenQuad(aoMat);
    renderer.setRenderTarget(aRT);
    q1.render(renderer);

    // 3) Small blur of the visibility channel (height kept sharp).
    const blurMat = new THREE.ShaderMaterial({
      uniforms: { tA: { value: aRT.texture }, uInv: { value: 1 / N } },
      vertexShader: quadVS,
      fragmentShader: /* glsl */ `
        uniform sampler2D tA;
        uniform float uInv;
        varying vec2 vUv;
        void main() {
          vec2 c = texture2D(tA, vUv).rg;
          float s = 0.0;
          for (int x = -2; x <= 2; x++)
            for (int y = -2; y <= 2; y++) s += texture2D(tA, vUv + vec2(float(x), float(y)) * uInv).g;
          gl_FragColor = vec4(c.r, s / 25.0, 0.0, 1.0);
        }`,
    });
    const q2 = new FullScreenQuad(blurMat);
    renderer.setRenderTarget(hRT);
    q2.render(renderer);

    // CPU copy (heights + visibility) for gameplay-side lighting queries.
    const raw = new Uint16Array(N * N * 4);
    renderer.readRenderTargetPixels(hRT, 0, 0, N, N, raw);
    const heights = new Float32Array(N * N);
    const vis = new Float32Array(N * N);
    const f = THREE.DataUtils.fromHalfFloat;
    for (let i = 0; i < N * N; i++) {
      heights[i] = f(raw[i * 4]);
      vis[i] = f(raw[i * 4 + 1]);
    }
    this.heights = heights;
    this.vis = vis;

    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.needsUpdate = prevShadow;
    renderer.setClearColor(prevClear, prevAlpha);
    renderer.autoClear = prevAuto;
    q1.dispose();
    q2.dispose();
    aoMat.dispose();
    blurMat.dispose();
    heightMat.dispose();
    aRT.dispose();
    this.target?.dispose();
    this.target = hRT;
    ambientUniforms.halAO.value = hRT.texture;
    ambientUniforms.halAOExt.value = E;
  }

  /** Index of the texel under world (x, z); -1 outside the field. Row 0 = +z edge (render-target bottom). */
  private index(x: number, z: number) {
    const u = (x + this.ext) / (2 * this.ext);
    const v = (this.ext - z) / (2 * this.ext);
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return -1;
    return Math.floor(v * N) * N + Math.floor(u * N);
  }

  heightAt(x: number, z: number) {
    const i = this.index(x, z);
    return i < 0 || !this.heights ? -1 : this.heights[i];
  }

  /** 1 when something solid is overhead (roof, bridge), 0 in the open. */
  coverAt(x: number, feetY: number, z: number) {
    const above = this.heightAt(x, z) - feetY;
    return THREE.MathUtils.smoothstep(above, 2.0, 2.6) * (1 - THREE.MathUtils.smoothstep(above, 4.5, 6.5));
  }

  /** Sky visibility at ground level around (x, z). */
  visibilityAt(x: number, z: number) {
    const i = this.index(x, z);
    return i < 0 || !this.vis ? 1 : this.vis[i];
  }

  /** Fraction of a few rays toward the sun that clear the height field. */
  sunVisibility(p: THREE.Vector3, sunDir: THREE.Vector3) {
    if (!this.heights) return 1;
    let lit = 0;
    const offsets = [
      [0, 0],
      [0.25, 0.1],
      [-0.2, 0.2],
    ];
    for (const [ox, oz] of offsets) {
      let blocked = false;
      for (let t = 0.4; t < 70; t += t < 6 ? 0.3 : 0.9) {
        const x = p.x + ox + sunDir.x * t,
          y = p.y + sunDir.y * t,
          z = p.z + oz + sunDir.z * t;
        if (y > 16) break;
        if (this.heightAt(x, z) > y) {
          blocked = true;
          break;
        }
      }
      if (!blocked) lit++;
    }
    return lit / offsets.length;
  }

  dispose() {
    this.target?.dispose();
    this.target = null;
  }
}
