import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { teamIndex, WEAPONS, type PlayerSnapshot, type WeaponId } from "@halogen/shared";
import { Kit, camoTexture, surfaceMaterial, type Surface } from "./Kit";
import { weaponGeometry, weaponSpec } from "./WeaponModels";

/*
 * Realistic tactical operator: 1.80 m, natural proportions, camouflage
 * uniform, plate carrier with pouches, helmet with headset and eyewear,
 * gloves, knee pads, boots. Built as ONE skinned mesh (rigid per-bone
 * skinning; joints hidden by gear and fabric overlap) carrying all four
 * weapons on their own bones — so a fully animated combatant costs a single
 * draw call. Arms are posed with analytic two-bone IK onto the weapon grips.
 */

// ── Surfaces ──────────────────────────────────────────────────────────
// Black tactical operator: ballistic helmet with headset, red-lens goggles and
// respirator mask, black plate carrier and webbing, grey combat shirt, knee pads.
// Blacks sit a little above zero so the forms still shade in daylight.
const FABRIC: Surface = { color: 0x4d4f53, roughness: 0.95, metalness: 0, camo: 0.12 };
const PANTS: Surface = { color: 0x29292c, roughness: 0.95, metalness: 0, camo: 0.1 };
const PANTS_UPPER: Surface = { color: 0x3b3d41, roughness: 0.95, metalness: 0, camo: 0.12 };
const GEAR: Surface = { color: 0x242527, roughness: 0.88, metalness: 0.02 };
const GEAR_DARK: Surface = { color: 0x1a1b1d, roughness: 0.9, metalness: 0.02 };
const STRAP: Surface = { color: 0x151617, roughness: 0.8, metalness: 0.02 };
const HELMET: Surface = { color: 0x212225, roughness: 0.6, metalness: 0.08 };
const MASK: Surface = { color: 0x18191a, roughness: 0.92, metalness: 0 };
const GOGGLE: Surface = { color: 0xb5241d, roughness: 0.08, metalness: 0.3, emissive: 0x2c0604 };
const GLOVE: Surface = { color: 0x171717, roughness: 0.85, metalness: 0 };
const BOOT: Surface = { color: 0x19191a, roughness: 0.7, metalness: 0 };
const SOLE: Surface = { color: 0x101010, roughness: 0.95, metalness: 0 };
const HARDWARE: Surface = { color: 0x202226, roughness: 0.45, metalness: 0.7 };
const PAD: Surface = { color: 0x141415, roughness: 0.55, metalness: 0.04 };

type V3 = [number, number, number];

const BONES = [
  "root", "hips", "spine", "chest", "neck", "head",
  "upperArmL", "foreArmL", "handL", "upperArmR", "foreArmR", "handR",
  "thighL", "shinL", "footL", "thighR", "shinR", "footR",
  "gun", "gun_vanta", "gun_breaker", "gun_lance", "gun_sting", "gun_ravager", "gun_hornet", "gun_mp40",
] as const;
type BoneName = (typeof BONES)[number];
const BI = Object.fromEntries(BONES.map((b, i) => [b, i])) as Record<BoneName, number>;

/** Bind-pose joint positions (absolute, metres). Arms hang straight down. */
const JOINT: Record<BoneName, V3> = {
  root: [0, 0, 0],
  hips: [0, 0.97, 0],
  spine: [0, 1.07, 0],
  chest: [0, 1.29, 0],
  neck: [0, 1.5, 0],
  head: [0, 1.58, 0],
  upperArmL: [-0.2, 1.45, 0],
  foreArmL: [-0.2, 1.15, 0],
  handL: [-0.2, 0.88, 0],
  upperArmR: [0.2, 1.45, 0],
  foreArmR: [0.2, 1.15, 0],
  handR: [0.2, 0.88, 0],
  thighL: [-0.1, 0.92, 0],
  shinL: [-0.1, 0.5, 0],
  footL: [-0.1, 0.09, 0],
  thighR: [0.1, 0.92, 0],
  shinR: [0.1, 0.5, 0],
  footR: [0.1, 0.09, 0],
  gun: [0.02, 1.36, -0.26],
  gun_vanta: [0.02, 1.36, -0.26],
  gun_breaker: [0.02, 1.36, -0.26],
  gun_lance: [0.02, 1.36, -0.26],
  gun_sting: [0.02, 1.36, -0.26],
  gun_ravager: [0.02, 1.36, -0.26],
  gun_hornet: [0.02, 1.36, -0.26],
  gun_mp40: [0.02, 1.36, -0.26],
};
const PARENT: Partial<Record<BoneName, BoneName>> = {
  hips: "root", spine: "hips", chest: "spine", neck: "chest", head: "neck",
  upperArmL: "chest", foreArmL: "upperArmL", handL: "foreArmL",
  upperArmR: "chest", foreArmR: "upperArmR", handR: "foreArmR",
  thighL: "hips", shinL: "thighL", footL: "shinL",
  thighR: "hips", shinR: "thighR", footR: "shinR",
  gun: "chest", gun_vanta: "gun", gun_breaker: "gun", gun_lance: "gun", gun_sting: "gun", gun_ravager: "gun", gun_hornet: "gun", gun_mp40: "gun",
};
const UPPER_ARM = 0.3;
/** Forearm + hand: the IK places the palm, not the wrist, on the grip. */
const FORE_ARM = 0.335;

/** Build the bind-pose body: part name = bone it is rigidly skinned to. */
const buildBody = (accent: number): Map<BoneName, THREE.BufferGeometry> => {
  const k = new Kit();
  const ACCENT: Surface = { color: accent, roughness: 0.6, metalness: 0, emissive: 0 };
  const IR: Surface = { color: accent, roughness: 0.4, metalness: 0, emissive: new THREE.Color(accent).multiplyScalar(0.18).getHex() };
  // Legs (both sides).
  for (const [side, sx] of [["L", -1], ["R", 1]] as const) {
    const x = 0.1 * sx;
    const thigh = `thigh${side}`, shin = `shin${side}`, foot = `foot${side}`;
    k.limb([x, 0.95, 0.005], [x, 0.53, -0.012], 0.096, 0.072, PANTS_UPPER, thigh, 12);
    k.blob(0.076, 0.066, 0.066, PANTS, [x, 0.52, -0.01], [0, 0, 0], shin, 10, 8);
    k.box(0.11, 0.14, 0.05, PAD, [x, 0.5, -0.068], [0.08, 0, 0], shin, 0.022); // knee pad
    k.box(0.1, 0.02, 0.054, GEAR, [x, 0.53, -0.07], [0.08, 0, 0], shin, 0.006);
    k.box(0.1, 0.02, 0.054, GEAR, [x, 0.48, -0.071], [0.08, 0, 0], shin, 0.006);
    k.limb([x, 0.5, -0.01], [x, 0.13, 0.008], 0.067, 0.054, PANTS, shin, 12);
    k.box(0.105, 0.11, 0.17, BOOT, [x, 0.115, -0.005], [0, 0, 0], foot, 0.03);
    k.box(0.1, 0.075, 0.13, BOOT, [x, 0.06, -0.085], [0, 0, 0], foot, 0.03);
    k.box(0.112, 0.03, 0.272, SOLE, [x, 0.015, -0.046], [0, 0, 0], foot, 0.01);
    k.limb([x, 0.83, 0.002], [x, 0.805, 0.001], 0.094, 0.092, STRAP, thigh, 12); // thigh straps
    k.limb([x, 0.7, -0.002], [x, 0.675, -0.003], 0.086, 0.084, STRAP, thigh, 12);
    // Cargo pocket.
    k.box(0.03, 0.12, 0.09, PANTS, [x + 0.075 * sx, 0.72, 0.0], [0, 0, 0], thigh, 0.015);
  }
  // Drop-leg holster (right) and pelvis/belt.
  k.box(0.06, 0.17, 0.1, GEAR_DARK, [0.17, 0.74, 0.01], [0.05, 0, 0], "thighR", 0.02);
  k.box(0.05, 0.12, 0.09, GEAR, [-0.168, 0.75, 0.0], [0.03, 0, 0], "thighL", 0.016); // thigh rig
  k.blob(0.175, 0.12, 0.128, PANTS_UPPER, [0, 0.95, 0], [0, 0, 0], "hips");
  const belt = new THREE.CylinderGeometry(0.168, 0.168, 0.055, 18, 1, true);
  k.add(belt, STRAP, [0, 1.0, 0], [0, 0, 0], "hips", [1, 1, 0.78]);
  k.box(0.06, 0.045, 0.02, HARDWARE, [0, 1.0, -0.135], [0, 0, 0], "hips", 0.006);
  k.box(0.09, 0.1, 0.07, GEAR, [-0.13, 0.97, 0.09], [0, 0.4, 0], "hips", 0.02);
  // Torso under the vest.
  k.blob(0.155, 0.15, 0.115, FABRIC, [0, 1.12, 0], [0, 0, 0], "spine");
  k.blob(0.19, 0.2, 0.13, FABRIC, [0, 1.33, 0.005], [0, 0, 0], "chest");
  for (const sx of [-1, 1]) k.blob(0.075, 0.07, 0.075, FABRIC, [0.185 * sx, 1.43, 0], [0, 0, 0], "chest", 10, 8);
  // Plate carrier: plates, cummerbund, shoulder straps, pouches, radio, hydration.
  k.box(0.3, 0.32, 0.055, GEAR, [0, 1.3, -0.135], [0.06, 0, 0], "chest", 0.025);
  k.box(0.3, 0.34, 0.05, GEAR, [0, 1.31, 0.135], [-0.05, 0, 0], "chest", 0.025);
  for (const sx of [-1, 1]) {
    k.box(0.045, 0.17, 0.24, GEAR, [0.175 * sx, 1.2, 0], [0, 0, 0], "spine", 0.015);
    k.box(0.07, 0.025, 0.27, STRAP, [0.11 * sx, 1.475, 0], [0, 0, 0], "chest", 0.01);
    k.box(0.1, 0.032, 0.13, GEAR, [0.19 * sx, 1.482, 0], [0, 0, -0.3 * sx], "chest", 0.014); // shoulder pad
  }
  for (let i = -1; i <= 1; i++) {
    k.box(0.078, 0.11, 0.05, i === 0 ? STRAP : GEAR_DARK, [i * 0.088, 1.2, -0.175], [0.04, 0, 0], "chest", 0.012);
    k.box(0.08, 0.025, 0.055, GEAR, [i * 0.088, 1.26, -0.176], [0.04, 0, 0], "chest", 0.008);
  }
  k.box(0.17, 0.07, 0.04, GEAR_DARK, [0, 1.385, -0.17], [0.06, 0, 0], "chest", 0.01);
  k.box(0.045, 0.1, 0.03, GEAR_DARK, [-0.115, 1.335, -0.172], [0.06, 0, 0], "chest", 0.008); // radio
  k.capsule([-0.125, 1.385, -0.172], [-0.128, 1.45, -0.168], 0.004, HARDWARE, "chest");
  k.box(0.07, 0.12, 0.05, GEAR_DARK, [-0.1, 1.33, 0.19], [0, 0, 0], "chest", 0.012);
  k.capsule([-0.11, 1.38, 0.2], [-0.12, 1.62, 0.22], 0.005, HARDWARE, "chest");
  k.box(0.2, 0.26, 0.03, GEAR_DARK, [0.02, 1.31, 0.172], [-0.05, 0, 0], "chest", 0.012);
  k.box(0.06, 0.045, 0.006, IR, [0.02, 1.4, 0.19], [-0.05, 0, 0], "chest", 0.002);
  // Neck & head: gaiter, balaclava, respirator, red-lens goggles, helmet with rails, headset and boom mic.
  k.limb([0, 1.47, 0.0], [0, 1.6, -0.01], 0.06, 0.054, MASK, "neck", 10);
  k.limb([0, 1.465, 0.0], [0, 1.53, -0.002], 0.075, 0.066, GEAR, "neck", 10); // collar
  k.blob(0.084, 0.104, 0.098, MASK, [0, 1.666, -0.004], [0, 0, 0], "head");
  k.blob(0.074, 0.05, 0.078, MASK, [0, 1.616, -0.022], [0, 0, 0], "head"); // jaw
  // Respirator: muzzle cup, exhale valve, twin side filters.
  k.blob(0.042, 0.037, 0.036, GEAR_DARK, [0, 1.617, -0.086], [0, 0, 0], "head", 10, 8);
  k.box(0.03, 0.022, 0.02, HARDWARE, [0, 1.611, -0.118], [0, 0, 0], "head", 0.006);
  for (const sx of [-1, 1]) k.blob(0.021, 0.021, 0.014, GEAR, [0.047 * sx, 1.609, -0.08], [0, -0.6 * sx, 0], "head", 8, 6);
  // Goggles: frame, red lens, strap round the back of the helmet.
  k.box(0.168, 0.062, 0.034, GEAR_DARK, [0, 1.68, -0.09], [0, 0, 0], "head", 0.015);
  k.box(0.15, 0.042, 0.012, GOGGLE, [0, 1.68, -0.109], [0, 0, 0], "head", 0.006);
  const strap = new THREE.CylinderGeometry(1, 1, 1, 20, 1, true, -2.15, 4.3);
  k.add(strap, STRAP, [0, 1.686, 0.006], [0, 0, 0], "head", [0.1205, 0.024, 0.1335]);
  // High-cut helmet shell, side rails, NVG shroud, identity patches.
  const helm = new THREE.SphereGeometry(1, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.56);
  k.add(helm, HELMET, [0, 1.694, 0.006], [0.2, 0, 0], "head", [0.124, 0.116, 0.136]);
  k.box(0.2, 0.012, 0.03, HELMET, [0, 1.722, -0.118], [0.25, 0, 0], "head", 0.005); // brow rim
  for (const sx of [-1, 1]) {
    k.box(0.012, 0.028, 0.11, HARDWARE, [0.122 * sx, 1.712, 0.01], [0.2, 0, 0], "head", 0.004); // rail
    k.blob(0.03, 0.043, 0.037, GEAR_DARK, [0.097 * sx, 1.646, 0.008], [0, 0, 0], "head", 10, 8); // headset cup
    k.box(0.004, 0.026, 0.04, IR, [0.1215 * sx, 1.748, 0.04], [0.2, 0, 0.32 * sx], "head", 0.0015);
    k.capsule([0.088 * sx, 1.655, -0.03], [0.05 * sx, 1.585, -0.052], 0.0045, STRAP, "head"); // chin strap
  }
  k.box(0.048, 0.042, 0.02, HARDWARE, [0, 1.762, -0.108], [-0.42, 0, 0], "head", 0.006); // NVG shroud
  k.box(0.05, 0.035, 0.006, IR, [0, 1.74, 0.132], [0.42, 0, 0], "head", 0.002);
  k.capsule([-0.1, 1.636, -0.012], [-0.052, 1.612, -0.098], 0.0038, HARDWARE, "head"); // boom mic
  k.blob(0.009, 0.008, 0.012, GEAR_DARK, [-0.05, 1.611, -0.102], [0, 0, 0], "head", 6, 5);
  // Arms (both): sleeves, elbow pads, armband (identity colour), gloves.
  for (const [side, sx] of [["L", -1], ["R", 1]] as const) {
    const x = 0.2 * sx;
    k.limb([x, 1.45, 0], [x, 1.155, 0], 0.06, 0.05, FABRIC, `upperArm${side}`, 10);
    k.box(0.02, 0.1, 0.08, GEAR, [x + 0.05 * sx, 1.37, 0], [0, 0, 0], `upperArm${side}`, 0.008); // arm panel
    if (side === "L") k.limb([x, 1.36, 0], [x, 1.31, 0], 0.058, 0.057, ACCENT, "upperArmL", 10);
    k.blob(0.05, 0.05, 0.05, FABRIC, [x, 1.15, 0], [0, 0, 0], `foreArm${side}`, 8, 6);
    k.box(0.07, 0.08, 0.05, PAD, [x, 1.15, 0.035], [0, 0, 0], `foreArm${side}`, 0.015);
    k.limb([x, 1.15, 0], [x, 0.905, 0], 0.05, 0.039, FABRIC, `foreArm${side}`, 10);
    k.limb([x, 0.93, 0], [x, 0.885, 0], 0.039, 0.037, GLOVE, `foreArm${side}`, 10);
    k.box(0.055, 0.09, 0.03, GLOVE, [x, 0.84, 0], [0, 0, 0], `hand${side}`, 0.012);
    k.box(0.05, 0.045, 0.045, GLOVE, [x, 0.79, -0.012], [0, 0, 0], `hand${side}`, 0.015);
  }
  const out = new Map<BoneName, THREE.BufferGeometry>();
  for (const part of k.parts()) out.set(part as BoneName, k.mergedPart(part)!);
  k.dispose();
  return out;
};

/** Merge bone-tagged geometries into one skinned geometry. */
const skinnedGeometry = (parts: Map<BoneName, THREE.BufferGeometry>): THREE.BufferGeometry => {
  const geos: THREE.BufferGeometry[] = [];
  for (const [bone, g] of parts) {
    const n = g.getAttribute("position").count;
    const idx = new Uint16Array(n * 4);
    const w = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      idx[i * 4] = BI[bone];
      w[i * 4] = 1;
    }
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(idx, 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(w, 4));
    geos.push(g);
  }
  const merged = mergeGeometries(geos, false)!;
  merged.computeBoundingSphere();
  merged.boundingSphere!.radius = 1.4;
  merged.boundingSphere!.center.set(0, 0.95, 0);
  return merged;
};

/**
 * The operator is built once (~110 ms) with a sentinel accent colour; each
 * player colour is then a geometry sharing every attribute except colour and
 * emissive, so 8 joining players cost ~1 ms instead of a ~1 s hitch.
 */
const SENTINEL = 0xff00fe;
let template: { geo: THREE.BufferGeometry; accent: Uint32Array; ir: Uint32Array; shirt: Uint32Array; trousers: Uint32Array } | null = null;
/** Team suit colours [shirt, upper trousers] for red and blue. */
const TEAM_SUIT = [
  [0x9a3030, 0x6f2424],
  [0x2f4f9a, 0x243a72],
] as const;
const operatorTemplate = () => {
  if (template) return template;
  const parts = buildBody(SENTINEL);
  // All four weapons, each on its own bone (inactive ones are scaled to zero).
  const gj = JOINT.gun;
  for (const id of Object.keys(WEAPONS) as WeaponId[]) {
    const wg = weaponGeometry(id).clone();
    wg.translate(gj[0], gj[1], gj[2]);
    parts.set(`gun_${id}` as BoneName, wg);
  }
  const geo = skinnedGeometry(parts);
  const col = geo.getAttribute("color") as THREE.BufferAttribute;
  const em = geo.getAttribute("aEmissive") as THREE.BufferAttribute;
  const s = new THREE.Color(SENTINEL);
  const accent: number[] = [];
  const ir: number[] = [];
  for (let i = 0; i < col.count; i++) {
    if (Math.abs(col.getX(i) - s.r) + Math.abs(col.getY(i) - s.g) + Math.abs(col.getZ(i) - s.b) > 1e-4) continue;
    (em.getX(i) + em.getY(i) + em.getZ(i) > 0 ? ir : accent).push(i);
  }
  const match = (hex: number) => {
    const c = new THREE.Color(hex);
    const out: number[] = [];
    for (let i = 0; i < col.count; i++) if (Math.abs(col.getX(i) - c.r) + Math.abs(col.getY(i) - c.g) + Math.abs(col.getZ(i) - c.b) < 1e-4) out.push(i);
    return Uint32Array.from(out);
  };
  template = { geo, accent: Uint32Array.from(accent), ir: Uint32Array.from(ir), shirt: match(FABRIC.color), trousers: match(PANTS_UPPER.color) };
  return template;
};

const geometryCache = new Map<number, THREE.BufferGeometry>();
const operatorGeometry = (accentColor: number): THREE.BufferGeometry => {
  let g = geometryCache.get(accentColor);
  if (g) return g;
  const t = operatorTemplate();
  g = new THREE.BufferGeometry();
  g.setIndex(t.geo.index);
  for (const [name, attr] of Object.entries(t.geo.attributes)) g.setAttribute(name, attr);
  const c = new THREE.Color(accentColor);
  const e = c.clone().multiplyScalar(0.18); // matches the IR surface in buildBody
  const col = (t.geo.getAttribute("color") as THREE.BufferAttribute).clone();
  const em = (t.geo.getAttribute("aEmissive") as THREE.BufferAttribute).clone();
  for (const i of t.accent) col.setXYZ(i, c.r, c.g, c.b);
  for (const i of t.ir) {
    col.setXYZ(i, c.r, c.g, c.b);
    em.setXYZ(i, e.r, e.g, e.b);
  }
  const team = teamIndex(accentColor);
  if (team >= 0) {
    const shirt = new THREE.Color(TEAM_SUIT[team][0]);
    const trousers = new THREE.Color(TEAM_SUIT[team][1]);
    for (const i of t.shirt) col.setXYZ(i, shirt.r, shirt.g, shirt.b);
    for (const i of t.trousers) col.setXYZ(i, trousers.r, trousers.g, trousers.b);
  }
  g.setAttribute("color", col);
  g.setAttribute("aEmissive", em);
  g.boundingSphere = t.geo.boundingSphere!.clone();
  geometryCache.set(accentColor, g);
  return g;
};

// ── IK helpers ────────────────────────────────────────────────────────
const _s = new THREE.Vector3();
const _t = new THREE.Vector3();
const _e = new THREE.Vector3();
const _d = new THREE.Vector3();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _pq = new THREE.Quaternion();
const _aimFrom = new THREE.Vector3();
const _aimDir = new THREE.Vector3();
const _wrist = new THREE.Vector3();
const DOWN = new THREE.Vector3(0, -1, 0);

/** Rotate `bone` (pointing down -Y in bind pose) so it aims at `target` (world). */
const aimBone = (bone: THREE.Bone, target: THREE.Vector3) => {
  bone.getWorldPosition(_aimFrom);
  _aimDir.copy(target).sub(_aimFrom).normalize();
  _q.setFromUnitVectors(DOWN, _aimDir);
  bone.parent!.getWorldQuaternion(_pq);
  bone.quaternion.copy(_pq.invert().multiply(_q));
  bone.updateMatrixWorld(true);
};

/** Analytic two-bone IK: shoulder → elbow → wrist reaching `target`, elbow toward `pole`. */
const solveArm = (upper: THREE.Bone, fore: THREE.Bone, target: THREE.Vector3, pole: THREE.Vector3) => {
  upper.getWorldPosition(_s);
  _t.copy(target);
  _d.copy(_t).sub(_s);
  const dist = Math.min(_d.length(), (UPPER_ARM + FORE_ARM) * 0.999);
  _d.normalize();
  const cosA = (UPPER_ARM * UPPER_ARM + dist * dist - FORE_ARM * FORE_ARM) / (2 * UPPER_ARM * dist);
  const a = Math.acos(THREE.MathUtils.clamp(cosA, -1, 1));
  _p.copy(pole).addScaledVector(_d, -pole.dot(_d)).normalize();
  _e.copy(_s).addScaledVector(_d, Math.cos(a) * UPPER_ARM).addScaledVector(_p, Math.sin(a) * UPPER_ARM);
  _wrist.copy(_s).addScaledVector(_d, dist);
  aimBone(upper, _e);
  aimBone(fore, _wrist);
};

const damp = (a: number, b: number, r: number, dt: number) => a + (b - a) * (1 - Math.exp(-r * dt));

const _local = new THREE.Vector3();

/**
 * One networked/bot combatant. Procedural locomotion (walk/run/sprint,
 * strafe and backpedal leg swing, crouch, slide, airborne), aim pitch
 * spread through spine/neck/weapon, IK arms that follow recoil, sprint low-
 * ready and reload, and a crumple + dissolve death (no shader recompiles).
 */
export class AvatarView {
  readonly root = new THREE.Group();
  readonly mesh: THREE.SkinnedMesh;
  private readonly bones: Record<BoneName, THREE.Bone>;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly dissolve: { value: number };
  private currentWeapon: WeaponId | null = null;
  private phase = Math.random() * 10;
  private deathT = -1;
  private deathDir = 1;
  private crouch = 0;
  private lean = 0;
  private air = 0;
  private sprint = 0;
  private ads = 0;
  private recoil = 0;
  private reloadStart = -1;
  private time = Math.random() * 10;
  private readonly gripR = new THREE.Vector3();
  private readonly gripL = new THREE.Vector3();
  private readonly poleR = new THREE.Vector3();
  private readonly poleL = new THREE.Vector3();
  private readonly muzzleLocal = new THREE.Vector3();
  readonly muzzleWorld = new THREE.Vector3();
  /** Smoothed local velocity (forward, right): leg swing planes turn, never snap. */
  private velF = 0;
  private velR = 0;
  /** Hand targets in avatar space, eased so grip changes (swap, reload, ADS) don't pop. */
  private readonly handR = new THREE.Vector3();
  private readonly handL = new THREE.Vector3();
  private handsInit = false;
  private lower = 0;
  private hold = new THREE.Vector3(0.09, 0.05, -0.38);

  constructor(
    readonly id: string,
    color: number,
  ) {
    // Bones.
    const bones = {} as Record<BoneName, THREE.Bone>;
    for (const name of BONES) {
      const b = new THREE.Bone();
      b.name = name;
      bones[name] = b;
    }
    for (const name of BONES) {
      const parent = PARENT[name];
      const j = JOINT[name];
      if (parent) {
        const pj = JOINT[parent];
        bones[name].position.set(j[0] - pj[0], j[1] - pj[1], j[2] - pj[2]);
        bones[parent].add(bones[name]);
      }
    }
    this.bones = bones;
    // One material per avatar (own dissolve uniform), one shared compiled program.
    this.material = surfaceMaterial({ camo: camoTexture(), dissolve: true, ambient: true });
    this.dissolve = this.material.userData.dissolve;
    this.mesh = new THREE.SkinnedMesh(operatorGeometry(color), this.material);
    this.mesh.add(bones.root);
    // Bind pose must be evaluated before the skeleton computes its inverse bind matrices.
    this.mesh.updateMatrixWorld(true);
    this.mesh.bind(new THREE.Skeleton(BONES.map((b) => bones[b])));
    this.mesh.castShadow = true;
    // Receive too: an operator in a tunnel or behind cover must not stay sunlit.
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = true;
    this.root.add(this.mesh);
    this.root.traverse((o) => (o.userData.avatarId = id));
    this.setWeapon("vanta");
  }

  private setWeapon(id: WeaponId) {
    if (this.currentWeapon === id) return;
    for (const w of Object.keys(WEAPONS) as WeaponId[]) this.bones[`gun_${w}` as BoneName].scale.setScalar(w === id ? 1 : 0.0001);
    this.currentWeapon = id;
    const spec = weaponSpec(id, true);
    this.muzzleLocal.copy(spec.muzzle);
  }

  onShot() {
    this.recoil = 1;
  }

  /** Apply an interpolated snapshot. */
  update(p: PlayerSnapshot, pos: THREE.Vector3, yaw: number, pitch: number, dt: number) {
    this.time += dt;
    this.setWeapon(p.weapon);
    this.root.position.copy(pos);
    this.root.rotation.y = yaw;
    const B = this.bones;
    const w = WEAPONS[p.weapon];
    const isPistol = p.weapon === "sting";

    if (!p.alive) {
      this.dieUpdate(dt);
      return;
    }
    if (this.deathT >= 0) {
      this.deathT = -1;
      this.dissolve.value = 0;
      this.root.visible = true;
      this.handsInit = false;
    }

    // ── Locomotion state ──
    const vx = p.vel.x,
      vz = p.vel.z;
    const speed = Math.hypot(vx, vz);
    const sy = Math.sin(yaw),
      cy = Math.cos(yaw);
    this.velF = damp(this.velF, -(sy * vx + cy * vz), 12, dt);
    this.velR = damp(this.velR, cy * vx - sy * vz, 12, dt);
    const fwd = this.velF;
    const right = this.velR;
    // Stride from the smoothed velocity: when the direction reverses the legs pass through
    // neutral instead of flipping their swing plane mid-stride.
    const amp = Math.min(1.25, Math.hypot(fwd, right) / 6);
    this.crouch = damp(this.crouch, p.crouch, 14, dt);
    this.lean = damp(this.lean, p.sliding ? 1 : 0, 7, dt);
    this.air = damp(this.air, p.grounded ? 0 : 1, 8, dt);
    this.sprint = damp(this.sprint, p.sprinting ? 1 : 0, 8, dt);
    this.ads = damp(this.ads, p.ads > 0.5 ? 1 : 0, 12, dt);
    if (p.grounded && !p.sliding) this.phase += dt * speed * (p.sprinting ? 1.2 : 1.55) * (fwd < -0.4 ? -1 : 1);
    const c = this.crouch;
    const sm = Math.hypot(fwd, right);
    const dirF = sm > 0.1 ? fwd / sm : 1;
    const dirR = sm > 0.1 ? right / sm : 0;

    // Hips & legs.
    const bob = Math.abs(Math.sin(this.phase)) * 0.035 * amp * (1 - this.air);
    B.hips.position.y = 0.97 - c * 0.4 - this.lean * 0.42 - bob + this.air * 0.03;
    B.hips.rotation.set(-c * 0.12 + this.lean * 0.15, Math.sin(this.phase) * 0.12 * amp * (1 - c), 0);
    for (let i = 0; i < 2; i++) {
      const thigh = i === 0 ? B.thighL : B.thighR;
      const shin = i === 0 ? B.shinL : B.shinR;
      const foot = i === 0 ? B.footL : B.footR;
      const ph = this.phase + i * Math.PI;
      const swing = Math.sin(ph) * 0.62 * amp;
      let tx = swing * Math.abs(dirF) * Math.sign(dirF || 1) + c * 1.15;
      let tz = -swing * dirR * 0.45;
      let sx = -amp * (0.12 + 0.95 * Math.max(0, Math.sin(ph + 1.1))) - c * 2.0;
      if (this.air > 0.01) {
        tx = THREE.MathUtils.lerp(tx, i === 0 ? 0.75 : 0.25, this.air);
        sx = THREE.MathUtils.lerp(sx, i === 0 ? -1.15 : -0.55, this.air);
        tz *= 1 - this.air;
      }
      if (this.lean > 0.01) {
        tx = THREE.MathUtils.lerp(tx, i === 0 ? 1.45 : 0.55, this.lean);
        sx = THREE.MathUtils.lerp(sx, i === 0 ? -0.1 : -1.9, this.lean);
      }
      thigh.rotation.set(tx, 0, tz + (i === 0 ? -0.04 : 0.04));
      shin.rotation.set(sx, 0, 0);
      foot.rotation.set(-(tx + sx) * 0.75, 0, 0);
    }

    // Upper body: aim pitch spread over spine, chest, neck; breathing; sprint lean.
    const breathe = Math.sin(this.time * 1.6) * 0.012;
    const spineLean = c * 0.3 + this.sprint * 0.18 - this.lean * 0.55;
    // Bladed shooting stance: support shoulder rotated forward (relaxes when sprinting).
    const blade = (isPistol ? -0.12 : -0.34) * (1 - this.sprint * 0.7);
    B.spine.rotation.set(spineLean * 0.5 + pitch * 0.18, blade * 0.45 - Math.sin(this.phase) * 0.1 * amp * (1 - c), 0);
    B.chest.rotation.set(spineLean * 0.5 + pitch * 0.2 + breathe, blade * 0.55, 0);
    B.neck.rotation.set(pitch * 0.15 - spineLean * 0.4, 0, 0);
    B.head.rotation.set(pitch * 0.2 - spineLean * 0.3 + this.ads * 0.12, 0, this.ads * 0.12);

    // Weapon hold: ready / ADS (shouldered at the eye) / sprint low-ready / pistol extended.
    this.recoil = Math.max(0, this.recoil - dt * 9);
    const reloading = p.reload >= 0;
    if (reloading && this.reloadStart < 0) this.reloadStart = this.time;
    if (!reloading) this.reloadStart = -1;
    const rp = reloading ? Math.min(1, (this.time - this.reloadStart) / w.reloadTime) : 0;
    const rdip = reloading ? Math.sin(Math.PI * Math.min(1, rp * 1.1)) : 0;
    const g = B.gun;
    // Chest-local hold: rifles in the right shoulder pocket, pistol pushed out in a two-hand grip.
    // Eased, so a weapon swap carries the gun between the two holds.
    this.hold.x = damp(this.hold.x, isPistol ? 0.03 : 0.09, 10, dt);
    this.hold.y = damp(this.hold.y, isPistol ? 0.14 : 0.05, 10, dt);
    this.hold.z = damp(this.hold.z, isPistol ? -0.5 : -0.38, 10, dt);
    // Drawing a weapon: it comes up from low ready.
    this.lower = damp(this.lower, 1 - Math.min(1, Math.max(0, p.draw)), 16, dt);
    const lower = this.lower;
    g.position.set(
      this.hold.x - this.sprint * 0.08 - this.ads * 0.03,
      this.hold.y + this.ads * 0.13 - this.sprint * 0.14 - rdip * 0.06 - lower * 0.16,
      this.hold.z + this.recoil * 0.035 + this.sprint * 0.1 + this.ads * 0.04 + lower * 0.08,
    );
    // Counter-rotate the blade so the muzzle points where the operator looks.
    g.rotation.set(pitch * 0.6 - this.sprint * 0.75 + this.recoil * 0.06 - rdip * 0.25 - lower * 0.7, -blade + this.sprint * 0.55, this.sprint * 0.3 + rdip * 0.45);

    // Arms via IK onto the weapon's grips.
    this.root.updateMatrixWorld(true);
    const spec = weaponSpec(p.weapon, true);
    const gunBone = B[`gun_${p.weapon}` as BoneName];
    gunBone.localToWorld(this.gripR.copy(spec.gripRight));
    if (reloading && !isPistol) {
      // Support hand: handguard → magwell → chest pouch → back.
      const t = rp;
      const mag = _p.set(0, -0.05, -0.1);
      const pouch = _e.set(-0.06, -0.22, 0.12);
      const local = _local;
      if (t < 0.2) local.copy(spec.supportGrip).lerp(mag, t / 0.2);
      else if (t < 0.45) local.copy(mag).lerp(pouch, (t - 0.2) / 0.25);
      else if (t < 0.7) local.copy(pouch).lerp(mag, (t - 0.45) / 0.25);
      else local.copy(mag).lerp(spec.supportGrip, (t - 0.7) / 0.3);
      gunBone.localToWorld(this.gripL.copy(local));
    } else {
      // C-clamp a little behind the handguard tip (realistic reach).
      gunBone.localToWorld(this.gripL.copy(spec.supportGrip).setZ(isPistol ? spec.supportGrip.z : Math.max(spec.supportGrip.z + 0.1, -0.24)));
    }
    // Ease the hands toward their targets in avatar space (recoil still follows within a frame or two).
    this.root.worldToLocal(this.gripR);
    this.root.worldToLocal(this.gripL);
    if (!this.handsInit) {
      this.handR.copy(this.gripR);
      this.handL.copy(this.gripL);
      this.handsInit = true;
    }
    const kHand = 1 - Math.exp(-22 * dt);
    this.handR.lerp(this.gripR, kHand);
    this.handL.lerp(this.gripL, kHand);
    this.root.localToWorld(this.gripR.copy(this.handR));
    this.root.localToWorld(this.gripL.copy(this.handL));
    // Elbow poles in avatar space: down and outward.
    this.poleR.set(0.8, -0.6, 0.3).applyQuaternion(this.root.quaternion);
    this.poleL.set(-0.6, -0.8, 0.1).applyQuaternion(this.root.quaternion);
    solveArm(B.upperArmR, B.foreArmR, this.gripR, this.poleR);
    solveArm(B.upperArmL, B.foreArmL, this.gripL, this.poleL);
    B.handR.rotation.set(0, 0, 0);
    B.handL.rotation.set(0, 0, 0);

    gunBone.localToWorld(this.muzzleWorld.copy(this.muzzleLocal));
  }

  private dieUpdate(dt: number) {
    const B = this.bones;
    if (this.deathT < 0) {
      this.deathT = 0;
      this.deathDir = Math.random() < 0.5 ? 1 : -1;
    }
    this.deathT += dt;
    const t = Math.min(1, this.deathT / 0.55);
    const e = t * t * (3 - 2 * t);
    // Knees buckle, hips drop, torso folds; falls forward or backward.
    B.hips.position.y = THREE.MathUtils.lerp(B.hips.position.y, 0.2, e * 0.25 + 0.05);
    B.hips.rotation.x = THREE.MathUtils.lerp(B.hips.rotation.x, this.deathDir * 1.35, e * 0.2);
    for (const [thigh, shin] of [
      [B.thighL, B.shinL],
      [B.thighR, B.shinR],
    ]) {
      thigh.rotation.x = THREE.MathUtils.lerp(thigh.rotation.x, 0.9, e * 0.2);
      shin.rotation.x = THREE.MathUtils.lerp(shin.rotation.x, -1.5, e * 0.2);
    }
    B.spine.rotation.x = THREE.MathUtils.lerp(B.spine.rotation.x, this.deathDir * 0.35, e * 0.2);
    B.head.rotation.x = THREE.MathUtils.lerp(B.head.rotation.x, this.deathDir * 0.4, e * 0.2);
    for (const arm of [B.upperArmL, B.upperArmR]) arm.quaternion.slerp(_q.identity(), e * 0.15);
    for (const arm of [B.foreArmL, B.foreArmR]) arm.quaternion.slerp(_q.identity(), e * 0.15);
    B.gun.position.y = THREE.MathUtils.lerp(B.gun.position.y, -0.4, e * 0.15);
    // Dissolve away (uniform only — no material/program change, no hitch).
    this.dissolve.value = this.deathT > 1.7 ? Math.min(1, (this.deathT - 1.7) / 0.8) : 0;
    this.root.visible = this.dissolve.value < 1;
  }

  dispose() {
    this.root.removeFromParent();
    this.material.dispose();
  }
}
