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
 *  - locomotion: Mixamo's rifle 8-way sets (walk / run / sprint / crouch walk, every
 *    clip already holds the gun shouldered), blended by direction (8 sectors) and by
 *    speed, phase-synced through each clip's measured foot anchor, played at a rate
 *    that follows the real ground speed (authored speeds are measured by the converter);
 *  - lower / upper body layers: the upper body is overridden by reload and hit reactions;
 *  - airborne: jump-up, jump loop, landing; ground: slide (legs only, the upper body
 *    keeps the run pose); death: full-body clip + dissolve;
 *  - aim pitch distributed through the spine, procedural recoil kick;
 *  - the weapon sits in the right hand (calibrated per character from the aimed idle);
 *    `holdOnAim` only corrects the residual between the clip's gun and the player's aim.
 */

/** Movement directions of the 8-way locomotion sets (character-relative: F = facing, L = its left). */
type Dir = "F" | "B" | "L" | "R" | "FL" | "FR" | "BL" | "BR";
type Gait = "walk" | "run" | "sprint" | "crouch";

export type ClipKey =
  | "idle"
  | "aimIdle"
  | "walk"
  | "walkBack"
  | "strafeL"
  | "strafeR"
  | "run"
  | "sprint"
  | "crouchIdle"
  | "crouchWalk"
  | "jump"
  | "jumpUp"
  | "jumpLoop"
  | "jumpDown"
  | "slide"
  | "hit"
  | "fire"
  | "reload"
  | "death"
  | `${Gait}${Dir}`;

interface Manifest {
  version: number;
  anims: string;
  animHipsY: number;
  animFrame?: HipsFrame | null;
  /** Authored ground speed per directional clip, in hip-heights per second. */
  speeds?: Partial<Record<ClipKey, number>>;
  /** Cycle anchor (fraction of the clip where the left foot is furthest ahead). */
  phases?: Partial<Record<ClipKey, number>>;
  clips: Partial<Record<ClipKey, number>>;
  characters: { file: string; lod?: string; name: string; hipsY: number; frame?: HipsFrame | null; fistFingers?: boolean }[];
}

/** Direction sectors in ring order, 45° apart, clockwise from forward (F → FR → R → BR → B → BL → L → FL). */
const DIR8: Dir[] = ["F", "FR", "R", "BR", "B", "BL", "L", "FL"];
/** Diagonals missing from a gait's clip set are split between their two cardinals. */
const DIR_PARTS: (number[] | null)[] = [null, [0, 2], null, [2, 4], null, [4, 6], null, [6, 0]];
const GAITS: Gait[] = ["walk", "run", "sprint", "crouch"];
const KEY = Object.fromEntries(GAITS.map((g) => [g, DIR8.map((d) => `${g}${d}` as ClipKey)])) as Record<Gait, ClipKey[]>;
const GAIT_KEYS: ClipKey[] = GAITS.flatMap((g) => KEY[g]);
const GAIT_OF = new Map<ClipKey, Gait>(GAITS.flatMap((g) => KEY[g].map((k) => [k, g] as [ClipKey, Gait])));
const DIR_OF = new Map<ClipKey, number>(GAITS.flatMap((g) => KEY[g].map((k, i) => [k, i] as [ClipKey, number])));
/** Clips whose time follows the shared foot phase, plus the standing / crouched idles. */
const BASE_KEYS: ClipKey[] = ["idle", "aimIdle", "crouchIdle", ...GAIT_KEYS];

/** Authored ground speed (m/s at a 0.93 m hips height) when the manifest carries no measurement. */
const NOMINAL: Record<Gait, number> = { walk: 1.6, run: 3.6, sprint: 4.9, crouch: 1.7 };
/** Cadence limit per gait (× authored): past it the feet slide rather than the legs blur. */
const RATE_MAX: Record<Gait, number> = { walk: 1.7, run: 1.9, sprint: 2.1, crouch: 2.6 };

/** Stand-ins for clips that weren't downloaded (first existing wins; legacy single-direction names last). */
const aliasesOf = (k: ClipKey): ClipKey[] => {
  const g = GAIT_OF.get(k);
  if (g) {
    const d = DIR8[DIR_OF.get(k)!];
    const legacy: Record<string, ClipKey[]> = {
      walkF: ["walk"],
      walkB: ["walkBack"],
      walkL: ["strafeL"],
      walkR: ["strafeR"],
      runF: ["run"],
      sprintF: ["sprint"],
      crouchF: ["crouchWalk"],
    };
    const lower: Record<Gait, ClipKey[]> = { walk: [], run: [`walk${d}`], sprint: [`run${d}`, `walk${d}`], crouch: [`walk${d}`] };
    return [...(legacy[k] ?? []), ...lower[g], ...(d === "F" ? [] : [`${g}F` as ClipKey, "run", "walk"]), ...(d === "F" ? ["run", "walk"] : [])] as ClipKey[];
  }
  const rest: Partial<Record<ClipKey, ClipKey[]>> = {
    aimIdle: ["idle"],
    crouchIdle: ["idle"],
    jumpUp: ["jump"],
    jumpLoop: ["jump"],
    jumpDown: ["jump"],
    slide: ["crouchIdle"],
  };
  return rest[k] ?? [];
};
/** Slide clip: the lower body holds this fraction of the clip (the sliding pose) until the slide ends. */
const SLIDE_HOLD = 0.5;
/**
 * Foot plant (plantFeet): a foot plants when its toe is within PLANT_TOE of the floor and its ankle below
 * PLANT_ANKLE, and stays planted until the toe rises PLANT_TOE + 3 cm (toe-off). A lock further than PLANT_BREAK
 * from the clip's foot is dropped and re-planted (teleports, sharp pivots).
 */
const PLANT_TOE = 0.03;
const PLANT_ANKLE = 0.15;
const PLANT_BREAK = 0.4;
/** Time (s) in the landing clip where the feet reach the floor (its first frames still hold the fall's tuck). */
const LAND_TOUCH = 0.26;
/** Toe bone height above the floor in a planted stance (measured on the operator: ~0 m). */
const TOE_GROUND = 0.01;
/** Share of the slide clip in the legs / hips while sliding (the rest is the crouch pose): a full slide lowers the head to ~0.75 m, the hitbox is a crouch (1.13 m). */
const SLIDE_MIX = 0.85;
/**
 * Largest gun-to-aim correction the arms apply (rad). The upper body stays upright and facing the aim (faceUpper),
 * so looking steeply up or down is carried by the arms rather than the spine. The arm residual reaches ~2.1 rad
 * (120 degrees) at the sim's pitch limit (88 degrees) while running sideways / backwards or crouched, so 2.6 keeps the gun on the aim there.
 */
const IK_MAX = 2.6;
const UPPER = /spine|neck|head|shoulder|arm|hand/i;
/**
 * Upper-body aim facing and head stabilisation (faceUpper / anchorUpper). The Mixamo rifle clips are bladed
 * (shoulders 40-70 degrees right of the facing, the head swinging up to 37 degrees left in the sprint), which read
 * as an operator running turned and looking left, and their hips and lean carry the head 10-30 cm off the capsule
 * the hitboxes use. After the mixer the shoulders and the head are turned to the aim, the torso / head roll is
 * levelled and the head is brought back over the player's position. Gains below 1 leave a little of the clip's motion.
 */
const FACE_SHOULDER = 1;
const FACE_HEAD = 0.9;
const ROLL_CHEST = 0.8;
const ROLL_HEAD = 0.9;
/** Head centre ahead of the player's position along the aim (m); the share of its forward / sideways drift taken out. */
const HEAD_AHEAD = 0;
const ANCHOR_GAIN = 0.9;
/** Sideways is only partly taken out: the stride's hip sway would otherwise roll the chest from side to side. */
const ANCHOR_SIDE = 0.35;
/** Time constant (s) of the hips' average offset from the player's position (centreHips): longer than a stride, so the sway stays. */
const HIPS_TAU = 0.4;
const UP_AXIS = new THREE.Vector3(0, 1, 0);
/** Seconds the upper-body correction takes to fade out after death. */
const DEATH_FADE = 0.15;

/** Support-hand grip: curl per finger joint (rad) and the palm-normal sign. */
const FINGER_CURL = [0.6, 0.8, 0.6];
const LEFT_PALM_SIGN = -1;

const FINGER_TRACK = /Hand(Thumb|Index|Middle|Ring|Pinky)\d/i;

const damp = (a: number, b: number, r: number, dt: number) => a + (b - a) * (1 - Math.exp(-r * dt));

interface Variant {
  name: string;
  scene: THREE.Group;
  /** Lighter in-match model on the same skeleton (falls back to `scene`). */
  lod: THREE.Group | null;
  lower: Map<ClipKey, THREE.AnimationClip>;
  upper: Map<ClipKey, THREE.AnimationClip>;
  full: Map<ClipKey, THREE.AnimationClip>;
  /** Authored ground speed of each directional clip on this character (m/s). */
  speeds: Map<ClipKey, number>;
  /** Cycle anchor of each directional clip (0..1). */
  phases: Map<ClipKey, number>;
  /** Weapon transform relative to the right hand bone, per weapon (barrel forward in the aimed idle). */
  grip: Map<WeaponId, THREE.Matrix4>;
  /** Same for the relaxed idle (the lobby model's pose): the barrel follows the line between the hands. */
  gripIdle: Map<WeaponId, THREE.Matrix4>;
  /** Support hand's orientation in the gun's frame, from the aimed idle clip (null when the clip set has none). */
  leftRel: THREE.Quaternion | null;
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
const _mGun = new THREE.Matrix4();
/**
 * World matrix of a held gun, fresh from its (just moved) bones. The gun has
 * matrixAutoUpdate off, so three never flags it dirty and `updateWorldMatrix(true, false)`
 * would hand back last frame's matrix.
 */
// holdOnAim scratch.
const _qAim = new THREE.Quaternion();
const _eAim = new THREE.Euler();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qYaw = new THREE.Quaternion();
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vScl = new THREE.Vector3();
const _vUp = new THREE.Vector3();
const _vPole = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vD = new THREE.Vector3();
const _vE = new THREE.Vector3();
const gunWorld = (gun: THREE.Object3D) => {
  if (!gun.parent) return _mGun.copy(gun.matrixWorld);
  gun.parent.updateWorldMatrix(true, false);
  return _mGun.multiplyMatrices(gun.parent.matrixWorld, gun.matrix);
};

// faceUpper scratch.
const _fq = new THREE.Quaternion();
const _fq2 = new THREE.Quaternion();
const _fq3 = new THREE.Quaternion();
const _m2 = new THREE.Matrix4();
const _fa = new THREE.Vector3();
const _fb = new THREE.Vector3();
const _fc = new THREE.Vector3();
const _fd = new THREE.Vector3();
const _fe = new THREE.Vector3();
/** Refresh one bone's world matrix; its parent's must be current. */
const sync = (b: THREE.Object3D) => b.updateWorldMatrix(false, false);
/** rotateWorld for a bone whose parent's world matrix is current (no ancestor walk); refreshes the bone. */
const turnW = (b: THREE.Object3D, qWorld: THREE.Quaternion) => {
  _pq.setFromRotationMatrix(_m1.extractRotation(b.parent!.matrixWorld));
  _ql.copy(_pq).invert().multiply(qWorld).multiply(_pq);
  b.quaternion.premultiply(_ql);
  sync(b);
};
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Roll (rad, positive = tilted to the left) of a bone's `local` up axis about the aim axis `fwd` (`left` = the aim's left). */
const rollAbout = (local: THREE.Vector3, bone: THREE.Object3D, fwd: THREE.Vector3, left: THREE.Vector3) => {
  const u = _fa.copy(local).applyQuaternion(_fq.setFromRotationMatrix(_m1.extractRotation(bone.matrixWorld)));
  u.addScaledVector(fwd, -u.dot(fwd));
  return Math.atan2(u.dot(left), u.y);
};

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
// plantFeet scratch.
const _pA = new THREE.Vector3();
const _pT = new THREE.Vector3();
const _pH = new THREE.Vector3();
const _pK = new THREE.Vector3();
const _pM = new THREE.Vector3();
const _pP = new THREE.Vector3();
const _pq0 = new THREE.Quaternion();
const _pq1 = new THREE.Quaternion();
const _tbS = new THREE.Vector3();
const _tbE = new THREE.Vector3();
const _tbW = new THREE.Vector3();
const _tbT = new THREE.Vector3();
const _tbJ = new THREE.Vector3();
const solveTwoBone = (upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D, target: THREE.Vector3, pole: THREE.Vector3) => {
  end.updateWorldMatrix(true, false);
  // Module scratch (no allocation: this runs for both arms and, with the foot plant, both legs of every operator).
  const S = _tbS.setFromMatrixPosition(upper.matrixWorld);
  const E = _tbE.setFromMatrixPosition(lower.matrixWorld);
  const W = _tbW.setFromMatrixPosition(end.matrixWorld);
  const la = S.distanceTo(E),
    lb = E.distanceTo(W);
  const toT = _tbT.subVectors(target, S);
  const d = THREE.MathUtils.clamp(toT.length(), Math.abs(la - lb) + 1e-3, la + lb - 1e-3);
  const dir = toT.normalize();
  const along = (la * la + d * d - lb * lb) / (2 * d);
  const hgt = Math.sqrt(Math.max(0, la * la - along * along));
  const side = _c.copy(pole).addScaledVector(dir, -pole.dot(dir)).normalize();
  const elbow = _tbJ.copy(S).addScaledVector(dir, along).addScaledVector(side, hgt);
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
const calibrate = (scene: THREE.Group, idle: THREE.AnimationClip | undefined, aimed: boolean) => {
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
  let leftRel: THREE.Quaternion | null = null;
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
      // The aimed idle is a rifle held shouldered and level: the barrel points where the body faces
      // (+Z in the rig's frame), top up. The hands' own line is only a rough guide to that.
      if (aimed) q.setFromAxisAngle(up, Math.PI);
      const pos = R.clone().sub(spec.gripRight.clone().applyQuaternion(q));
      grip.set(id, handInv.clone().multiply(_m1.compose(pos, q, _v3.set(1, 1, 1))));
    }
    // The clip's left hand sits right on its rifle: keep its orientation in the gun's frame (the aimed idle
    // fires along +Z of the rig) so the IK can turn the hand onto any weapon the same way.
    if (aimed) {
      const lq = new THREE.Quaternion().setFromRotationMatrix(_m1.extractRotation(lh.matrixWorld));
      leftRel = new THREE.Quaternion().setFromAxisAngle(up, Math.PI).invert().multiply(lq);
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
  return { grip, band, unit, leftRel };
};

export class OperatorLibrary {
  static current: OperatorLibrary | null = null;
  readonly variants: Variant[] = [];

  /** Locomotion clips exist: rigged operators can play in matches (otherwise only posed, e.g. the lobby). */
  get animated() {
    const v = this.variants[0];
    return !!v && v.full.has("idle") && (v.full.has("runF") || v.full.has("walkF") || v.full.has("walk") || v.full.has("run"));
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
        // Fingers keep the character's own closed-fist rest pose: the clips' open, splayed hands don't fit a held gun.
        if (ch.fistFingers !== false) fit.tracks = fit.tracks.filter((t) => !FINGER_TRACK.test(t.name));
        full.set(key, fit);
        lower.set(key, new THREE.AnimationClip(`${key}:lower`, fit.duration, fit.tracks.filter((t) => !isUpperTrack(t))));
        upper.set(key, new THREE.AnimationClip(`${key}:upper`, fit.duration, fit.tracks.filter(isUpperTrack)));
      }
      // Clips that weren't downloaded borrow a neighbour (a distinct copy: a mixer action is per clip).
      // Directional diagonals are left out instead: the avatar splits their weight between cardinals.
      const alias = (k: ClipKey) => {
        if (full.has(k)) return;
        const a = aliasesOf(k).find((x) => full.has(x));
        if (!a) return;
        const f = full.get(a)!.clone();
        f.name = k;
        full.set(k, f);
        lower.set(k, new THREE.AnimationClip(`${k}:lower`, f.duration, f.tracks.filter((t) => !isUpperTrack(t))));
        upper.set(k, new THREE.AnimationClip(`${k}:upper`, f.duration, f.tracks.filter(isUpperTrack)));
      };
      for (const k of ["aimIdle", "crouchIdle", "jumpUp", "jumpLoop", "jumpDown", "slide"] as ClipKey[]) alias(k);
      for (const g of GAITS) for (const i of [0, 4, 6, 2]) alias(KEY[g][i]);
      const hipsH = ch.frame?.height ?? manifest.animFrame?.height ?? ch.hipsY;
      const speeds = new Map<ClipKey, number>();
      const phases = new Map<ClipKey, number>();
      for (const k of GAIT_KEYS) {
        const sp = manifest.speeds?.[k];
        const nom = NOMINAL[GAIT_OF.get(k)!] * (hipsH / 0.93);
        speeds.set(k, sp && sp > 0.1 ? sp * hipsH : nom);
        phases.set(k, manifest.phases?.[k] ?? 0);
      }
      const { grip, band, unit, leftRel } = calibrate(scene, full.get("aimIdle") ?? full.get("idle"), full.has("aimIdle"));
      const gripIdle = full.has("aimIdle") ? calibrate(scene, full.get("idle"), false).grip : grip;
      lib.variants.push({ name: ch.name, scene, lod, lower, upper, full, speeds, phases, grip, gripIdle, leftRel, band, unit });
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
const operatorMaterial = (src: THREE.Material, dissolve: { value: number }, unit: number, rim: { value: THREE.Color }, studio: { value: number }): THREE.Material => {
  const m = (src as THREE.MeshStandardMaterial).clone();
  const scale = { value: 60 * unit };
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uDissolve = dissolve;
    shader.uniforms.uDissolveScale = scale;
    shader.uniforms.uRim = rim;
    shader.uniforms.uStudio = studio;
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
uniform float uStudio;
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
        `#include <emissivemap_fragment>
totalEmissiveRadiance += uRim * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.6);
// Lobby studio light (uStudio is 0 in matches): a soft key from the upper left front and a sky fill, scaled by the albedo.
if (uStudio > 0.0) {
  float kd = saturate((dot(normal, normalize(vec3(-0.5, 0.6, 0.8))) + 0.35) / 1.35);
  float fl = saturate(normal.y * 0.5 + 0.5);
  totalEmissiveRadiance += diffuseColor.rgb * uStudio * (0.85 * kd * kd + 0.3 * fl);
}`,
      );
  };
  m.customProgramCacheKey = () => "hal-operator-3";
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
  /** Lobby studio light strength (0 in matches). */
  private readonly studio = { value: 0 };
  private readonly weapons = new Map<WeaponId, THREE.Object3D>();
  /** Scanned guns use their own textured materials (no dissolve): hidden as the body dissolves. */
  private readonly scannedGuns = new Set<WeaponId>();
  private readonly weaponMat: THREE.MeshStandardMaterial;
  private readonly weaponDissolve: { value: number };
  private readonly materials: THREE.Material[] = [];
  private readonly spine: (THREE.Object3D | null)[];
  private readonly headBone: THREE.Object3D | null;
  private readonly leftMid: THREE.Object3D | null;
  /** Left-hand finger chains (index, middle, ring, pinky; three joints each) for the grip curl. */
  private readonly leftFingers: THREE.Object3D[][] = [];
  private readonly spineRest: THREE.Quaternion[];
  /** The head bone's bind rotation, restored before the mixer each frame (the clips do key the head, so this is only a safety reset for poses no clip drives). */
  private readonly headRest = new THREE.Quaternion();
  private readonly variant: Variant;
  private currentWeapon: WeaponId | null = null;
  private phase = Math.random();
  private idlePhase = Math.random();
  /** Smoothed blend scalars: airborne, landing, slide, upward-jump share of the air weight. */
  private air = 0;
  private landW = 0;
  /** Falling: share of the landing clip's touchdown frame in the air pose. */
  private preLand = 0;
  private slideW = 0;
  private upShare = 0;
  /** Seconds off the ground (with a short grace so step flicker doesn't count), since a jump started, landing, slide, hit. */
  private airTime = 0;
  private jumpUpT = -1;
  private landT = -1;
  private slideT = 0;
  private hitT = -1;
  private readonly dirW = new Float32Array(8);
  private readonly target = new Map<ClipKey, number>();
  private readonly targetUp = new Map<ClipKey, number>();
  private readonly weightsUp = new Map<ClipKey, number>();
  private reloadW = 0;
  private reloadClock = -1;
  private aimW = 0;
  /** Aim pitch of the last living frame, and the gain (1 alive, 1 to 0 after death) of the upper-body correction. */
  private lastPitch = 0;
  private faceGain = 1;
  private sinceShot = 9;
  private recoil = 0;
  private deathT = -1;
  private readonly muzzleLocal = new THREE.Vector3();
  /** No locomotion clips: legs, hips, arms and death are driven in code (see procedural()). */
  private readonly procedural: boolean;
  private readonly rig: Record<string, THREE.Object3D | null> = {};
  /** Toe bones (feet as a fallback), for planting the feet on landing (groundFeet). */
  private readonly toes: THREE.Object3D[] = [];
  /** Per foot (left, right): planted now, lock weight, locked ankle position (world x/z). */
  private readonly plant = [
    { down: false, w: 0, x: 0, z: 0, yaw: 0 },
    { down: false, w: 0, x: 0, z: 0, yaw: 0 },
  ];
  /** Horizontal speed of the latest update (m/s). */
  private groundSpeed = 0;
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
  /** Legs' facing: follows the aim yaw with a lag (faceUpper turns the upper body the rest of the way). */
  private bodyYaw = NaN;
  private lastYaw = NaN;
  private turnRate = 0;
  private lastFwd = 0;
  private accelS = 0;
  private bank = 0;
  private pitchLean = 0;
  /** Slow average of the hips' offset from the player's position in the aim frame (forward, left), see centreHips. */
  private hipsOffF = 0;
  private hipsOffL = 0;
  private hipsOffInit = false;
  /** Rest-pose references and bone chain for faceUpper. */
  private readonly faceRest: {
    hips: THREE.Object3D;
    lower: THREE.Object3D;
    upper: THREE.Object3D;
    neck: THREE.Object3D;
    head: THREE.Object3D;
    leftArm: THREE.Object3D[];
    rightArm: THREE.Object3D[];
    headC: THREE.Vector3;
    shoulderYaw: number;
    headF: THREE.Vector3;
    headU: THREE.Vector3;
    chestU: THREE.Vector3;
  } | null = null;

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
          cache.set(m, (out = operatorMaterial(m, this.dissolve, v.unit, this.rim, this.studio)));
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
    // Lower layer: legs + hips; upper layer: spine up (see isUpperTrack). Reload and hit
    // reactions exist only as upper clips, the slide only as a lower one.
    const keys = [...BASE_KEYS, "jumpUp", "jumpLoop", "jumpDown", "slide", "hit", "reload"] as ClipKey[];
    for (const k of keys) {
      const lc = k === "hit" || k === "reload" ? undefined : v.lower.get(k);
      const uc = k === "slide" ? undefined : v.upper.get(k);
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
    // This rig has no Spine2: its share of the aim pitch goes to the base Spine instead.
    if (!this.spine[1]) this.spine[1] = findBone(this.model, "Spine");
    this.headBone = findBone(this.model, "Head");
    this.leftMid = findBone(this.model, "LeftHandMiddle1");
    for (const f of ["Index", "Middle", "Ring", "Pinky"]) {
      const chain = [1, 2, 3, 4].map((i) => findBone(this.model, `LeftHand${f}${i}`));
      if (chain.every(Boolean)) this.leftFingers.push(chain as THREE.Object3D[]);
    }
    this.spineRest = this.spine.map((b) => (b ? b.quaternion.clone() : new THREE.Quaternion()));
    if (this.headBone) this.headRest.copy(this.headBone.quaternion);
    this.procedural = !lib.animated;
    for (const n of ["Hips", "Spine", "LeftUpLeg", "LeftLeg", "LeftFoot", "RightUpLeg", "RightLeg", "RightFoot", "LeftArm", "LeftForeArm", "LeftHand", "RightArm", "RightForeArm", "RightHand"]) {
      const b = findBone(this.model, n);
      this.rig[n] = b;
      if (b) this.rest.set(b, b.quaternion.clone());
    }
    if (this.rig.Hips) this.hipsRest.copy(this.rig.Hips.position);
    for (const n of ["LeftToeBase", "RightToeBase"]) {
      const b = findBone(this.model, n) ?? findBone(this.model, n.replace("ToeBase", "Foot"));
      if (b) this.toes.push(b);
    }
    this.faceRest = this.measureFaceRest();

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
      mesh.matrix.copy((showcase ? v.gripIdle : v.grip).get(wid) ?? new THREE.Matrix4());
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
    // In matches the gun is always on the aim: start there (easing in from 0 swung a new avatar's gun for ~100 ms
    // at every respawn / first sight). The lobby model keeps its relaxed idle.
    if (!showcase) this.aimW = 1;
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
    // Shoulder the gun at once: easing in from the run carry showed as a swing on the first shots.
    this.aimW = 1;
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
    this.hitT = 0;
    if (headshot) this.flinchHead = 1;
    if (lethal) this.knockV.copy(this.flinchDir).multiplyScalar(2.2 + 2.5 * k);
  }

  /** Lobby: soft key + fill light on the operator (0 = off; matches never use it). */
  setStudioLight(strength: number) {
    this.studio.value = strength;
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
      for (const s of this.plant) {
        s.down = false;
        s.w = 0;
      }
    }
    if (this.procedural) {
      this.proceduralPose(p, yaw, pitch, dt);
      return;
    }
    this.bodyMotion(p, yaw, dt);

    const v = this.variant;
    const T = this.target;
    T.clear();

    // Local velocity relative to the legs' facing (bodyMotion), not the aim.
    const vx = p.vel.x,
      vz = p.vel.z;
    const speed = Math.hypot(vx, vz);
    this.groundSpeed = speed;
    const sy = Math.sin(this.bodyYaw),
      cy = Math.cos(this.bodyYaw);
    const fwd = -(sy * vx + cy * vz);
    const side = cy * vx - sy * vz;
    this.slideW = damp(this.slideW, p.sliding ? 1 : 0, 14, dt);
    // The clip holds its sliding pose while the weight fades out (restarting it at once popped the legs back to the run).
    this.slideT = p.sliding ? this.slideT + dt : this.slideW > 0.02 ? this.slideT : 0;
    // The slide glides at 19 m/s: the legs hold the crouch pose (no stepping) under the slide clip.
    const moving = THREE.MathUtils.smoothstep(speed, 0.25, 1.4) * (1 - this.slideW);
    // Crouch blends continuously between the standing and crouched sets (a hard switch at
    // half-crouch snapped the legs ~20 cm in one frame).
    const cw = THREE.MathUtils.smoothstep(p.crouch, 0.15, 0.85);
    const st = 1 - cw;

    // Direction: two neighbouring 45° sectors share the weight.
    let sector = speed > 0.05 ? Math.atan2(side, fwd) / (Math.PI / 4) : 0;
    if (sector < 0) sector += 8;
    const i0 = Math.floor(sector) % 8;
    const f = sector - Math.floor(sector);
    this.dirW.fill(0);
    this.dirW[i0] = 1 - f;
    this.dirW[(i0 + 1) % 8] += f;

    // Gait by speed: walk → run past ~2 m/s, run → sprint past ~5 m/s (the default run is 6.6 m/s).
    const toRun = THREE.MathUtils.smoothstep(speed, 1.2, 3.0);
    const toSprint = THREE.MathUtils.smoothstep(speed, 4.8, 6.8);
    const gWalk = 1 - toRun,
      gRun = toRun * (1 - toSprint),
      gSprint = toRun * toSprint;

    const still = 1 - moving;
    const aimIdle = this.aimW;
    T.set("idle", st * still * (1 - aimIdle));
    T.set("aimIdle", st * still * aimIdle);
    T.set("crouchIdle", cw * still);
    for (let d = 0; d < 8; d++) {
      const wd = this.dirW[d] * moving;
      if (wd < 1e-4) continue;
      this.addGait("walk", d, st * wd * gWalk);
      this.addGait("run", d, st * wd * gRun);
      this.addGait("sprint", d, st * wd * gSprint);
      this.addGait("crouch", d, cw * wd);
    }
    // Upper layer: the sprint clips carry the rifle low, so while aiming / firing the upper body
    // takes the aimed run clip of the same direction instead (the legs keep the sprint).
    const TU = this.targetUp;
    TU.clear();
    for (const [k, w] of T) {
      const d = DIR_OF.get(k);
      if (GAIT_OF.get(k) === "sprint" && d !== undefined && this.upper.has(KEY.run[d])) {
        TU.set(k, (TU.get(k) ?? 0) + w * (1 - this.aimW));
        TU.set(KEY.run[d], (TU.get(KEY.run[d]) ?? 0) + w * this.aimW);
      } else TU.set(k, (TU.get(k) ?? 0) + w);
    }
    let base = 0,
      baseU = 0;
    for (const k of BASE_KEYS) {
      if (!this.lower.has(k) && !this.upper.has(k)) continue;
      const w = damp(this.weights.get(k) ?? 0, T.get(k) ?? 0, 10, dt);
      this.weights.set(k, w);
      base += w;
      const wu = damp(this.weightsUp.get(k) ?? 0, TU.get(k) ?? 0, 10, dt);
      this.weightsUp.set(k, wu);
      baseU += wu;
    }
    // A mixer blends toward the bind pose when a bone's weights sum below one: keep them at one.
    if (base < 1e-4) {
      this.weights.set("idle", 1);
      base = 1;
    }
    if (baseU < 1e-4) {
      this.weightsUp.set("idle", 1);
      baseU = 1;
    }
    const baseNorm = 1 / base,
      baseNormU = 1 / baseU;

    // Phase-synced locomotion: one normalised cycle drives every moving clip; each clip's
    // own foot anchor is shifted onto it, and the rate follows the real ground speed.
    let rate = 0,
      wsum = 0;
    for (const k of GAIT_KEYS) {
      const w = this.weights.get(k) ?? 0;
      const clip = v.lower.get(k);
      if (w < 1e-3 || !clip) continue;
      const nom = v.speeds.get(k) ?? 1;
      rate += (w * THREE.MathUtils.clamp(speed / nom, 0.5, RATE_MAX[GAIT_OF.get(k)!])) / clip.duration;
      wsum += w;
    }
    if (wsum > 0) this.phase = (this.phase + (rate / wsum) * dt) % 1;
    this.idlePhase = (this.idlePhase + dt / Math.max(0.5, v.lower.get("idle")?.duration ?? 2)) % 1;

    // Airborne (a few ticks off the ground, so step flicker doesn't count), jump-up → loop → landing.
    if (p.grounded) {
      // The landing clip opens with the legs still tucked: start it at its touchdown frame (the fall already
      // blended the legs down to that frame, see preLand below).
      if (this.airTime > 0.22) this.landT = LAND_TOUCH;
      if (this.airTime > 0) this.jumpUpT = -1;
      this.airTime = 0;
    } else {
      if (this.airTime === 0 && p.vel.y > 2) this.jumpUpT = 0;
      this.airTime += dt;
      if (this.jumpUpT >= 0) this.jumpUpT += dt;
    }
    const airborne = this.airTime > 0.09 && !p.sliding;
    const upDur = v.lower.get("jumpUp")?.duration ?? 0.5;
    const loopDur = v.lower.get("jumpLoop")?.duration ?? 0.9;
    const downDur = v.lower.get("jumpDown")?.duration ?? 0.6;
    this.air = damp(this.air, airborne ? 1 : 0, airborne ? 16 : 22, dt);
    this.upShare = damp(this.upShare, airborne && this.jumpUpT >= 0 && this.jumpUpT < upDur * 0.9 ? 1 : 0, 24, dt);
    if (this.landT >= 0) {
      this.landT += dt;
      if (this.landT > downDur) this.landT = -1;
    }
    this.landW = damp(this.landW, this.landT >= 0 && this.landT < downDur * 0.75 && !airborne ? 1 : 0, 18, dt);
    // Falling: the tucked loop eases into the landing clip's touchdown frame (legs reaching for the floor), so the
    // touchdown itself no longer drops the body ~30 cm in one frame.
    this.preLand = damp(this.preLand, airborne && p.vel.y < 0 ? THREE.MathUtils.smoothstep(-p.vel.y, 1.5, 6) : 0, 10, dt);
    if (this.hitT >= 0) this.hitT += dt;

    // Upper-body overrides: reload (synced to the sim's reload progress), hit reaction.
    // Online, remote snapshots carry only a reloading flag: time the clip locally.
    const reloading = p.reload >= 0;
    if (reloading && this.reloadClock < 0) this.reloadClock = 0;
    if (!reloading) this.reloadClock = -1;
    else this.reloadClock += dt;
    const reloadP = reloading ? Math.min(1, this.reloadClock / WEAPONS[p.weapon].reloadTime) : 0;
    this.reloadW = damp(this.reloadW, reloading && p.weapon !== "sting" ? 1 : 0, 12, dt);
    // Gun on the aim (IK correction below): snap up fast, ease back out.
    // In matches the gun is always on the crosshair (third-person view: the barrel must point where the
    // shots go while standing, running or shooting); the lobby model keeps its relaxed idle.
    const aimWant = !this.showcase || this.holdAim || p.ads > 0.4 || this.sinceShot < 0.8 ? 1 : 0;
    this.aimW = damp(this.aimW, aimWant, aimWant > this.aimW ? 30 : 8, dt);
    const hitDur = 0.8;
    const hitEnv = this.hitT >= 0 && this.hitT < hitDur ? Math.min(1, this.hitT / 0.06) * (1 - THREE.MathUtils.smoothstep(this.hitT, 0.3, hitDur)) : 0;
    const overH = hitEnv * (1 - this.reloadW);
    const over = Math.min(1, this.reloadW + overH);

    // Weights. Lower layer: [ground: loco / slide] [land] [air]; upper layer: the same without the
    // slide, then (1 - over) of it plus the overrides. Every set sums to one.
    const ground = (1 - this.air) * (1 - this.landW);
    const lowLoco = ground * (1 - SLIDE_MIX * this.slideW) * baseNorm;
    const upLoco = ground * (1 - over) * baseNormU;
    for (const k of BASE_KEYS) {
      const w = this.weights.get(k) ?? 0;
      const lo = this.lower.get(k),
        up = this.upper.get(k);
      const clip = v.lower.get(k);
      let t = 0;
      if (clip) {
        const g = GAIT_OF.get(k);
        t = (g ? (this.phase + (v.phases.get(k) ?? 0)) % 1 : this.idlePhase) * clip.duration;
      }
      if (lo) {
        lo.setEffectiveWeight(w * lowLoco);
        lo.time = t;
      }
      if (up) {
        up.setEffectiveWeight((this.weightsUp.get(k) ?? 0) * upLoco);
        up.time = t;
      }
    }
    const setAir = (k: ClipKey, wl: number, t: number) => {
      const lo = this.lower.get(k),
        up = this.upper.get(k);
      if (lo) {
        lo.setEffectiveWeight(wl);
        lo.time = t;
      }
      if (up) {
        up.setEffectiveWeight(wl * (1 - over));
        up.time = t;
      }
    };
    setAir("jumpUp", this.air * this.upShare, Math.min(Math.max(0, this.jumpUpT), upDur));
    const fall = this.air * (1 - this.upShare);
    setAir("jumpLoop", fall * (1 - this.preLand), Math.max(0, this.airTime - (this.jumpUpT >= 0 ? upDur : 0)) % loopDur);
    setAir("jumpDown", (1 - this.air) * this.landW + fall * this.preLand, this.landT >= 0 ? Math.min(this.landT, downDur) : Math.min(LAND_TOUCH, downDur));
    const sl = this.lower.get("slide");
    if (sl) {
      sl.setEffectiveWeight(ground * this.slideW * SLIDE_MIX);
      sl.time = Math.min(this.slideT, SLIDE_HOLD * sl.getClip().duration);
    }
    const rl = this.upper.get("reload");
    if (rl) {
      rl.setEffectiveWeight(this.reloadW);
      rl.time = reloadP * rl.getClip().duration;
    }
    const hu = this.upper.get("hit");
    if (hu) {
      hu.setEffectiveWeight(overH);
      hu.time = Math.min(Math.max(0, this.hitT), hu.getClip().duration);
    }
    this.finish(yaw, pitch, dt);
  }

  /** Add `w` to a gait's clip for direction sector `d`; a gait without that diagonal splits it between the cardinals. */
  private addGait(g: Gait, d: number, w: number) {
    if (w < 1e-5) return;
    const key = KEY[g][d];
    const parts = DIR_PARTS[d];
    if (!this.lower.has(key) && !this.upper.has(key) && parts) {
      for (const c of parts) this.addGait(g, c, w * 0.5);
      return;
    }
    this.target.set(key, (this.target.get(key) ?? 0) + w);
  }

  /**
   * Body facing and weight shift: the legs follow the aim with a short lag (standing
   * still they only turn once the aim is ~50° off, like a step-turn), the upper body is kept
   * on the aim by faceUpper, and the body banks into turns and leans with
   * acceleration. Purely visual: hitboxes stay upright capsules.
   */
  private bodyMotion(p: PlayerSnapshot, yaw: number, dt: number) {
    const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    // The lobby model is posed facing the camera: no leg lag or lean there.
    if (this.showcase || Number.isNaN(this.bodyYaw) || dt <= 0) {
      this.bodyYaw = this.lastYaw = yaw;
      return;
    }
    const speed = Math.hypot(p.vel.x, p.vel.z);
    const moving = THREE.MathUtils.smoothstep(speed, 0.3, 1.6);
    let diff = wrap(yaw - this.bodyYaw);
    // Moving: legs catch up quickly. Still: hold until the legs are far off the aim, then turn.
    const limit = 0.85;
    // Standing: a step-turn starts once the aim is ~40° off and runs until the feet line up.
    const still = moving <= 0.05;
    if (still && Math.abs(diff) > 0.7) this.turning = true;
    if (!still || Math.abs(diff) < 0.06) this.turning = still && this.turning && Math.abs(diff) >= 0.06;
    const rate = !still ? 7 + 8 * moving : this.turning ? 6 : 0;
    if (rate > 0) this.bodyYaw = wrap(this.bodyYaw + diff * (1 - Math.exp(-rate * dt)));
    diff = wrap(yaw - this.bodyYaw);
    // Never let the legs fall further behind the aim than the limit (fast flicks drag them along).
    if (Math.abs(diff) > limit) this.bodyYaw = wrap(yaw - Math.sign(diff) * limit);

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
    this.headBone?.quaternion.copy(this.headRest);
    if (this.rig.Hips && !this.showcase) this.rig.Hips.position.copy(this.hipsRest);
    this.mixer.update(dt);
    if (!this.showcase && this.deathT < 0) this.groundFeet();
    // The upper-body correction fades out over DEATH_FADE after a kill instead of being cut (the death clip starts
    // in its own bladed pose, so cutting it snapped the shoulders and head on the first dead frame).
    const alive = this.deathT < 0;
    const fade = alive ? 1 : Math.max(0, 1 - this.deathT / DEATH_FADE);
    if (alive) this.lastPitch = pitch;
    const pitchNow = alive ? pitch : this.lastPitch * fade;
    this.faceGain = fade;
    if (fade > 0 && !this.showcase) {
      this.faceUpper(yaw, dt);
    }
    this.recoil = damp(this.recoil, 0, 18, dt);
    this.flinch = damp(this.flinch, 0, 9, dt);
    this.flinchHead = damp(this.flinchHead, 0, 10, dt);
    if (fade > 0) {
      // Only the ancestor chains are refreshed here; the renderer updates the rest.
      const share = [0.34, 0.4, 0.26];
      const right = _v1.set(Math.cos(yaw), 0, -Math.sin(yaw));
      for (let i = 0; i < this.spine.length; i++) {
        const b = this.spine[i];
        if (!b?.parent) continue;
        const ang = pitchNow * share[i] + (i === 1 ? this.recoil * 0.07 * fade : 0);
        b.parent.updateWorldMatrix(true, false);
        _q2.setFromRotationMatrix(_m1.extractRotation(b.parent.matrixWorld)).invert();
        const axis = _v2.copy(right).applyQuaternion(_q2).normalize();
        b.quaternion.premultiply(_q1.setFromAxisAngle(axis, ang));
      }
    }
    if (fade > 0 && !this.showcase) this.anchorUpper(yaw);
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
    if (alive && !this.showcase) this.plantFeet(dt);
    if (this.deathT < 0) this.holdOnAim(yaw, pitch);
    const gun = this.currentWeapon ? this.weapons.get(this.currentWeapon) : null;
    if (gun) this.muzzleWorld.copy(this.muzzleLocal).applyMatrix4(gunWorld(gun));
  }

  /**
   * Foot plant IK. The Mixamo locomotion clips skate: measured on the rifle run, the right foot slid ~0.25 m
   * backward during every stance at any speed (the clip, not the playback rate), and blending two gaits or two
   * directions under one phase adds more. Each foot is locked in the world where it lands and held there by a
   * two-bone leg IK (knee kept in its own bend plane, foot keeping the clip's world rotation) until the ankle lifts
   * at toe-off; the lock then blends back to the clip during the swing. Off in the air and while sliding.
   */
  private plantFeet(dt: number) {
    const R = this.rig;
    // Standing still the clips do not step (a turn on the spot swings the feet with the body): no lock there.
    const on = this.air < 0.15 && this.slideW < 0.15 && this.groundSpeed > 0.4;
    for (let i = 0; i < 2; i++) {
      const up = i === 0 ? R.LeftUpLeg : R.RightUpLeg;
      const knee = i === 0 ? R.LeftLeg : R.RightLeg;
      const foot = i === 0 ? R.LeftFoot : R.RightFoot;
      const toe = this.toes[i];
      const st = this.plant[i];
      if (!up || !knee || !foot || !toe) continue;
      foot.updateWorldMatrix(true, false);
      toe.updateWorldMatrix(false, false);
      const A = _pA.setFromMatrixPosition(foot.matrixWorld);
      const gy = this.root.position.y;
      const toeY = toe.matrixWorld.elements[13] - gy;
      // Plant on a flat foot; once planted, hold until the toe itself leaves the floor (releasing when the heel
      // lifted let the foot catch up the clip's drift while the toe was still on the ground: a visible skid).
      const down = on && (st.down ? toeY < PLANT_TOE + 0.03 : toeY < PLANT_TOE && A.y - gy < PLANT_ANKLE);
      const turned = Math.abs(Math.atan2(Math.sin(this.bodyYaw - st.yaw), Math.cos(this.bodyYaw - st.yaw))) > 0.5;
      if (down && (!st.down || turned || Math.hypot(A.x - st.x, A.z - st.z) > PLANT_BREAK)) {
        st.x = A.x;
        st.z = A.z;
        st.yaw = this.bodyYaw;
      }
      st.down = down;
      st.w = damp(st.w, down ? 1 : 0, down ? 40 : 16, dt);
      if (st.w < 0.01) continue;
      const T = _pT.set(A.x + (st.x - A.x) * st.w, A.y, A.z + (st.z - A.z) * st.w);
      if (Math.abs(T.x - A.x) + Math.abs(T.z - A.z) < 0.002) continue;
      // Keep the knee in its current bend plane: pole = knee away from the hip-ankle line.
      const H = _pH.setFromMatrixPosition(up.matrixWorld);
      const K = _pK.setFromMatrixPosition(knee.matrixWorld);
      const mid = _pM.copy(H).add(A).multiplyScalar(0.5);
      const pole = _pP.subVectors(K, mid);
      if (pole.lengthSq() < 1e-6) pole.set(-Math.sin(this.bodyYaw), 0, -Math.cos(this.bodyYaw));
      pole.normalize();
      _pq0.setFromRotationMatrix(_m1.extractRotation(foot.matrixWorld));
      solveTwoBone(up, knee, foot, T, pole);
      // The foot keeps the clip's world rotation (flat on the floor) whatever the leg did.
      foot.parent!.updateWorldMatrix(false, false);
      _pq1.setFromRotationMatrix(_m1.extractRotation(foot.parent!.matrixWorld)).invert();
      foot.quaternion.copy(_pq1.multiply(_pq0));
      foot.updateWorldMatrix(false, true);
    }
  }

  /** Dev checks: the held gun's barrel direction (weapon −Z) in world space, or null without a gun. */
  gunForward(out: THREE.Vector3): THREE.Vector3 | null {
    const gun = this.currentWeapon ? this.weapons.get(this.currentWeapon) : null;
    if (!gun) return null;
    const e = gunWorld(gun).elements;
    return out.set(-e[8], -e[9], -e[10]).normalize();
  }

  /**
   * Keep the feet on the floor where the clips miss it: after a landing (the landing clip's legs were still
   * tucked, the body looked like it floated) the hips are lowered onto the lower toe; while sliding (the heel sank
   * into the floor) they are raised until it rests on it.
   */
  private groundFeet() {
    const w = this.landW * (1 - this.air);
    const s = this.slideW * (1 - this.air);
    const hips = this.rig.Hips;
    if ((w < 0.01 && s < 0.01) || !hips?.parent || this.toes.length === 0) return;
    let low = Infinity;
    for (const t of this.toes) {
      t.updateWorldMatrix(true, false);
      low = Math.min(low, t.matrixWorld.elements[13]);
    }
    const h = low - this.root.position.y - TOE_GROUND;
    // The measured toe is already the blended pose: take its full height out (fading in over the first 0.05 weight).
    let lift = h > 0 ? h * Math.min(1, w * 20) : 0;
    // Sliding: the slide clip (mixed over the crouch) drove the outstretched heel ~30 cm into the floor; raise
    // the hips until it rests on it (this also brings the drawn head nearer the crouched hitbox).
    if (h < 0) lift = h * Math.min(1, s * 4);
    if (Math.abs(lift) <= 0.005) return;
    const par = hips.parent;
    par.updateWorldMatrix(true, false);
    const p = _fa.setFromMatrixPosition(hips.matrixWorld);
    _m2.copy(par.matrixWorld).invert();
    const l0 = _fb.copy(p).applyMatrix4(_m2);
    const l1 = _fc.copy(p).setY(p.y - lift).applyMatrix4(_m2);
    hips.position.add(l1.sub(l0));
    sync(hips);
  }

  /**
   * The clips are not centred on the player's position (the strafing and crouch clips carry the hips 5-15 cm to
   * one side, the stride pumps them back and forth). A slow average of the hips' offset in the aim frame is taken
   * back out through the hips bone, so the body is centred on the capsule the hitboxes use; the stride's own
   * sway stays; while sliding the offset is removed at once. The hips' world matrix must be current; it is left
   * current.
   */
  private centreHips(hips: THREE.Object3D, aimYaw: number, dt: number) {
    const par = hips.parent;
    if (!par) return;
    const p = _fa.setFromMatrixPosition(hips.matrixWorld);
    const sY = Math.sin(aimYaw),
      cY = Math.cos(aimYaw);
    const dx = p.x - this.root.position.x,
      dz = p.z - this.root.position.z;
    const f = -sY * dx - cY * dz,
      l = -cY * dx + sY * dz;
    if (!this.hipsOffInit) {
      this.hipsOffF = f;
      this.hipsOffL = l;
      this.hipsOffInit = true;
    } else {
      const k = 1 - Math.exp(-dt / HIPS_TAU);
      this.hipsOffF += (f - this.hipsOffF) * k;
      this.hipsOffL += (l - this.hipsOffL) * k;
    }
    // While sliding the offset is taken out at once (the slide clip drifts ~1 m forward in the hips).
    const sw = this.slideW;
    const offF = this.hipsOffF + (f - this.hipsOffF) * sw,
      offL = this.hipsOffL + (l - this.hipsOffL) * sw;
    // World shift that takes the offset out (forward = (-sin, -cos), left = (-cos, sin)), as a local hips shift.
    const wx = sY * offF + cY * offL,
      wz = cY * offF - sY * offL;
    _m2.copy(par.matrixWorld).invert();
    const l0 = _fb.copy(p).applyMatrix4(_m2);
    const l1 = _fc.copy(p).add(_fd.set(wx, 0, wz)).applyMatrix4(_m2);
    hips.position.add(l1.sub(l0).multiplyScalar(this.faceGain));
    sync(hips);
  }

  /**
   * Bone chain and rest-pose frames for faceUpper, read once from the bind pose (the model faces the game's
   * forward there): the shoulder line's yaw (the arm joints are not exactly level), the head's forward / up and
   * the chest's up axes in their own bone frames, so they can be turned back into world directions every frame,
   * and the visible head's centre in the head bone's frame. Null (the correction is skipped) when the rig is not
   * hips > lower spine > upper spine > neck > head with both arms under the upper spine.
   */
  private measureFaceRest() {
    const R = this.rig;
    const [s0, s1, neck] = this.spine;
    const head = this.headBone;
    const hips = R.Hips,
      la = R.LeftArm,
      ra = R.RightArm;
    if (!hips || !la || !ra || !s0 || !s1 || !neck || !head) return null;
    // Rigs with a Spine2 list [Spine1, Spine2]; this LOD lists [Spine1, Spine]: order them parent first.
    const [lower, upper] = s1.parent === s0 ? [s0, s1] : s0.parent === s1 ? [s1, s0] : [null, null];
    if (!lower || !upper || lower.parent !== hips || neck.parent !== upper || head.parent !== neck) return null;
    const pathTo = (bone: THREE.Object3D) => {
      const path: THREE.Object3D[] = [];
      let o: THREE.Object3D | null = bone;
      while (o && o !== upper) {
        path.unshift(o);
        o = o.parent;
      }
      return o === upper ? path : null;
    };
    const lp = pathTo(la),
      rp = pathTo(ra);
    if (!lp || !rp) return null;
    this.root.updateMatrixWorld(true);
    const a = la.getWorldPosition(new THREE.Vector3());
    const b = ra.getWorldPosition(new THREE.Vector3());
    const inv = (o: THREE.Object3D) => o.getWorldQuaternion(new THREE.Quaternion()).invert();
    const hq = inv(head);
    // Head centre in the head bone's frame: centre of the head-weighted vertices' bounding box (the visible head).
    const headC = new THREE.Vector3();
    let best = 0;
    this.model.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (!m.isSkinnedMesh) return;
      const hb = m.skeleton.bones.indexOf(head as THREE.Bone);
      const si = m.geometry.attributes.skinIndex,
        sw = m.geometry.attributes.skinWeight,
        pos = m.geometry.attributes.position;
      if (hb < 0 || !si || !sw) return;
      const mn = new THREE.Vector3(Infinity, Infinity, Infinity),
        mx = new THREE.Vector3(-Infinity, -Infinity, -Infinity),
        t = new THREE.Vector3();
      let n = 0;
      for (let i = 0; i < si.count; i++) {
        let w = 0;
        for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === hb) w += sw.getComponent(i, k);
        if (w < 0.85) continue;
        t.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
        mn.min(t);
        mx.max(t);
        n++;
      }
      if (n > best) {
        best = n;
        headC.copy(mn).add(mx).multiplyScalar(0.5);
      }
    });
    if (best === 0) headC.copy(head.getWorldPosition(new THREE.Vector3())).add(_fa.set(0, 0.1, 0));
    headC.applyMatrix4(head.matrixWorld.clone().invert());
    return {
      hips,
      lower,
      upper,
      neck,
      head,
      leftArm: lp,
      rightArm: rp,
      headC,
      shoulderYaw: Math.atan2(-(b.z - a.z), b.x - a.x),
      headF: new THREE.Vector3(0, 0, -1).applyQuaternion(hq),
      headU: new THREE.Vector3(0, 1, 0).applyQuaternion(hq),
      chestU: new THREE.Vector3(0, 1, 0).applyQuaternion(inv(upper)),
    };
  }

  /**
   * Upper body facing and stabilisation, after the mixer and before the aim pitch. The Mixamo rifle clips are
   * bladed (shoulders 40-70 degrees right of the facing, the head swinging up to 37 degrees left in the sprint),
   * which read as an operator running turned and looking left, and their hips pump 10-20 cm off the capsule the
   * hitboxes use. In order (all rotations about world axes, independent of the rig's bone axes; each bone's world
   * matrix is refreshed only down the chain, parents first):
   *  1. hips centred on the player's position (centreHips);
   *  2. shoulder line turned to the aim yaw through the two spine bones, head forward axis through neck and head;
   *  3. chest and head roll about the aim axis levelled;
   * Then finish() adds the aim pitch and calls anchorUpper (head brought back over the player's position).
   * Everything is a function of the current pose, so it is as smooth as the animation itself; the legs keep the
   * clip's own (bladed / strafing) facing.
   */
  private faceUpper(yaw: number, dt: number) {
    const c = this.faceRest;
    if (!c) return;
    const { hips, lower, upper, neck, head } = c;
    hips.updateWorldMatrix(true, false);
    this.centreHips(hips, yaw, dt);
    sync(lower);
    sync(upper);
    this.faceYaw(c, yaw);
    // Level the roll about the aim axis (positive = tilted to the left).
    const sY = Math.sin(yaw),
      cY = Math.cos(yaw);
    const fwd = _fc.set(-sY, 0, -cY);
    const left = _fd.set(-cY, 0, sY);
    const rc = rollAbout(c.chestU, upper, fwd, left) * ROLL_CHEST * this.faceGain * 0.5;
    _fq2.setFromAxisAngle(fwd, rc);
    turnW(lower, _fq2);
    turnW(upper, _fq2);
    sync(neck);
    sync(head);
    const rh = rollAbout(c.headU, head, fwd, left) * ROLL_HEAD * this.faceGain;
    turnW(neck, _fq2.setFromAxisAngle(fwd, rh * 0.4));
    turnW(head, _fq2.setFromAxisAngle(fwd, rh * 0.6));
  }

  /**
   * Head over the body line, after the aim pitch has been added to the spine: the head's centre is brought back over
   * the player's position by leaning the chest (forward / back about the aim's right axis, sideways about its
   * axis) with the neck and head taking part of it back so the face stays level, then the yaw is corrected once
   * more (the lean turned the shoulders and head a few degrees). Looking far up or down would otherwise carry the
   * head 30-50 cm off the capsule; the gun is on the aim through the arm IK regardless. Softened in the air.
   */
  private anchorUpper(yaw: number) {
    const c = this.faceRest;
    if (!c) return;
    const { hips, lower, upper, neck, head } = c;
    hips.updateWorldMatrix(true, false);
    sync(lower);
    sync(upper);
    sync(neck);
    sync(head);
    const sY = Math.sin(yaw),
      cY = Math.cos(yaw);
    const fwd = _fc.set(-sY, 0, -cY);
    const left = _fd.set(-cY, 0, sY);
    const right = _fe.set(cY, 0, -sY);
    const w = (1 - 0.5 * this.air) * this.faceGain;
    // Up to four passes (steep pitches need the extra one); stops early once the head is within 1.5 cm of the line.
    for (let pass = 0; pass < 4; pass++) {
      const hc = _fa.copy(c.headC).applyMatrix4(head.matrixWorld);
      const pv = _fb.setFromMatrixPosition(lower.matrixWorld);
      const dx = hc.x - this.root.position.x,
        dz = hc.z - this.root.position.z;
      const ef = dx * fwd.x + dz * fwd.z - HEAD_AHEAD;
      const el = dx * left.x + dz * left.z;
      if (pass >= 2 && Math.abs(ef) < 0.015 && Math.abs(el) < 0.015) break;
      const lever = Math.max(0.3, hc.y - pv.y);
      // Head ahead of the line: turn the chest back about the aim's right axis (positive turn = head toward the back);
      // head to the left: turn it about the aim axis (positive = head toward the right).
      const pitch = THREE.MathUtils.clamp((ef / lever) * w * ANCHOR_GAIN, -0.9, 0.9);
      const bank = THREE.MathUtils.clamp((el / lever) * w * ANCHOR_SIDE, -0.22, 0.22);
      _fq2.setFromAxisAngle(right, pitch * 0.5).premultiply(_fq3.setFromAxisAngle(fwd, bank * 0.5));
      turnW(lower, _fq2);
      turnW(upper, _fq2);
      sync(neck);
      sync(head);
      // The neck and head take part of the turn back, so the face keeps looking where the aim points and stays level.
      _fq2.setFromAxisAngle(right, -pitch * 0.2).premultiply(_fq3.setFromAxisAngle(fwd, -bank * 0.5));
      turnW(neck, _fq2);
      turnW(head, _fq2);
    }
    this.faceYaw(c, yaw);
  }

  /** Shoulder line, then head forward, turned to the aim yaw (see faceUpper); the upper spine's world matrix must be current. */
  private faceYaw(c: NonNullable<RiggedAvatar["faceRest"]>, yaw: number) {
    const { lower, upper, neck, head, leftArm, rightArm } = c;
    for (let i = 0; i < leftArm.length; i++) sync(leftArm[i]);
    for (let i = 0; i < rightArm.length; i++) sync(rightArm[i]);
    const p0 = _fa.setFromMatrixPosition(leftArm[leftArm.length - 1].matrixWorld);
    const p1 = _fb.setFromMatrixPosition(rightArm[rightArm.length - 1].matrixWorld);
    const es = wrapAngle(Math.atan2(-(p1.z - p0.z), p1.x - p0.x) - c.shoulderYaw - yaw);
    _fq2.setFromAxisAngle(UP_AXIS, -es * FACE_SHOULDER * this.faceGain * 0.5);
    turnW(lower, _fq2);
    turnW(upper, _fq2);
    sync(neck);
    sync(head);
    const hf = _fa.copy(c.headF).applyQuaternion(_fq.setFromRotationMatrix(_m1.extractRotation(head.matrixWorld)));
    const eh = wrapAngle(Math.atan2(-hf.x, -hf.z) - yaw);
    _fq2.setFromAxisAngle(UP_AXIS, -eh * FACE_HEAD * this.faceGain * 0.5);
    turnW(neck, _fq2);
    turnW(head, _fq2);
  }

  /**
   * Hands on the gun. The clips already carry the rifle, so this is only a correction:
   *  - aiming / firing (aimW): the gun's world rotation is compared with the aim (yaw, pitch,
   *    no roll) and the residual, limited to IK_MAX, is applied to the right arm about the
   *    shoulder (the hand carries the gun, so the gun lands exactly on the aim);
   *  - always (except while reloading): the left hand goes back onto the handguard (the pistol's
   *    support grip) with two-bone IK, since the clips' hands only roughly fit this weapon.
   */
  private holdOnAim(yaw: number, pitch: number) {
    const R = this.rig;
    const gun = this.currentWeapon ? this.weapons.get(this.currentWeapon) : null;
    const ra = R.RightArm,
      la = R.LeftArm,
      lf = R.LeftForeArm,
      lh = R.LeftHand;
    if (!gun || !ra || !la || !lf || !lh || !this.currentWeapon) return;
    const wR = this.aimW * (1 - this.reloadW);
    const wL = 1 - this.reloadW;
    this.aimError = 0;
    if (wR > 0.01) {
      const aimQ = _qAim.setFromEuler(_eAim.set(pitch + this.recoil * 0.016, yaw, 0, "YXZ"));
      // Residual: aim · gun⁻¹ (a world rotation), clamped, then weighted.
      gunWorld(gun).decompose(_vA, _qA, _vScl);
      const resid = _qB.copy(aimQ).multiply(_qA.invert());
      if (resid.w < 0) resid.set(-resid.x, -resid.y, -resid.z, -resid.w);
      this.aimError = 2 * Math.acos(Math.min(1, resid.w));
      const k = Math.min(1, IK_MAX / Math.max(1e-6, this.aimError)) * wR;
      resid.slerp(_qYaw.identity(), 1 - k);
      rotateWorld(ra, resid);
    }
    if (wL > 0.01) {
      this.ikSave[0].copy(la.quaternion);
      this.ikSave[1].copy(lf.quaternion);
      const support = _vB.copy(weaponSpec(this.currentWeapon, true).supportGrip).applyMatrix4(gunWorld(gun));
      const yawQ = _qYaw.setFromAxisAngle(_vUp.set(0, 1, 0), yaw);
      _vPole.set(-0.6, -0.8, 0.1).applyQuaternion(yawQ);
      // The support point is where the palm closes on the gun, not where the wrist goes: solve the wrist
      // for the target minus the wrist-to-palm offset (twice, the hand turns a little with the forearm).
      this.ikSave[2].copy(lh.quaternion);
      solveTwoBone(la, lf, lh, support, _vPole);
      const rel = this.variant.leftRel;
      // Hand orientation: the clip's own grip, carried onto the gun's frame (palm under the handguard).
      const turnHand = () => {
        if (!rel || !lh.parent) return;
        _qA.setFromRotationMatrix(_m1.extractRotation(gunWorld(gun))).multiply(rel);
        lh.parent.updateWorldMatrix(true, false);
        _qB.setFromRotationMatrix(_m1.extractRotation(lh.parent.matrixWorld)).invert();
        lh.quaternion.copy(_qB.multiply(_qA));
      };
      turnHand();
      for (let it = 0; it < 2 && this.leftMid; it++) {
        lh.updateWorldMatrix(true, false);
        const w = _vC.setFromMatrixPosition(lh.matrixWorld);
        const off = palm(lh, this.leftMid, _vD).sub(w);
        solveTwoBone(la, lf, lh, _vE.copy(support).sub(off), _vPole);
        turnHand();
      }
      if (wL < 0.999) {
        la.quaternion.slerpQuaternions(this.ikSave[0], _qB.copy(la.quaternion), wL);
        lf.quaternion.slerpQuaternions(this.ikSave[1], _qB.copy(lf.quaternion), wL);
        lh.quaternion.slerpQuaternions(this.ikSave[2], _qB.copy(lh.quaternion), wL);
      }
    }
  }
  /**
   * Closes the support hand's fingers around the handguard: each finger joint turns about the axis
   * across the finger and the palm normal (world space, so the rig's bone axes don't matter).
   */
  private curlLeft(w: number) {
    const lh = this.rig.LeftHand;
    const chains = this.leftFingers;
    if (!lh || chains.length < 4 || w < 0.01) return;
    lh.updateWorldMatrix(true, true);
    const W = _vA.setFromMatrixPosition(lh.matrixWorld);
    const I = _vB.setFromMatrixPosition(chains[0][0].matrixWorld);
    const K = _vC.setFromMatrixPosition(chains[3][0].matrixWorld);
    // Palm normal (out of the palm, toward the gun): the sign is fixed by the left hand's chirality.
    const n = _vD.copy(I).sub(W).cross(_vE.copy(K).sub(W)).normalize().multiplyScalar(LEFT_PALM_SIGN);
    for (const chain of chains) {
      for (let j = 0; j < 3; j++) {
        const b = chain[j];
        b.updateWorldMatrix(true, false);
        chain[j + 1].updateWorldMatrix(true, false);
        const d = _v1.setFromMatrixPosition(chain[j + 1].matrixWorld).sub(_v2.setFromMatrixPosition(b.matrixWorld));
        if (d.lengthSq() < 1e-10) continue;
        const axis = _v3.copy(d).normalize().cross(n);
        if (axis.lengthSq() < 1e-8) continue;
        rotateWorld(b, _q1.setFromAxisAngle(axis.normalize(), FINGER_CURL[j] * w));
      }
    }
  }
  /** Lobby model: stand in the shouldered, aimed idle instead of the relaxed one. */
  holdAim = false;
  /** Angle (rad) the clip's gun was off the aim before the correction (dev / measurement). */
  aimError = 0;
  private readonly ikSave = Array.from({ length: 3 }, () => new THREE.Quaternion());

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
    if (gun) this.muzzleWorld.copy(this.muzzleLocal).applyMatrix4(gunWorld(gun));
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
