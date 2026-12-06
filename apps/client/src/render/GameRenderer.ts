import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { Pass } from "three/addons/postprocessing/Pass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import type { MapDef } from "@halogen/shared";
import type { Quality } from "../core/Settings";
import { buildEnvironment, type EnvironmentRig } from "./Environment";
import { MaterialLibrary } from "./Materials";
import { AmbientField } from "./AmbientField";
import { MapView } from "./MapView";
import { Effects } from "./Effects";
import { Viewmodel } from "./Viewmodel";
import { FinalPass } from "./GradePass";
import { viewportUniform } from "./Billboards";

interface QualityProfile {
  shadows: boolean;
  shadowSize: number;
  softShadows: boolean;
  /** Re-render the shadow map every N frames (map is static; only players move). */
  shadowEvery: number;
  bloom: boolean;
  msaa: number;
  /** Cheap post-process anti-aliasing (used where MSAA is too costly). */
  fxaa: boolean;
  maxPixelRatio: number;
  lamps: boolean;
  /** Fake volumetric light cones (additive overdraw). */
  volumetrics: boolean;
  /** Image-based reflections from the sky (PMREM). */
  reflections: boolean;
  /** Ambient particles (dust motes, embers, smoke). */
  atmosphere: number;
  /** Cinematic grade (vignette, film grain, contrast curve). */
  grade: boolean;
}

const PROFILES: Record<Quality, QualityProfile> = {
  low: { shadows: false, shadowSize: 1024, softShadows: false, shadowEvery: 1, bloom: false, msaa: 0, fxaa: false, maxPixelRatio: 1, lamps: false, volumetrics: false, reflections: false, atmosphere: 0.35, grade: false },
  medium: { shadows: true, shadowSize: 2048, softShadows: false, shadowEvery: 2, bloom: false, msaa: 0, fxaa: true, maxPixelRatio: 1, lamps: true, volumetrics: false, reflections: true, atmosphere: 0.7, grade: true },
  // volumetrics (lamp light cones) stay off: KILN is a daylight map and the cones read as fake in sunlight.
  high: { shadows: true, shadowSize: 4096, softShadows: true, shadowEvery: 1, bloom: false, msaa: 4, fxaa: false, maxPixelRatio: 2, lamps: true, volumetrics: false, reflections: true, atmosphere: 1, grade: true },
};

/** The presets with anti-aliasing off (Settings › Video › Anti-Aliasing). */
const NO_AA: Record<Quality, QualityProfile> = {
  low: { ...PROFILES.low, msaa: 0, fxaa: false },
  medium: { ...PROFILES.medium, msaa: 0, fxaa: false },
  high: { ...PROFILES.high, msaa: 0, fxaa: false },
};

/** Layer for things that must not write depth in the pre-pass (transparent FX, sky). */
export const FX_LAYER = 1;
/** Rigged operators: drawn in the colour pass and into sun shadows, skipped by the depth pre-pass. */
export const AVATAR_LAYER = 2;

/**
 * Opaque depth pre-pass + colour pass. On fill-limited GPUs this cuts
 * shading cost ~25%: every visible pixel is shaded exactly once.
 */
class PrepassRenderPass extends Pass {
  private readonly depthMat: THREE.MeshDepthMaterial;
  shadowEvery = 1;
  private frame = 0;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
  ) {
    super();
    this.needsSwap = false;
    this.depthMat = new THREE.MeshDepthMaterial();
    this.depthMat.colorWrite = false;
  }

  override render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    renderer.clear(true, true, false);
    // 1) depth of opaque layer only, no shadow work.
    const mask = this.camera.layers.mask;
    this.camera.layers.set(0);
    this.scene.overrideMaterial = this.depthMat;
    renderer.shadowMap.needsUpdate = false;
    renderer.render(this.scene, this.camera);
    this.scene.overrideMaterial = null;
    this.camera.layers.mask = mask;
    // 2) colour, early-Z rejects everything hidden.
    renderer.shadowMap.needsUpdate = this.frame++ % this.shadowEvery === 0;
    renderer.render(this.scene, this.camera);
    renderer.autoClear = autoClear;
  }
}

/** GPU frame timing via EXT_disjoint_timer_query_webgl2 (async, a few frames late). */
class GpuTimer {
  private readonly gl: WebGL2RenderingContext;
  private readonly ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private pending: WebGLQuery[] = [];
  private active: WebGLQuery | null = null;
  readonly samples: number[] = [];

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  }
  get supported() {
    return !!this.ext;
  }
  begin() {
    if (!this.ext || this.active || this.pending.length > 4) return;
    const q = this.gl.createQuery();
    if (!q) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.active = q;
  }
  end() {
    if (!this.ext || !this.active) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.active);
    this.active = null;
  }
  poll() {
    if (!this.ext) return;
    const gl = this.gl;
    while (this.pending.length) {
      const q = this.pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT);
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
      gl.deleteQuery(q);
      this.pending.shift();
      if (!disjoint) this.samples.push(ns / 1e6);
    }
  }
}

/** Owns the WebGL context, scenes, post-processing, quality presets and dynamic resolution. */
export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(70, 1, 0.05, 900);
  readonly materials: MaterialLibrary;
  readonly effects = new Effects();
  env!: EnvironmentRig;
  mapView: MapView | null = null;
  /** Baked sky visibility of the static map (AO, shelter, sun-shadow queries). */
  ambient: AmbientField | null = null;
  viewmodel: Viewmodel | null = null;
  showViewmodel = false;
  /** Third-person camera: the first-person gun is not drawn (the operator carries it). */
  thirdPerson = false;
  private composer!: EffectComposer;
  private prepass: PrepassRenderPass | null = null;
  private bloom: UnrealBloomPass | null = null;
  private final: FinalPass | null = null;
  private vmPass: RenderPass | null = null;
  private profile: QualityProfile = PROFILES.high;
  private renderScale = 1;
  private width = 1;
  private height = 1;
  private readonly gpu: GpuTimer;
  /** Dynamic resolution: fraction of the configured render scale currently in use. */
  private drs = { enabled: false, scale: 1, lastChange: 0, frameMs: [] as number[], probeAt: 0, probeBackoff: 8000 };
  /** Last measured GPU frame time (ms), for the HUD. */
  gpuMs = 0;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance", stencil: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.4;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.info.autoReset = true;
    this.materials = new MaterialLibrary(Math.min(8, this.renderer.capabilities.getMaxAnisotropy()));
    this.gpu = new GpuTimer(this.renderer.getContext() as WebGL2RenderingContext);
    this.camera.layers.enable(FX_LAYER);
    this.camera.layers.enable(AVATAR_LAYER);
    this.scene.add(this.camera);
    this.scene.add(this.effects.group);
    this.effects.group.traverse((o) => o.layers.set(FX_LAYER));
    window.addEventListener("resize", () => this.resize());
  }

  loadMap(map: MapDef) {
    // Switching maps: drop the previous map's scene objects and GPU resources.
    if (this.env) {
      this.env.root.removeFromParent();
      this.env.root.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
        for (const mm of mats) mm.dispose();
      });
      this.env.envMap.dispose();
    }
    this.mapView?.dispose(this.materials.materials());
    this.mapView = null;
    this.effects.clear();
    this.env = buildEnvironment(this.renderer, this.scene, map, this.materials.tex);
    this.env.sun.shadow.camera.layers.enable(AVATAR_LAYER);
    this.env.sky.layers.set(FX_LAYER);
    this.env.plumes.layers.set(FX_LAYER);
    this.mapView = new MapView(map, this.materials);
    this.scene.add(this.mapView.group);
    for (const o of this.mapView.fxObjects) o.traverse((c) => c.layers.set(FX_LAYER));
    this.scene.updateMatrixWorld(true);
    this.ambient?.dispose();
    this.ambient = new AmbientField(map.halfSize + 4);
    this.ambient.bake(this.renderer, this.scene);
    if (this.viewmodel) this.viewmodel.scene.environment = this.env.envMap;
    else this.viewmodel = new Viewmodel(this.env.envMap, 0xff6a2b);
    this.applyProfile();
  }

  setQuality(q: Quality, renderScale: number, dynamicResolution = true, antiAliasing = true) {
    const scale = THREE.MathUtils.clamp(renderScale, 0.5, 1);
    this.drs.enabled = dynamicResolution;
    if (!dynamicResolution && this.drs.scale !== 1) {
      this.drs.scale = 1;
      if (this.composer) this.resize();
    }
    const profile = antiAliasing ? PROFILES[q] : NO_AA[q];
    if (this.profile === profile && this.renderScale === scale && this.composer) return;
    this.profile = profile;
    this.renderScale = scale;
    this.drs.scale = 1;
    this.applyProfile();
  }

  get quality(): QualityProfile {
    return this.profile;
  }

  private applyProfile() {
    const p = this.profile;
    const r = this.renderer;
    const shadowTypeChanged = r.shadowMap.enabled !== p.shadows;
    r.shadowMap.enabled = p.shadows;
    r.shadowMap.needsUpdate = true;
    if (this.env) {
      const envChanged = (this.scene.environment !== null) !== p.reflections;
      this.scene.environment = p.reflections ? this.env.envMap : null;
      // With IBL the sky already lights shadows; the hemisphere is only fill + ground bounce.
      this.env.hemi.intensity = p.reflections ? 1.6 : 2.3;
      if (envChanged)
        this.scene.traverse((o) => {
          const m = (o as THREE.Mesh).material;
          if (m) for (const mm of Array.isArray(m) ? m : [m]) mm.needsUpdate = true;
        });
      const sun = this.env.sun;
      sun.castShadow = p.shadows;
      sun.shadow.radius = p.softShadows ? 2.5 : 1;
      if (sun.shadow.mapSize.x !== p.shadowSize) {
        sun.shadow.mapSize.set(p.shadowSize, p.shadowSize);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
    }
    if (shadowTypeChanged) {
      this.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material;
        if (!m) return;
        for (const mm of Array.isArray(m) ? m : [m]) mm.needsUpdate = true;
      });
    }
    this.effects.setAtmosphere(p.atmosphere);
    this.buildComposer();
    this.resize();
  }

  private buildComposer() {
    this.composer?.dispose();
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: this.profile.msaa });
    this.composer = new EffectComposer(this.renderer, rt);
    this.prepass = new PrepassRenderPass(this.scene, this.camera);
    this.prepass.shadowEvery = this.profile.shadowEvery;
    this.composer.addPass(this.prepass);
    if (this.viewmodel) {
      this.vmPass = new RenderPass(this.viewmodel.scene, this.viewmodel.camera);
      this.vmPass.clear = false;
      this.vmPass.clearDepth = true;
      this.composer.addPass(this.vmPass);
    }
    // Subtle: only genuinely bright sources (emissive strips, muzzle flash) glow.
    this.bloom = this.profile.bloom ? new UnrealBloomPass(new THREE.Vector2(256, 256), 0.28, 0.4, 1.0) : null;
    if (this.bloom) this.composer.addPass(this.bloom);
    // Tone map + sRGB + FXAA + grade fused into one full-screen pass.
    this.final = new FinalPass({ fxaa: this.profile.fxaa, grade: this.profile.grade, exposure: this.renderer.toneMappingExposure });
    this.composer.addPass(this.final);
  }

  resize() {
    this.width = Math.max(1, window.innerWidth);
    this.height = Math.max(1, window.innerHeight);
    // The canvas always presents at native resolution; only the scene buffer
    // scales. The final pass upscales with contrast-adaptive sharpening, so a
    // lower render scale no longer means a browser-stretched, blurry canvas.
    const dpr = Math.min(window.devicePixelRatio || 1, this.profile.maxPixelRatio);
    const internal = dpr * this.renderScale * this.drs.scale;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);
    viewportUniform.value = this.height * internal;
    this.composer.setPixelRatio(internal);
    this.composer.setSize(this.width, this.height);
    this.final?.setSharpen(THREE.MathUtils.clamp(0.4 + (1 - internal / dpr) * 1.8, 0, 1));
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.viewmodel?.setAspect(this.width / this.height);
  }

  /** Damage pulse in the colour grade. */
  hurt(amount: number) {
    this.final?.hurt(amount);
  }

  setLowHealth(v: number) {
    this.final?.setLowHealth(v);
  }

  /** Effective resolution scale (configured × dynamic). */
  get effectiveScale() {
    return this.renderScale * this.drs.scale;
  }

  /** Rough GPU class from the driver string, used for the default preset. */
  suggestedQuality(): Quality {
    const gl = this.renderer.getContext();
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)).toLowerCase();
    if (/swiftshader|llvmpipe|software|basic render/.test(name)) return "low";
    if (/intel|uhd|hd graphics|iris|mali|adreno|powervr|vega 8|radeon\(tm\) graphics/.test(name)) return "medium";
    return "high";
  }

  get aspect() {
    return this.width / this.height;
  }

  /**
   * Compile every shader variant and upload every texture before play, so
   * nothing compiles or uploads mid-fight. `extras` (e.g. a sample avatar)
   * are shown in front of the camera for one warm-up frame. Capped so a slow
   * driver or throttled tab can never block loading.
   */
  async warmup(extras: THREE.Object3D[] = [], maxMs = 8000) {
    const holder = new THREE.Group();
    holder.position.set(0, 1, -4).applyMatrix4(this.camera.matrixWorld);
    for (const e of extras) holder.add(e);
    this.scene.add(holder);
    this.effects.setAllVisible(true);
    this.viewmodel?.showAll(true);
    const timeout = new Promise<void>((r) => setTimeout(r, maxMs));
    const work = (async () => {
      await this.renderer.compileAsync(this.scene, this.camera);
      if (this.viewmodel) await this.renderer.compileAsync(this.viewmodel.scene, this.viewmodel.camera);
      // One real frame through every pass uploads textures and builds render targets.
      this.renderer.shadowMap.needsUpdate = true;
      this.showViewmodel = true;
      if (this.vmPass) this.vmPass.enabled = true;
      this.composer.render();
    })();
    await Promise.race([work, timeout]);
    this.showViewmodel = false;
    this.viewmodel?.showAll(false);
    this.effects.setAllVisible(false);
    this.scene.remove(holder);
  }

  /** Feed the real frame interval; adjusts resolution to hold ~60 fps. */
  reportFrame(frameMs: number, now: number) {
    this.gpu.poll();
    const d = this.drs;
    if (frameMs < 100) d.frameMs.push(frameMs);
    if (this.gpu.samples.length >= 20 || d.frameMs.length >= 45) {
      const g = this.gpu.samples.splice(0).sort((a, b) => a - b);
      const f = d.frameMs.splice(0).sort((a, b) => a - b);
      const gpuMed = g.length ? g[g.length >> 1] : 0;
      const frameP75 = f.length ? f[Math.floor(f.length * 0.75)] : 16.7;
      if (gpuMed) this.gpuMs = gpuMed;
      if (!d.enabled || now - d.lastChange < 900) return;
      let next = d.scale;
      if (this.gpu.supported && gpuMed > 0) {
        // GPU cost scales ~ with pixel count (scale²). Target 12.5 ms for 60 fps headroom.
        if (gpuMed > 14) next = d.scale * Math.sqrt(12.5 / gpuMed);
        else if (gpuMed < 9 && frameP75 < 18) next = d.scale + 0.05;
      } else {
        if (frameP75 > 18.5) next = d.scale - 0.08;
        else if (now > d.probeAt && frameP75 < 17.2) {
          next = d.scale + 0.05;
          d.probeAt = now + d.probeBackoff;
        }
      }
      next = Math.round(THREE.MathUtils.clamp(next, 0.55, 1) * 20) / 20;
      if (next !== d.scale) {
        if (!this.gpu.supported && next < d.scale) d.probeBackoff = Math.min(60000, d.probeBackoff * 1.6);
        d.scale = next;
        d.lastChange = now;
        this.resize();
      }
    }
  }

  render(time: number, dt = 1 / 60) {
    this.env?.update(time);
    this.mapView?.update(time, this.profile.lamps, this.profile.volumetrics);
    this.effects.setFlashLight(this.profile.lamps);
    this.effects.updateAtmosphere(dt, this.camera);
    if (this.vmPass) this.vmPass.enabled = this.showViewmodel && !this.thirdPerson;
    this.final?.update(time);
    this.gpu.begin();
    this.composer.render();
    this.gpu.end();
  }
}
