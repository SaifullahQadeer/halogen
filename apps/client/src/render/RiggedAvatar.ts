import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { WEAPONS, type PlayerSnapshot, type WeaponId } from "@halogen/shared";
import { ambientApply, ambientParsGLSL, ambientUniforms } from "./AmbientField";
import { surfaceMaterial } from "./Kit";
import { weaponGeometry, weaponSpec } from "./WeaponModels";

/**
 * Rigged, skeletal-animated operators from Mixamo assets (converted by
 * `tools/operator.html` into `public/models`). One shared clip set drives
 * every character variant; each avatar is a SkeletonUtils clone with its own
 * AnimationMixer:
 *  - lower body: 2D directional locomotion blend (idle / walk / back / strafe /
 *    run / sprint / crouch) with phase-synced clips so feet never cross-fade
 *    out of step;
 *  - upper body: the same locomotion, overridden by reload (synced to the
 *    sim's reload progress) and a shouldered aim pose while aiming/firing;
 *  - airborne: the jump clip's flight pose; death: full-body clip + dissolve;
 *  - aim pitch distributed through the spine, procedural recoil kick;
 *  - weapon held in the right hand, aligned between both hands (calibrated
 *    once per character from the idle pose).
 */

export type ClipKey =
  | "idle"
  | "walk"
  | "walkBack"
  | "strafeL"
  | "strafeR"
  | "run"
  | "sprint"
  | "crouchIdle"
  | "crouchWalk"
  | "jump"
  | "fire"
  | "reload"
  | "death";

interface Manifest {
  version: number;
  anims: string;
  animHipsY: number;
  animFrame?: HipsFrame | null;
  clips: Partial<Record<ClipKey, number>>;
  characters: { file: string; name: string; hipsY: number; frame?: HipsFrame | null }[];
}

const LOCO: ClipKey[] = ["idle", "walk", "walkBack", "strafeL", "strafeR", "run", "sprint", "crouchIdle", "crouchWalk"];
/** Ground speed (m/s) each clip was authored at; playback rate follows the real speed. */
const NOMINAL: Partial<Record<ClipKey, number>> = { walk: 1.6, walkBack: 1.5, strafeL: 1.6, strafeR: 1.6, run: 4.2, sprint: 6.2, crouchWalk: 1.3 };
/** Fallbacks for clips that weren't downloaded. */
const FALLBACK: Partial<Record<ClipKey, ClipKey[]>> = {
  walk: ["run"],
  walkBack: ["walk", "run"],
  strafeL: ["walk", "run"],
  strafeR: ["walk", "run"],
  run: ["walk"],
  sprint: ["run", "walk"],
  crouchIdle: ["idle"],
  crouchWalk: ["walk"],
  fire: ["idle"],
};
const UPPER = /spine1|spine2|neck|head|shoulder|arm|hand/i;

const damp = (a: number, b: number, r: number, dt: number) => a + (b - a) * (1 - Math.exp(-r * dt));

interface Variant {
  name: string;
  scene: THREE.Group;
  lower: Map<ClipKey, THREE.AnimationClip>;
  upper: Map<ClipKey, THREE.AnimationClip>;
  full: Map<ClipKey, THREE.AnimationClip>;
  /** Weapon transform relative to the right hand bone, per weapon. */
  grip: Map<WeaponId, THREE.Matrix4>;
  /** Armband transform relative to the left upper-arm bone. */
  band: THREE.Matrix4 | null;
  /** World metres per unit of the skinned geometry (dissolve noise scale). */
  unit: number;
}

const findBone = (o: THREE.Object3D, suffix: string): THREE.Object3D | null => {
  const s = suffix.toLowerCase();
  let hit: THREE.Object3D | null = null;
  o.traverse((c) => {
    if (!hit && c.name.toLowerCase().endsWith(s)) hit = c;
  });
  return hit;
};

const isUpperTrack = (t: THREE.KeyframeTrack) => UPPER.test(t.name.split(".")[0]);

interface HipsFrame {
  parentQuat: [number, number, number, number];
  parentScale: number;
  height: number;
}

/**
 * Re-express the clip's hips keys in the character's rig. Rigs re-exported from
 * Blender keep Mixamo's bone names but put the hips under a rotated, scaled
 * armature node, so the hips rotation and translation must go through world
 * space: q' = Pc⁻¹·Pa·q, p' = Pc⁻¹·(Pa·p·Sa)·(Hc/Ha)/Sc. Other bones' local
 * rotations already match.
 */
const fitClip = (clip: THREE.AnimationClip, ratio: number, anim?: HipsFrame | null, char?: HipsFrame | null) => {
  const c = clip.clone();
  if (anim && char) {
    const qa = new THREE.Quaternion().fromArray(anim.parentQuat);
    const qcInv = new THREE.Quaternion().fromArray(char.parentQuat).invert();
    const rot = qcInv.clone().multiply(qa);
    const k = (anim.parentScale / char.parentScale) * (anim.height > 0 ? char.height / anim.height : 1);
    const v = new THREE.Vector3();
    const q = new THREE.Quaternion();
    for (const t of c.tracks) {
      if (/hips\.position$/i.test(t.name)) {
        for (let i = 0; i < t.values.length; i += 3) {
          v.fromArray(t.values, i).applyQuaternion(qa).multiplyScalar(k).applyQuaternion(qcInv);
          v.toArray(t.values, i);
        }
      } else if (/hips\.quaternion$/i.test(t.name)) {
        for (let i = 0; i < t.values.length; i += 4) q.fromArray(t.values, i).premultiply(rot).toArray(t.values, i);
      }
    }
    return c;
  }
  if (Math.abs(ratio - 1) > 1e-3)
    for (const t of c.tracks) if (/hips\.position$/i.test(t.name)) for (let i = 0; i < t.values.length; i++) t.values[i] *= ratio;
  return c;
};

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _m1 = new THREE.Matrix4();

const palm = (hand: THREE.Object3D, finger: THREE.Object3D | null, out: THREE.Vector3) => {
  hand.getWorldPosition(out);
  if (finger) out.lerp(finger.getWorldPosition(_v3), 0.55);
  return out;
};

/** Hand-local weapon transform that puts the grip in the right palm and the support grip toward the left palm. */
const calibrate = (scene: THREE.Group, idle: THREE.AnimationClip | undefined) => {
  const probe = cloneSkinned(scene) as THREE.Group;
  if (idle) {
    const mixer = new THREE.AnimationMixer(probe);
    mixer.clipAction(idle).play();
    mixer.update(0);
  }
  probe.updateMatrixWorld(true);
  const rh = findBone(probe, "RightHand");
  const lh = findBone(probe, "LeftHand");
  const grip = new Map<WeaponId, THREE.Matrix4>();
  let band: THREE.Matrix4 | null = null;
  if (rh && lh) {
    const R = palm(rh, findBone(probe, "RightHandMiddle1"), new THREE.Vector3());
    const L = palm(lh, findBone(probe, "LeftHandMiddle1"), new THREE.Vector3());
    const aWorld = _v1.subVectors(L, R).normalize().clone();
    const up = new THREE.Vector3(0, 1, 0);
    const handInv = new THREE.Matrix4().copy(rh.matrixWorld).invert();
    for (const id of Object.keys(WEAPONS) as WeaponId[]) {
      const spec = weaponSpec(id, true);
      const aLocal = id === "sting" ? new THREE.Vector3(0, 0, -1) : _v2.subVectors(spec.supportGrip, spec.gripRight).normalize().clone();
      const q = new THREE.Quaternion().setFromUnitVectors(aLocal, aWorld);
      // Roll about the barrel so the weapon's top faces up.
      const u = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
      const uP = u.addScaledVector(aWorld, -u.dot(aWorld)).normalize();
      const upP = up.clone().addScaledVector(aWorld, -up.dot(aWorld)).normalize();
      q.premultiply(_q1.setFromUnitVectors(uP, upP));
      const pos = R.clone().sub(spec.gripRight.clone().applyQuaternion(q));
      grip.set(id, handInv.clone().multiply(_m1.compose(pos, q, _v3.set(1, 1, 1))));
    }
  }
  const arm = findBone(probe, "LeftArm");
  const fore = findBone(probe, "LeftForeArm");
  if (arm && fore) {
    const A = arm.getWorldPosition(new THREE.Vector3());
    const F = fore.getWorldPosition(new THREE.Vector3());
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), F.clone().sub(A).normalize());
    const c = A.clone().lerp(F, 0.42);
    band = new THREE.Matrix4().copy(arm.matrixWorld).invert().multiply(new THREE.Matrix4().compose(c, q, new THREE.Vector3(1, 1, 1)));
  }
  let unit = 1;
  probe.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh && unit === 1) unit = o.getWorldScale(new THREE.Vector3()).x;
  });
  return { grip, band, unit };
};

export class OperatorLibrary {
  static current: OperatorLibrary | null = null;
  readonly variants: Variant[] = [];

  /** Locomotion clips exist: rigged operators can play in matches (otherwise only posed, e.g. the lobby). */
  get animated() {
    const v = this.variants[0];
    return !!v && v.full.has("idle") && (v.full.has("walk") || v.full.has("run"));
  }

  /** Loads `models/operators.json` and its GLBs; resolves null when absent. */
  static async load(onProgress?: (f: number) => void, manifestName = "operators.json"): Promise<OperatorLibrary | null> {
    const base = `${import.meta.env.BASE_URL}models/`;
    let manifest: Manifest;
    try {
      const r = await fetch(`${base}${manifestName}`, { cache: "no-cache" });
      if (!r.ok) return null;
      const text = await r.text();
      if (!text.trimStart().startsWith("{")) return null;
      manifest = JSON.parse(text) as Manifest;
      if (!manifest.characters?.length) return null;
    } catch {
      return null;
    }
    const loader = new GLTFLoader();
    const total = manifest.characters.length + 1;
    let done = 0;
    const tick = () => onProgress?.(++done / total);
    const anims = await loader.loadAsync(base + manifest.anims);
    tick();
    const lib = new OperatorLibrary();
    for (const ch of manifest.characters) {
      const gltf = await loader.loadAsync(base + ch.file);
      tick();
      const scene = gltf.scene;
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.castShadow = m.receiveShadow = true;
        for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
          const s = mat as THREE.MeshStandardMaterial;
          if (s.map) s.map.anisotropy = 4;
        }
      });
      const ratio = manifest.animHipsY ? ch.hipsY / manifest.animHipsY : 1;
      const lower = new Map<ClipKey, THREE.AnimationClip>();
      const upper = new Map<ClipKey, THREE.AnimationClip>();
      const full = new Map<ClipKey, THREE.AnimationClip>();
      for (const clip of anims.animations) {
        const key = clip.name as ClipKey;
        const fit = fitClip(clip, ratio, manifest.animFrame, ch.frame);
        full.set(key, fit);
        lower.set(key, new THREE.AnimationClip(`${key}:lower`, fit.duration, fit.tracks.filter((t) => !isUpperTrack(t))));
        upper.set(key, new THREE.AnimationClip(`${key}:upper`, fit.duration, fit.tracks.filter(isUpperTrack)));
      }
      for (const [k, alts] of Object.entries(FALLBACK) as [ClipKey, ClipKey[]][]) {
        if (full.has(k)) continue;
        const alt = alts.find((a) => full.has(a));
        if (!alt) continue;
        full.set(k, full.get(alt)!);
        lower.set(k, lower.get(alt)!);
        upper.set(k, upper.get(alt)!);
      }
      const { grip, band, unit } = calibrate(scene, full.get("idle"));
      lib.variants.push({ name: ch.name, scene, lower, upper, full, grip, band, unit });
    }
    OperatorLibrary.current = lib;
    return lib;
  }
}

// Third-person weapon geometry is shared by every rigged avatar.
const weaponGeos = new Map<WeaponId, THREE.BufferGeometry>();
const weaponGeo = (id: WeaponId) => {
  let g = weaponGeos.get(id);
  if (!g) weaponGeos.set(id, (g = weaponGeometry(id)));
  return g;
};
const bandGeo = new THREE.CylinderGeometry(1, 1, 1, 14, 1, true);

/** Per-avatar clone of a character material with dissolve + baked-AO injection (shared program). */
const operatorMaterial = (src: THREE.Material, dissolve: { value: number }, unit: number): THREE.Material => {
  const m = (src as THREE.MeshStandardMaterial).clone();
  const scale = { value: 60 * unit };
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uDissolve = dissolve;
    shader.uniforms.uDissolveScale = scale;
    shader.uniforms.halAO = ambientUniforms.halAO;
    shader.uniforms.halAOExt = ambientUniforms.halAOExt;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vBindPos;\nvarying vec3 vHalWorld;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBindPos = position;")
      .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvHalWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vBindPos;
varying vec3 vHalWorld;
uniform float uDissolve;
uniform float uDissolveScale;
${ambientParsGLSL}
float halH(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }`,
      )
      .replace(
        "#include <color_fragment>",
        "#include <color_fragment>\nif (uDissolve > 0.0) { if (halH(floor(vBindPos * uDissolveScale)) < uDissolve) discard; }",
      )
      .replace("#include <aomap_fragment>", `#include <aomap_fragment>\n${ambientApply(0.65)}`);
  };
  m.customProgramCacheKey = () => "hal-operator-1";
  return m;
};

let variantSeq = 0;

export class RiggedAvatar {
  readonly root = new THREE.Group();
  readonly muzzleWorld = new THREE.Vector3();
  private readonly model: THREE.Object3D;
  private readonly mixer: THREE.AnimationMixer;
  private readonly lower = new Map<ClipKey, THREE.AnimationAction>();
  private readonly upper = new Map<ClipKey, THREE.AnimationAction>();
  private readonly death: THREE.AnimationAction | null;
  private readonly weights = new Map<ClipKey, number>();
  private readonly dissolve = { value: 0 };
  private readonly weapons = new Map<WeaponId, THREE.Mesh>();
  private readonly weaponMat: THREE.MeshStandardMaterial;
  private readonly weaponDissolve: { value: number };
  private readonly materials: THREE.Material[] = [];
  private readonly spine: (THREE.Object3D | null)[];
  private readonly spineRest: THREE.Quaternion[];
  private readonly variant: Variant;
  private currentWeapon: WeaponId | null = null;
  private phase = Math.random();
  private idlePhase = Math.random();
  private air = 0;
  private jumpT = -1;
  private wasGrounded = true;
  private reloadW = 0;
  private reloadClock = -1;
  private aimW = 0;
  private sinceShot = 9;
  private recoil = 0;
  private deathT = -1;
  private readonly muzzleLocal = new THREE.Vector3();

  constructor(
    readonly id: string,
    color: number,
    lib: OperatorLibrary,
  ) {
    const v = (this.variant = lib.variants[variantSeq++ % lib.variants.length]);
    this.model = cloneSkinned(v.scene);
    this.model.rotation.y = Math.PI; // Mixamo faces +Z; the game's forward is -Z
    this.root.add(this.model);
    const cache = new Map<THREE.Material, THREE.Material>();
    this.model.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh;
      if (!mesh.isMesh) return;
      const conv = (m: THREE.Material) => {
        let out = cache.get(m);
        if (!out) {
          cache.set(m, (out = operatorMaterial(m, this.dissolve, v.unit)));
          this.materials.push(out);
        }
        return out;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(conv) : conv(mesh.material);
      mesh.castShadow = mesh.receiveShadow = true;
      if (mesh.isSkinnedMesh) {
        mesh.computeBoundingSphere();
        if (mesh.boundingSphere) mesh.boundingSphere.radius *= 1.6;
      }
    });

    this.mixer = new THREE.AnimationMixer(this.model);
    for (const k of [...LOCO, "jump", "fire", "reload"] as ClipKey[]) {
      const lc = v.lower.get(k),
        uc = v.upper.get(k);
      if (lc) this.lower.set(k, this.mixer.clipAction(lc).play().setEffectiveWeight(0));
      if (uc) this.upper.set(k, this.mixer.clipAction(uc).play().setEffectiveWeight(0));
      this.weights.set(k, 0);
    }
    for (const a of [...this.lower.values(), ...this.upper.values()]) a.timeScale = 0; // time is driven manually
    const dc = v.full.get("death");
    this.death = dc ? this.mixer.clipAction(dc) : null;
    if (this.death) {
      this.death.setLoop(THREE.LoopOnce, 1);
      this.death.clampWhenFinished = true;
    }
    this.spine = ["Spine1", "Spine2", "Neck"].map((b) => findBone(this.model, b));
    this.spineRest = this.spine.map((b) => (b ? b.quaternion.clone() : new THREE.Quaternion()));

    // Weapons in the right hand, armband (identity colour) on the left arm.
    this.weaponMat = surfaceMaterial({ dissolve: true, ambient: true });
    this.weaponDissolve = this.weaponMat.userData.dissolve;
    const hand = findBone(this.model, "RightHand");
    for (const wid of Object.keys(WEAPONS) as WeaponId[]) {
      const mesh = new THREE.Mesh(weaponGeo(wid), this.weaponMat);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(v.grip.get(wid) ?? new THREE.Matrix4());
      mesh.castShadow = true;
      mesh.visible = false;
      hand?.add(mesh);
      this.weapons.set(wid, mesh);
    }
    const arm = findBone(this.model, "LeftArm");
    if (arm && v.band) {
      const bandMat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.35, roughness: 0.7 });
      this.materials.push(bandMat);
      const band = new THREE.Mesh(bandGeo, bandMat);
      band.matrixAutoUpdate = false;
      // Unit cylinder → 5.6 cm radius, 7 cm tall band (in the bone's scaled space).
      const s = 1 / v.unit;
      band.matrix.copy(v.band).multiply(new THREE.Matrix4().makeScale(0.058 * s, 0.07 * s, 0.058 * s));
      arm.add(band);
    }
    this.root.traverse((o) => (o.userData.avatarId = id));
    this.setWeapon("vanta");
  }

  private setWeapon(id: WeaponId) {
    if (this.currentWeapon === id) return;
    for (const [w, m] of this.weapons) m.visible = w === id;
    this.currentWeapon = id;
    this.muzzleLocal.copy(weaponSpec(id, true).muzzle);
  }

  onShot() {
    this.recoil = 1;
    this.sinceShot = 0;
  }

  update(p: PlayerSnapshot, pos: THREE.Vector3, yaw: number, pitch: number, dt: number) {
    this.setWeapon(p.weapon);
    this.root.position.copy(pos);
    this.root.rotation.y = yaw;
    this.sinceShot += dt;

    if (!p.alive) {
      this.dieUpdate(dt);
      this.finish(yaw, 0, dt);
      return;
    }
    if (this.deathT >= 0) {
      this.deathT = -1;
      this.dissolve.value = this.weaponDissolve.value = 0;
      this.root.visible = true;
      this.death?.stop();
    }

    // Local velocity → directional weights.
    const vx = p.vel.x,
      vz = p.vel.z;
    const speed = Math.hypot(vx, vz);
    const sy = Math.sin(yaw),
      cy = Math.cos(yaw);
    const fwd = -(sy * vx + cy * vz);
    const side = cy * vx - sy * vz;
    const moving = THREE.MathUtils.smoothstep(speed, 0.25, 1.4);
    const crouched = p.crouch > 0.5 || p.sliding;
    const target: Partial<Record<ClipKey, number>> = {};
    if (crouched) {
      target.crouchIdle = 1 - moving * (p.sliding ? 0 : 1);
      target.crouchWalk = p.sliding ? 0 : moving;
    } else {
      let wF = Math.max(0, fwd),
        wB = Math.max(0, -fwd),
        wR = Math.max(0, side),
        wL = Math.max(0, -side);
      const sum = wF + wB + wR + wL || 1;
      wF /= sum;
      wB /= sum;
      wR /= sum;
      wL /= sum;
      const fast = THREE.MathUtils.smoothstep(speed, 2.6, 4.6);
      target.idle = 1 - moving;
      target.sprint = p.sprinting ? wF * moving : 0;
      target.run = p.sprinting ? 0 : wF * moving * fast;
      target.walk = p.sprinting ? 0 : wF * moving * (1 - fast);
      target.walkBack = wB * moving;
      target.strafeR = wR * moving;
      target.strafeL = wL * moving;
    }
    for (const k of LOCO) this.weights.set(k, damp(this.weights.get(k) ?? 0, target[k] ?? 0, 10, dt));

    // Phase-synced locomotion: one normalised cycle drives every moving clip.
    let rate = 0,
      wsum = 0;
    for (const k of LOCO) {
      const nom = NOMINAL[k];
      const w = this.weights.get(k)!;
      const clip = this.variant.lower.get(k);
      if (!nom || !clip || w < 1e-3) continue;
      rate += w * THREE.MathUtils.clamp(speed / nom, 0.6, 1.9) / clip.duration;
      wsum += w;
    }
    if (wsum > 0) this.phase = (this.phase + (rate / wsum) * dt) % 1;
    this.idlePhase = (this.idlePhase + dt / Math.max(0.5, this.variant.lower.get("idle")?.duration ?? 2)) % 1;

    // Airborne: the jump clip's flight section.
    const jc = this.variant.lower.get("jump");
    if (!p.grounded && this.wasGrounded && p.vel.y > 2) this.jumpT = 0.22;
    if (p.grounded) this.jumpT = -1;
    else if (this.jumpT >= 0 && jc) this.jumpT = Math.min(0.58, this.jumpT + dt / jc.duration);
    this.wasGrounded = p.grounded;
    this.air = damp(this.air, p.grounded || p.sliding ? 0 : 1, 12, dt);

    // Upper-body overrides.
    // Online, remote snapshots carry only a reloading flag: time the clip locally.
    const reloading = p.reload >= 0;
    if (reloading && this.reloadClock < 0) this.reloadClock = 0;
    if (!reloading) this.reloadClock = -1;
    else this.reloadClock += dt;
    const reloadP = reloading ? Math.min(1, this.reloadClock / WEAPONS[p.weapon].reloadTime) : 0;
    this.reloadW = damp(this.reloadW, reloading && p.weapon !== "sting" ? 1 : 0, 12, dt);
    this.aimW = damp(this.aimW, !p.sprinting && (p.ads > 0.4 || this.sinceShot < 0.8) ? 1 : 0, 10, dt);
    const over = Math.min(1, this.reloadW + this.aimW * (1 - this.reloadW));

    for (const k of LOCO) {
      const w = this.weights.get(k)! * (1 - this.air);
      const clip = this.variant.lower.get(k);
      const t = clip ? (k === "idle" || k === "crouchIdle" ? this.idlePhase : this.phase) * clip.duration : 0;
      const lo = this.lower.get(k),
        up = this.upper.get(k);
      if (lo) {
        lo.setEffectiveWeight(w);
        lo.time = t;
      }
      if (up) {
        up.setEffectiveWeight(w * (1 - over));
        up.time = t;
      }
    }
    const jl = this.lower.get("jump"),
      ju = this.upper.get("jump");
    const jt = (this.jumpT >= 0 ? this.jumpT : 0.5) * (jc?.duration ?? 1);
    if (jl) {
      jl.setEffectiveWeight(this.air);
      jl.time = jt;
    }
    if (ju) {
      ju.setEffectiveWeight(this.air * (1 - over));
      ju.time = jt;
    }
    const rl = this.upper.get("reload");
    if (rl) {
      rl.setEffectiveWeight(this.reloadW);
      rl.time = reloadP * rl.getClip().duration;
    }
    const fu = this.upper.get("fire");
    if (fu) {
      fu.setEffectiveWeight(this.aimW * (1 - this.reloadW));
      fu.time = 0.04 * fu.getClip().duration;
    }
    this.finish(yaw, pitch, dt);
  }

  /** Mixer, then additive aim pitch + recoil through the spine, then the muzzle point. */
  private finish(yaw: number, pitch: number, dt: number) {
    // The aim pitch below is added on top of the pose. Reset the spine first: with no clip
    // driving these bones (a posed model) the addition would otherwise pile up every frame.
    for (let i = 0; i < this.spine.length; i++) this.spine[i]?.quaternion.copy(this.spineRest[i]);
    this.mixer.update(dt);
    this.recoil = damp(this.recoil, 0, 18, dt);
    if (this.deathT < 0) {
      // Only the ancestor chains are refreshed here; the renderer updates the rest.
      const right = _v1.set(Math.cos(yaw), 0, -Math.sin(yaw));
      const share = [0.34, 0.4, 0.26];
      for (let i = 0; i < this.spine.length; i++) {
        const b = this.spine[i];
        if (!b?.parent) continue;
        const ang = pitch * share[i] + (i === 1 ? this.recoil * 0.07 : 0);
        b.parent.updateWorldMatrix(true, false);
        _q2.setFromRotationMatrix(_m1.extractRotation(b.parent.matrixWorld)).invert();
        const axis = _v2.copy(right).applyQuaternion(_q2).normalize();
        b.quaternion.premultiply(_q1.setFromAxisAngle(axis, ang));
      }
    }
    const gun = this.currentWeapon ? this.weapons.get(this.currentWeapon) : null;
    if (gun) {
      gun.updateWorldMatrix(true, false);
      this.muzzleWorld.copy(this.muzzleLocal).applyMatrix4(gun.matrixWorld);
    }
  }

  private dieUpdate(dt: number) {
    if (this.deathT < 0) {
      this.deathT = 0;
      for (const a of [...this.lower.values(), ...this.upper.values()]) a.setEffectiveWeight(0);
      if (this.death) this.death.reset().setEffectiveWeight(1).play();
    }
    this.deathT += dt;
    this.dissolve.value = this.deathT > 1.7 ? Math.min(1, (this.deathT - 1.7) / 0.8) : 0;
    this.weaponDissolve.value = this.dissolve.value;
    this.root.visible = this.dissolve.value < 1;
  }

  dispose() {
    this.root.removeFromParent();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.model);
    for (const m of this.materials) m.dispose();
    this.weaponMat.dispose();
  }
}
