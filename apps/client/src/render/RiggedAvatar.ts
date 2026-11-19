import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { WEAPONS, type PlayerSnapshot, type WeaponId } from "@halogen/shared";
import { ambientApply, ambientParsGLSL, ambientUniforms } from "./AmbientField";
import { AVATAR_LAYER } from "./GameRenderer";
import { surfaceMaterial } from "./Kit";
import { weaponGeometry, weaponSpec } from "./WeaponModels";
import { GunLibrary } from "./GunAssets";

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
  characters: { file: string; lod?: string; name: string; hipsY: number; frame?: HipsFrame | null }[];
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
  /** Lighter in-match model on the same skeleton (falls back to `scene`). */
  lod: THREE.Group | null;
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

const _pq = new THREE.Quaternion();
const _ql = new THREE.Quaternion();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();

/** Rotate a bone by a world-space rotation (its children follow). */
const rotateWorld = (b: THREE.Object3D, qWorld: THREE.Quaternion) => {
  if (!b.parent) return;
  b.parent.updateWorldMatrix(true, false);
  _pq.setFromRotationMatrix(_m1.extractRotation(b.parent.matrixWorld));
  _ql.copy(_pq).invert().multiply(qWorld).multiply(_pq);
  b.quaternion.premultiply(_ql);
};

const rotateAxis = (b: THREE.Object3D | null, axis: THREE.Vector3, angle: number) => {
  if (b && angle !== 0) rotateWorld(b, _q1.setFromAxisAngle(axis, angle));
};

/** Turn bone `b` so the point `from` (world) swings to point toward `to` (world). */
const aimBone = (b: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3) => {
  b.updateWorldMatrix(true, false);
  const o = _d.setFromMatrixPosition(b.matrixWorld);
  const f = _a.subVectors(from, o).normalize();
  const t = _b.subVectors(to, o).normalize();
  if (f.lengthSq() < 1e-8 || t.lengthSq() < 1e-8) return;
  rotateWorld(b, _q2.setFromUnitVectors(f, t));
};

/** Two-bone IK: upper → lower → end reaches `target`, elbow/knee bent toward `pole` (world direction). */
const solveTwoBone = (upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D, target: THREE.Vector3, pole: THREE.Vector3) => {
  end.updateWorldMatrix(true, false);
  const S = new THREE.Vector3().setFromMatrixPosition(upper.matrixWorld);
  const E = new THREE.Vector3().setFromMatrixPosition(lower.matrixWorld);
  const W = new THREE.Vector3().setFromMatrixPosition(end.matrixWorld);
  const la = S.distanceTo(E),
    lb = E.distanceTo(W);
  const toT = new THREE.Vector3().subVectors(target, S);
  const d = THREE.MathUtils.clamp(toT.length(), Math.abs(la - lb) + 1e-3, la + lb - 1e-3);
  const dir = toT.normalize();
  const along = (la * la + d * d - lb * lb) / (2 * d);
  const hgt = Math.sqrt(Math.max(0, la * la - along * along));
  const side = _c.copy(pole).addScaledVector(dir, -pole.dot(dir)).normalize();
  const elbow = new THREE.Vector3().copy(S).addScaledVector(dir, along).addScaledVector(side, hgt);
  aimBone(upper, E, elbow);
  end.updateWorldMatrix(true, false);
  W.setFromMatrixPosition(end.matrixWorld);
  aimBone(lower, W, target);
};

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
      const lod = ch.lod ? (await loader.loadAsync(base + ch.lod).catch(() => null))?.scene ?? null : null;
      for (const sc of lod ? [scene, lod] : [scene])
      sc.traverse((o) => {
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
      lib.variants.push({ name: ch.name, scene, lod, lower, upper, full, grip, band, unit });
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
const operatorMaterial = (src: THREE.Material, dissolve: { value: number }, unit: number, rim: { value: THREE.Color }): THREE.Material => {
  const m = (src as THREE.MeshStandardMaterial).clone();
  const scale = { value: 60 * unit };
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uDissolve = dissolve;
    shader.uniforms.uDissolveScale = scale;
    shader.uniforms.uRim = rim;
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
uniform vec3 uRim;
${ambientParsGLSL}
float halH(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }`,
      )
      .replace(
        "#include <color_fragment>",
        "#include <color_fragment>\nif (uDissolve > 0.0) { if (halH(floor(vBindPos * uDissolveScale)) < uDissolve) discard; }",
      )
      .replace("#include <aomap_fragment>", `#include <aomap_fragment>\n${ambientApply(0.65)}`)
      // Team highlight: a fresnel rim in the team colour (uniform-driven, black = off, no recompile).
      .replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\ntotalEmissiveRadiance += uRim * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.6);",
      );
  };
  m.customProgramCacheKey = () => "hal-operator-2";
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
  /** Team highlight rim colour x strength (see operatorMaterial); black = none. */
  private readonly rim = { value: new THREE.Color(0, 0, 0) };
  private rimKey = "";
  private readonly weapons = new Map<WeaponId, THREE.Object3D>();
  /** Scanned guns use their own textured materials (no dissolve): hidden as the body dissolves. */
  private readonly scannedGuns = new Set<WeaponId>();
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
  private lastJumpT = 0.5;
  private wasGrounded = true;
  private reloadW = 0;
  private reloadClock = -1;
  private aimW = 0;
  private sinceShot = 9;
  private recoil = 0;
  private deathT = -1;
  private readonly muzzleLocal = new THREE.Vector3();
  /** No locomotion clips: legs, hips, arms and death are driven in code (see procedural()). */
  private readonly procedural: boolean;
  private readonly rig: Record<string, THREE.Object3D | null> = {};
  private readonly rest = new Map<THREE.Object3D, THREE.Quaternion>();
  private hipsRest = new THREE.Vector3();
  private velF = 0;
  private velR = 0;
  private crouchS = 0;
  private sprintS = 0;
  private adsS = 0;
  private leanS = 0;
  private stepPhase = Math.random() * 10;
  private deathDir = 1;
  /** Legs' facing: follows the aim yaw with a lag (the spine twists to make up the rest). */
  private bodyYaw = NaN;
  private lastYaw = NaN;
  private turnRate = 0;
  private lastFwd = 0;
  private accelS = 0;
  private bank = 0;
  private pitchLean = 0;
  /** Aim yaw minus body yaw, added through the spine in finish(). */
  private twist = 0;

  constructor(
    readonly id: string,
    color: number,
    lib: OperatorLibrary,
    private readonly showcase = false,
  ) {
    const v = (this.variant = lib.variants[variantSeq++ % lib.variants.length]);
    // Matches draw the light LOD; the lobby close-up gets the full-detail model.
    this.model = cloneSkinned(showcase || !v.lod ? v.scene : v.lod);
    this.model.rotation.y = Math.PI; // Mixamo faces +Z; the game's forward is -Z
    this.root.add(this.model);
    const cache = new Map<THREE.Material, THREE.Material>();
    this.model.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh;
      if (!mesh.isMesh) return;
      const conv = (m: THREE.Material) => {
        let out = cache.get(m);
        if (!out) {
          cache.set(m, (out = operatorMaterial(m, this.dissolve, v.unit, this.rim)));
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
    this.procedural = !lib.animated;
    for (const n of ["Hips", "Spine", "LeftUpLeg", "LeftLeg", "LeftFoot", "RightUpLeg", "RightLeg", "RightFoot", "LeftArm", "LeftForeArm", "LeftHand", "RightArm", "RightForeArm", "RightHand"]) {
      const b = findBone(this.model, n);
      this.rig[n] = b;
      if (b) this.rest.set(b, b.quaternion.clone());
    }
    if (this.rig.Hips) this.hipsRest.copy(this.rig.Hips.position);

    // Weapons in the right hand, armband (identity colour) on the left arm.
    this.weaponMat = surfaceMaterial({ dissolve: true, ambient: true });
    this.weaponDissolve = this.weaponMat.userData.dissolve;
    const hand = findBone(this.model, "RightHand");
    for (const wid of Object.keys(WEAPONS) as WeaponId[]) {
      // Scanned model when converted (lobby close-up: the full first-person model; matches: the LOD).
      const scanned = GunLibrary.guns.get(wid);
      if (scanned) this.scannedGuns.add(wid);
      const mesh: THREE.Object3D = scanned && showcase ? scanned.fp.clone() : new THREE.Mesh(scanned ? scanned.lod : weaponGeo(wid), this.weaponMat);
      if (scanned && showcase)
        mesh.traverse((o) => {
          o.castShadow = true;
          o.receiveShadow = true;
        });
      else this.scannedGuns.delete(wid); // the LOD uses weaponMat, which dissolves with the body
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
    // Own layer: skinned operators skip the opaque depth pre-pass (one fewer skinning pass);
    // the colour pass and the sun's shadow camera still include AVATAR_LAYER.
    this.root.traverse((o) => {
      o.userData.avatarId = id;
      o.layers.set(AVATAR_LAYER);
    });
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

  /** Hit reaction (visual only): the torso snaps away from the shot; a kill shoves the body back. */
  private flinch = 0;
  private flinchHead = 0;
  private readonly flinchDir = new THREE.Vector3(1, 0, 0);
  private readonly knock = new THREE.Vector3();
  private readonly knockV = new THREE.Vector3();
  onHit(fromX: number, fromZ: number, amount: number, headshot: boolean, lethal: boolean) {
    const dx = this.root.position.x - fromX,
      dz = this.root.position.z - fromZ;
    const len = Math.hypot(dx, dz) || 1;
    this.flinchDir.set(dx / len, 0, dz / len);
    const k = Math.min(1, amount / 35);
    this.flinch = Math.min(1, this.flinch + 0.55 + 0.45 * k);
    if (headshot) this.flinchHead = 1;
    if (lethal) this.knockV.copy(this.flinchDir).multiplyScalar(2.2 + 2.5 * k);
  }

  /** Team identification: rim light in `color` at `strength` (0 = off). */
  setHighlight(color: number, strength: number) {
    const key = `${color}:${strength}`;
    if (key === this.rimKey) return;
    this.rimKey = key;
    this.rim.value.set(color).convertSRGBToLinear().multiplyScalar(strength);
  }

  update(p: PlayerSnapshot, pos: THREE.Vector3, yaw: number, pitch: number, dt: number) {
    this.setWeapon(p.weapon);
    this.root.position.copy(pos);
    this.root.rotation.y = yaw;
    this.sinceShot += dt;

    if (!p.alive) {
      if (this.knockV.lengthSq() > 1e-4) {
        this.knock.addScaledVector(this.knockV, dt);
        this.knockV.multiplyScalar(Math.exp(-5 * dt));
      }
      this.root.position.add(this.knock);
      this.twist = 0;
      this.bodyYaw = NaN;
      this.root.rotation.set(0, yaw, 0);
      this.dieUpdate(dt);
      if (this.procedural) this.proceduralDeath();
      this.finish(yaw, 0, dt);
      return;
    }
    if (this.deathT >= 0) {
      this.knock.set(0, 0, 0);
      this.knockV.set(0, 0, 0);
      this.flinch = this.flinchHead = 0;
      this.deathT = -1;
      this.dissolve.value = this.weaponDissolve.value = 0;
      if (this.currentWeapon) this.weapons.get(this.currentWeapon)!.visible = true;
      this.root.visible = true;
      this.death?.stop();
      this.model.quaternion.setFromAxisAngle(_v3.set(0, 1, 0), Math.PI);
      this.model.position.set(0, 0, 0);
    }
    if (this.procedural) {
      this.proceduralPose(p, yaw, pitch, dt);
      return;
    }
    this.bodyMotion(p, yaw, dt);

    // Local velocity → directional weights.
    const vx = p.vel.x,
      vz = p.vel.z;
    const speed = Math.hypot(vx, vz);
    // Leg clips follow the legs' facing (bodyMotion), not the aim.
    const sy = Math.sin(this.bodyYaw),
      cy = Math.cos(this.bodyYaw);
    const fwd = -(sy * vx + cy * vz);
    const side = cy * vx - sy * vz;
    const moving = THREE.MathUtils.smoothstep(speed, 0.25, 1.4);
    // Crouch blends continuously between the standing and crouched sets (a hard switch at
    // half-crouch snapped the legs ~20 cm in one frame).
    const cw = p.sliding ? 1 : THREE.MathUtils.smoothstep(p.crouch, 0.15, 0.85);
    const target: Partial<Record<ClipKey, number>> = {};
    target.crouchIdle = cw * (1 - moving * (p.sliding ? 0 : 1));
    target.crouchWalk = cw * (p.sliding ? 0 : moving);
    {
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
      const st = 1 - cw;
      target.idle = st * (1 - moving);
      // Running is ~10 m/s by default now: past ~7.5 m/s the sprint cycle matches the feet.
      const sprinty = p.sprinting || speed > 7.5;
      target.sprint = st * (sprinty ? wF * moving : 0);
      target.run = st * (sprinty ? 0 : wF * moving * fast);
      target.walk = st * (sprinty ? 0 : wF * moving * (1 - fast));
      target.walkBack = st * wB * moving;
      target.strafeR = st * wR * moving;
      target.strafeL = st * wL * moving;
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
    // While the jump fades out after landing, hold the last flight pose (not a fresh one).
    if (this.jumpT >= 0) this.lastJumpT = this.jumpT;
    else if (!p.grounded) this.lastJumpT = 0.5;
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
    const jt = (this.jumpT >= 0 ? this.jumpT : this.lastJumpT) * (jc?.duration ?? 1);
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

  /**
   * Body facing and weight shift: the legs follow the aim with a short lag (standing
   * still they only turn once the aim is ~50° off, like a step-turn), the spine twists
   * to keep the gun on the aim, and the body banks into turns and leans with
   * acceleration. Purely visual: hitboxes stay upright capsules.
   */
  private bodyMotion(p: PlayerSnapshot, yaw: number, dt: number) {
    const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    // The lobby model is posed facing the camera: no leg lag or lean there.
    if (this.showcase || Number.isNaN(this.bodyYaw) || dt <= 0) {
      this.twist = 0;
      this.bodyYaw = this.lastYaw = yaw;
      return;
    }
    const speed = Math.hypot(p.vel.x, p.vel.z);
    const moving = THREE.MathUtils.smoothstep(speed, 0.3, 1.6);
    let diff = wrap(yaw - this.bodyYaw);
    // Moving: legs catch up quickly. Still: hold until the twist gets large, then turn.
    const limit = 0.85;
    // Standing: a step-turn starts once the aim is ~40° off and runs until the feet line up.
    const still = moving <= 0.05;
    if (still && Math.abs(diff) > 0.7) this.turning = true;
    if (!still || Math.abs(diff) < 0.06) this.turning = still && this.turning && Math.abs(diff) >= 0.06;
    const rate = !still ? 7 + 8 * moving : this.turning ? 6 : 0;
    if (rate > 0) this.bodyYaw = wrap(this.bodyYaw + diff * (1 - Math.exp(-rate * dt)));
    diff = wrap(yaw - this.bodyYaw);
    // Never let the spine twist past the limit (fast flicks drag the legs along).
    if (Math.abs(diff) > limit) this.bodyYaw = wrap(yaw - Math.sign(diff) * limit);
    this.twist = wrap(yaw - this.bodyYaw);

    // Turn rate (rad/s) and forward acceleration, both smoothed.
    const yr = wrap(yaw - this.lastYaw) / dt;
    this.lastYaw = yaw;
    this.turnRate = damp(this.turnRate, THREE.MathUtils.clamp(yr, -8, 8), 10, dt);
    const sy = Math.sin(this.bodyYaw),
      cy = Math.cos(this.bodyYaw);
    const fwd = -(sy * p.vel.x + cy * p.vel.z);
    const acc = (fwd - this.lastFwd) / dt;
    this.lastFwd = fwd;
    this.accelS = damp(this.accelS, THREE.MathUtils.clamp(acc, -30, 30), 6, dt);
    const grounded = p.grounded && !p.sliding ? 1 : 0;
    // Lean into the turn (stronger at speed), and forward while speeding up.
    this.bank = damp(this.bank, grounded * THREE.MathUtils.clamp(this.turnRate * speed * 0.005, -0.05, 0.05), 8, dt);
    this.pitchLean = damp(this.pitchLean, grounded * THREE.MathUtils.clamp(-this.accelS * 0.003, -0.03, 0.02), 6, dt);
    this.root.rotation.order = "YXZ";
    this.root.rotation.set(this.pitchLean, this.bodyYaw, this.bank);
  }
  private turning = false;

  /** Mixer, then additive aim pitch + recoil through the spine, then the muzzle point. */
  private finish(yaw: number, pitch: number, dt: number) {
    // The aim pitch below is added on top of the pose. Reset the spine first: with no clip
    // driving these bones (a posed model) the addition would otherwise pile up every frame.
    for (let i = 0; i < this.spine.length; i++) this.spine[i]?.quaternion.copy(this.spineRest[i]);
    this.mixer.update(dt);
    this.recoil = damp(this.recoil, 0, 18, dt);
    this.flinch = damp(this.flinch, 0, 9, dt);
    this.flinchHead = damp(this.flinchHead, 0, 10, dt);
    if (this.deathT < 0) {
      // Only the ancestor chains are refreshed here; the renderer updates the rest.
      const share = [0.34, 0.4, 0.26];
      // Aim yaw the legs haven't turned to yet, spread through the spine (world up axis).
      if (Math.abs(this.twist) > 1e-4) {
        for (let i = 0; i < this.spine.length; i++) {
          const b = this.spine[i];
          if (!b?.parent) continue;
          b.parent.updateWorldMatrix(true, false);
          _q2.setFromRotationMatrix(_m1.extractRotation(b.parent.matrixWorld)).invert();
          const up = _v2.set(0, 1, 0).applyQuaternion(_q2).normalize();
          b.quaternion.premultiply(_q1.setFromAxisAngle(up, this.twist * share[i]));
        }
      }
      const right = _v1.set(Math.cos(yaw), 0, -Math.sin(yaw));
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
    if (this.deathT < 0 && this.flinch > 0.01) {
      // Bend back about the horizontal axis across the shot direction (world space).
      const axis = _v2.set(this.flinchDir.z, 0, -this.flinchDir.x);
      const bones = [this.spine[1], this.spine[2]];
      for (let i = 0; i < bones.length; i++) {
        const b = bones[i];
        if (!b?.parent) continue;
        b.parent.updateWorldMatrix(true, false);
        _q2.setFromRotationMatrix(_m1.extractRotation(b.parent.matrixWorld)).invert();
        const local = _v1.copy(axis).applyQuaternion(_q2).normalize();
        b.quaternion.premultiply(_q1.setFromAxisAngle(local, this.flinch * (i === 0 ? 0.16 : 0.12) + (i === 1 ? this.flinchHead * 0.25 : 0)));
      }
    }
    const gun = this.currentWeapon ? this.weapons.get(this.currentWeapon) : null;
    if (gun) {
      gun.updateWorldMatrix(true, false);
      this.muzzleWorld.copy(this.muzzleLocal).applyMatrix4(gun.matrixWorld);
    }
  }

  /**
   * Code-driven animation for rigged models without clips: the same gait, crouch, jump,
   * aim and recoil as the procedural operators, applied to the Mixamo skeleton in world
   * space (so it doesn't depend on the rig's bone axes), plus two-bone IK that keeps both
   * hands on the weapon held where the player aims.
   */
  private proceduralPose(p: PlayerSnapshot, yaw: number, pitch: number, dt: number) {
    const R = this.rig;
    // Rest pose first: every term below is added on top of it.
    for (const [b, q] of this.rest) b.quaternion.copy(q);
    for (let i = 0; i < this.spine.length; i++) this.spine[i]?.quaternion.copy(this.spineRest[i]);
    if (R.Hips) R.Hips.position.copy(this.hipsRest);
    this.recoil = damp(this.recoil, 0, 18, dt);

    const sy = Math.sin(yaw),
      cy = Math.cos(yaw);
    const right = new THREE.Vector3(cy, 0, -sy);
    const forward = new THREE.Vector3(-sy, 0, -cy);
    const speed = Math.hypot(p.vel.x, p.vel.z);
    this.velF = damp(this.velF, -(sy * p.vel.x + cy * p.vel.z), 12, dt);
    this.velR = damp(this.velR, cy * p.vel.x - sy * p.vel.z, 12, dt);
    const sm = Math.hypot(this.velF, this.velR);
    const dirF = sm > 0.1 ? this.velF / sm : 1;
    const dirR = sm > 0.1 ? this.velR / sm : 0;
    const amp = Math.min(1.25, sm / 6);
    this.crouchS = damp(this.crouchS, p.crouch, 14, dt);
    this.sprintS = damp(this.sprintS, p.sprinting ? 1 : 0, 8, dt);
    this.adsS = damp(this.adsS, p.ads > 0.5 ? 1 : 0, 12, dt);
    this.leanS = damp(this.leanS, p.sliding ? 1 : 0, 7, dt);
    this.air = damp(this.air, p.grounded ? 0 : 1, 8, dt);
    if (p.grounded && !p.sliding) this.stepPhase += dt * speed * (p.sprinting ? 1.2 : 1.55) * (this.velF < -0.4 ? -1 : 1);
    const c = this.crouchS;

    // Hips: crouch drop, stride bob, slide lean.
    const bob = Math.abs(Math.sin(this.stepPhase)) * 0.035 * amp * (1 - this.air);
    const drop = c * 0.36 + this.leanS * 0.4 + bob - this.air * 0.03;
    if (R.Hips?.parent) {
      R.Hips.parent.updateWorldMatrix(true, false);
      const w = R.Hips.getWorldPosition(new THREE.Vector3());
      const l0 = R.Hips.parent.worldToLocal(w.clone());
      const l1 = R.Hips.parent.worldToLocal(w.add(_v3.set(0, -drop, 0)));
      R.Hips.position.add(l1.sub(l0));
    }
    rotateAxis(R.Hips, right, c * 0.12 - this.leanS * 0.15);
    rotateAxis(R.Hips, _v3.set(0, 1, 0), Math.sin(this.stepPhase) * 0.12 * amp * (1 - c));

    // Legs: stride in the direction of travel, crouch fold, airborne tuck, slide.
    for (let i = 0; i < 2; i++) {
      const thigh = i === 0 ? R.LeftUpLeg : R.RightUpLeg;
      const shin = i === 0 ? R.LeftLeg : R.RightLeg;
      const foot = i === 0 ? R.LeftFoot : R.RightFoot;
      const ph = this.stepPhase + i * Math.PI;
      const swing = Math.sin(ph) * 0.62 * amp;
      let tx = swing * dirF + c * 1.15;
      let tz = -swing * dirR * 0.45;
      let sx = -amp * (0.12 + 0.95 * Math.max(0, Math.sin(ph + 1.1))) - c * 2.0;
      if (this.air > 0.01) {
        tx = THREE.MathUtils.lerp(tx, i === 0 ? 0.75 : 0.25, this.air);
        sx = THREE.MathUtils.lerp(sx, i === 0 ? -1.15 : -0.55, this.air);
        tz *= 1 - this.air;
      }
      if (this.leanS > 0.01) {
        tx = THREE.MathUtils.lerp(tx, i === 0 ? 1.45 : 0.55, this.leanS);
        sx = THREE.MathUtils.lerp(sx, i === 0 ? -0.1 : -1.9, this.leanS);
      }
      rotateAxis(thigh, right, tx);
      rotateAxis(thigh, forward, tz);
      rotateAxis(shin, right, sx);
      rotateAxis(foot, right, -(tx + sx) * 0.75);
    }

    // Spine: aim pitch, crouch/sprint lean, breathing, recoil.
    const lean = c * 0.25 + this.sprintS * 0.18 - this.leanS * 0.5;
    const share = [0.34, 0.4, 0.26];
    for (let i = 0; i < this.spine.length; i++) {
      const ang = pitch * share[i] + lean * (i === 2 ? -0.6 : 0.5) + (i === 1 ? this.recoil * 0.07 : 0);
      rotateAxis(this.spine[i], right, ang);
    }

    // Weapon: held at the shoulder pocket, pointing where the player aims; low-ready when
    // sprinting, dipped while reloading. Hands are solved onto it.
    const reloading = p.reload >= 0;
    if (reloading && this.reloadClock < 0) this.reloadClock = 0;
    if (!reloading) this.reloadClock = -1;
    else this.reloadClock += dt;
    const rp = reloading ? Math.min(1, this.reloadClock / WEAPONS[p.weapon].reloadTime) : 0;
    const rdip = reloading ? Math.sin(Math.PI * Math.min(1, rp * 1.1)) : 0;
    const isPistol = p.weapon === "sting";
    const chest = this.spine[1] ?? R.Spine;
    const gun = this.currentWeapon ? this.weapons.get(this.currentWeapon) : null;
    if (chest && gun && R.RightArm && R.RightForeArm && R.RightHand && R.LeftArm && R.LeftForeArm && R.LeftHand) {
      this.root.updateWorldMatrix(true, false);
      chest.updateWorldMatrix(true, false);
      const chestW = new THREE.Vector3().setFromMatrixPosition(chest.matrixWorld);
      const pivot = this.root.worldToLocal(chestW.clone()).add(_v3.set(0, 0.12, 0)); // shoulder line, avatar space
      const sprint = this.sprintS * (1 - this.adsS);
      const hold = isPistol ? new THREE.Vector3(0.03, 0.12 + this.adsS * 0.08, -0.48) : new THREE.Vector3(0.1 - this.adsS * 0.08, 0.06 + this.adsS * 0.08, -0.36);
      hold.y -= sprint * 0.14 + rdip * 0.08;
      hold.z += this.recoil * 0.035 + sprint * 0.1;
      const aimQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch - sprint * 0.75 - rdip * 0.3 + this.recoil * 0.05, sprint * 0.55, sprint * 0.3 + rdip * 0.45, "YXZ"));
      const gunPos = hold.clone().applyQuaternion(_q2.setFromAxisAngle(_v3.set(1, 0, 0), pitch)).add(pivot);
      const G = new THREE.Matrix4().compose(gunPos, aimQ, _v3.set(1, 1, 1)).premultiply(this.root.matrixWorld);
      // Right hand: place it so the hand-attached weapon lands exactly on G.
      const handTarget = new THREE.Matrix4().copy(G).multiply(_m1.copy(gun.matrix).invert());
      const hPos = new THREE.Vector3(),
        hQuat = new THREE.Quaternion(),
        hScl = new THREE.Vector3();
      handTarget.decompose(hPos, hQuat, hScl);
      const poleR = new THREE.Vector3(0.8, -0.6, 0.3).applyQuaternion(this.root.quaternion);
      const poleL = new THREE.Vector3(-0.6, -0.8, 0.1).applyQuaternion(this.root.quaternion);
      solveTwoBone(R.RightArm, R.RightForeArm, R.RightHand, hPos, poleR);
      R.RightHand.parent!.updateWorldMatrix(true, false);
      _pq.setFromRotationMatrix(_m1.extractRotation(R.RightHand.parent!.matrixWorld)).invert();
      R.RightHand.quaternion.copy(_pq.multiply(hQuat));
      // Left hand on the handguard (or the pistol's support grip); to the magwell while reloading.
      const spec = weaponSpec(p.weapon, true);
      const support = spec.supportGrip.clone();
      if (reloading && !isPistol) support.lerp(_v3.set(0, -0.12, -0.08), Math.sin(Math.PI * Math.min(1, rp * 1.2)));
      const leftTarget = support.applyMatrix4(G);
      solveTwoBone(R.LeftArm, R.LeftForeArm, R.LeftHand, leftTarget, poleL);
    }
    if (gun) {
      gun.updateWorldMatrix(true, false);
      this.muzzleWorld.copy(this.muzzleLocal).applyMatrix4(gun.matrixWorld);
    }
  }

  /** No death clip: the body topples back (or forward) at the hips and settles. */
  private proceduralDeath() {
    const t = Math.min(1, this.deathT / 0.55);
    if (this.deathT <= 1 / 30) this.deathDir = Math.random() < 0.5 ? 1 : -1;
    const e = 1 - (1 - t) * (1 - t);
    const fall = this.deathDir * 1.45 * e;
    this.model.quaternion.setFromAxisAngle(_v3.set(1, 0, 0), fall).multiply(_q1.setFromAxisAngle(_v2.set(0, 1, 0), Math.PI));
    this.model.position.set(0, 0.08 * e, 0);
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
    for (const id of this.scannedGuns) if (id === this.currentWeapon) this.weapons.get(id)!.visible = this.dissolve.value < 0.35;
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
