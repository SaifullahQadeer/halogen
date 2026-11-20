import * as THREE from "three";
import type { WeaponId } from "@halogen/shared";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { Kit, SURF, surfaceMaterial } from "./Kit";
import { GUN_ASSETS, GunLibrary } from "./GunAssets";

/**
 * Realistic procedural firearms. Silhouettes come from extruded side
 * profiles (receivers, stocks, grips, magazines) with bevelled machined
 * parts, rails with cross-slots, optics and muzzle devices. Forward is -Z,
 * origin at the trigger. Static parts merge into one draw call; animated
 * sub-assemblies (mag, pump, bolt, slide) are separate meshes.
 */
export interface WeaponSpec {
  kit: Kit;
  muzzle: THREE.Vector3;
  /** Sight line height above origin (ADS alignment). */
  sightY: number;
  /** Weapon origin Z offset from the eye when aiming. */
  adsZ: number;
  /** Right hand grip (pistol grip) and support hand positions. */
  gripRight: THREE.Vector3;
  supportGrip: THREE.Vector3;
  /** Ejection port (shell casings spawn here, local space). */
  ejectPort: THREE.Vector3;
  /** Grip angle (radians, rotation about X) for hand posing. */
  gripAngle: number;
  /** Front of the trigger (index finger target); default: derived from the grip. */
  trigger?: THREE.Vector3;
}

export interface WeaponModel extends Omit<WeaponSpec, "kit"> {
  root: THREE.Group;
  muzzleNode: THREE.Object3D;
  mag?: THREE.Object3D;
  pump?: THREE.Object3D;
  slide?: THREE.Object3D;
  bolt?: THREE.Object3D;
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

const rifle = (low = false): WeaponSpec => {
  const k = new Kit(low);
  const A = SURF.anodized,
    P = SURF.polymer,
    S = SURF.steel,
    D = SURF.darkSteel;
  // Upper & lower receivers.
  k.profile([[-0.105, 0.018], [0.17, 0.018], [0.17, 0.062], [0.155, 0.068], [-0.08, 0.068], [-0.105, 0.058]], 0.032, A);
  k.profile([[-0.1, 0.018], [0.15, 0.018], [0.15, 0.0], [0.122, -0.006], [0.118, -0.046], [0.052, -0.046], [0.046, -0.006], [-0.06, -0.003], [-0.1, 0.0]], 0.03, A);
  // Trigger guard (with hole) + trigger.
  k.profile([[0.046, -0.006], [0.046, -0.044], [0.0, -0.05], [-0.028, -0.042], [-0.03, -0.006]], 0.012, A, [0, 0, 0], "static", [[[0.039, -0.012], [0.039, -0.038], [0.0, -0.043], [-0.022, -0.037], [-0.023, -0.012]]], 0.001);
  k.box(0.005, 0.022, 0.006, D, [0, -0.022, -0.012], [0.35, 0, 0], "static", 0.001);
  // Pistol grip.
  k.profile([[-0.004, -0.002], [-0.036, -0.002], [-0.078, -0.106], [-0.07, -0.12], [-0.036, -0.12], [-0.012, -0.06]], 0.031, P);
  // Buffer tube + adjustable stock + butt pad.
  k.tube(0.0155, 0.17, A, [0, 0.045, 0.185]);
  k.profile([[-0.2, 0.066], [-0.355, 0.07], [-0.368, 0.06], [-0.368, -0.04], [-0.352, -0.052], [-0.3, -0.045], [-0.25, 0.008], [-0.2, 0.024]], 0.044, P);
  k.box(0.046, 0.115, 0.012, SURF.rubber, [0, 0.012, 0.372], [0, 0, 0], "static", 0.004);
  // Free-float handguard with M-LOK slots, top rail with cross slots.
  const hg = new THREE.CylinderGeometry(0.025, 0.025, 0.33, 8);
  hg.rotateX(Math.PI / 2);
  hg.rotateZ(Math.PI / 8);
  k.add(hg, A, [0, 0.045, -0.335]);
  for (let i = 0; i < 4; i++) {
    for (const sx of [-1, 1]) k.box(0.004, 0.009, 0.03, D, [sx * 0.0235, 0.045, -0.22 - i * 0.07], [0, 0, 0], "static", 0.001);
    k.box(0.009, 0.004, 0.03, D, [0, 0.0215, -0.22 - i * 0.07], [0, 0, 0], "static", 0.001);
  }
  k.box(0.022, 0.008, 0.6, A, [0, 0.072, -0.2], [0, 0, 0], "static", 0.001);
  k.slots(38, 0.08, 0.0155, 0.024, 0.004, 0.005, D, 0, 0.075);
  // Barrel, muzzle brake.
  k.tube(0.0085, 0.16, S, [0, 0.045, -0.575]);
  k.tube(0.0118, 0.058, D, [0, 0.045, -0.682]);
  for (let i = 0; i < 3; i++) k.box(0.025, 0.004, 0.006, SURF.rubber, [0, 0.055, -0.665 - i * 0.015], [0, 0, 0], "static", 0);
  // Charging handle, forward assist, ejection port cover, folded BUIS.
  k.box(0.034, 0.008, 0.026, A, [0, 0.064, 0.105], [0, 0, 0], "static", 0.002);
  k.tube(0.0065, 0.026, A, [0.019, 0.054, 0.045]);
  k.box(0.002, 0.016, 0.052, D, [0.0165, 0.045, -0.012], [0, 0, 0], "static", 0);
  k.box(0.02, 0.012, 0.03, A, [0, 0.082, -0.47], [0, 0, 0], "static", 0.002);
  // Holographic sight (open window, emissive reticle).
  k.box(0.03, 0.01, 0.07, A, [0, 0.081, -0.05], [0, 0, 0], "static", 0.002);
  k.box(0.046, 0.022, 0.09, SURF.polymer, [0, 0.097, -0.048], [0, 0, 0], "static", 0.004);
  for (const sx of [-1, 1]) k.box(0.005, 0.038, 0.05, P, [sx * 0.0205, 0.126, -0.07], [0, 0, 0], "static", 0.0015);
  k.box(0.046, 0.006, 0.05, P, [0, 0.146, -0.07], [0, 0, 0], "static", 0.002);
  k.box(0.0028, 0.0028, 0.001, SURF.reticle, [0, 0.123, -0.06], [0, 0, 0], "static", 0);
  // Curved polymer magazine (animated).
  k.profile([[0.118, -0.002], [0.121, -0.06], [0.136, -0.122], [0.162, -0.186], [0.107, -0.2], [0.084, -0.13], [0.071, -0.07], [0.069, -0.002]], 0.024, P, [0, 0, 0], "mag");
  k.box(0.028, 0.012, 0.062, P, [0, -0.197, -0.136], [0.36, 0, 0], "mag", 0.003);
  return { kit: k, muzzle: V(0, 0.045, -0.715), sightY: 0.123, adsZ: -0.17, gripRight: V(0, -0.06, 0.04), supportGrip: V(0, 0.02, -0.33), ejectPort: V(0.022, 0.048, -0.012), gripAngle: 0.38 };
};

const shotgun = (low = false): WeaponSpec => {
  const k = new Kit(low);
  const A = SURF.anodized,
    P = SURF.polymer,
    D = SURF.darkSteel;
  k.profile([[-0.1, 0.0], [0.17, 0.0], [0.17, 0.07], [0.12, 0.079], [-0.06, 0.079], [-0.1, 0.066]], 0.037, A);
  k.profile([[0.05, 0.002], [0.05, -0.01], [0.03, -0.046], [-0.03, -0.046], [-0.036, -0.01], [-0.036, 0.002]], 0.016, P, [0, 0, 0], "static", [[[0.04, -0.008], [0.025, -0.038], [-0.022, -0.038], [-0.026, -0.008]]], 0.001);
  k.box(0.005, 0.022, 0.006, D, [0, -0.022, -0.005], [0.35, 0, 0], "static", 0.001);
  // One-piece synthetic stock with pistol grip.
  k.profile([[-0.1, 0.066], [-0.135, 0.06], [-0.38, 0.072], [-0.398, 0.062], [-0.398, -0.08], [-0.38, -0.09], [-0.2, -0.04], [-0.122, -0.105], [-0.082, -0.105], [-0.058, -0.004], [-0.1, 0.0]], 0.042, P);
  k.box(0.044, 0.15, 0.014, SURF.rubber, [0, -0.006, 0.404], [0, 0, 0], "static", 0.005);
  k.tube(0.0118, 0.53, D, [0, 0.056, -0.43]);
  k.tube(0.0112, 0.45, A, [0, 0.022, -0.39]);
  k.box(0.03, 0.055, 0.016, A, [0, 0.04, -0.62], [0, 0, 0], "static", 0.004);
  k.add(new THREE.SphereGeometry(0.0032, 8, 6), SURF.brass, [0, 0.071, -0.69]);
  k.box(0.03, 0.016, 0.02, A, [0, 0.088, 0.04], [0, 0, 0], "static", 0.003);
  k.box(0.002, 0.026, 0.06, D, [0.019, 0.045, -0.01], [0, 0, 0], "static", 0);
  if (!low) {
    // First-person detail: saddle rail, cross pins, cross-bolt safety, vent rib, machined panel lines.
    const S = SURF.steel;
    k.box(0.024, 0.004, 0.19, A, [0, 0.081, -0.035], [0, 0, 0], "static", 0.0008);
    k.slots(9, 0.05, 0.02, 0.0245, 0.0022, 0.007, D, 0, 0.0826);
    for (const z of [0.03, 0.078]) {
      const pin = new THREE.CylinderGeometry(0.0028, 0.0028, 0.0386, 10);
      pin.rotateZ(Math.PI / 2);
      k.add(pin, S, [0, 0.016, z]);
    }
    const safety = new THREE.CylinderGeometry(0.0038, 0.0038, 0.044, 12);
    safety.rotateZ(Math.PI / 2);
    k.add(safety, D, [0, -0.006, 0.03]);
    k.box(0.0062, 0.0036, 0.5, D, [0, 0.0696, -0.44], [0, 0, 0], "static", 0.0006);
    for (const sx of [-1, 1]) {
      const x = sx * 0.0189;
      k.box(0.0009, 0.0016, 0.2, D, [x, 0.067, -0.035], [0, 0, 0], "static", 0);
      k.box(0.0009, 0.0016, 0.2, D, [x, 0.013, -0.035], [0, 0, 0], "static", 0);
      k.box(0.0009, 0.054, 0.0016, D, [x, 0.04, -0.135], [0, 0, 0], "static", 0);
    }
  }
  // Ribbed pump (animated).
  const pump = new THREE.CylinderGeometry(0.025, 0.025, 0.18, 14);
  pump.rotateX(Math.PI / 2);
  k.add(pump, P, [0, 0.026, -0.4], [0, 0, 0], "pump");
  for (let i = 0; i < 7; i++) {
    const ring = new THREE.CylinderGeometry(0.0258, 0.0258, 0.005, 14);
    ring.rotateX(Math.PI / 2);
    k.add(ring, SURF.rubber, [0, 0.026, -0.33 - i * 0.022], [0, 0, 0], "pump");
  }
  return { kit: k, muzzle: V(0, 0.056, -0.7), sightY: 0.086, adsZ: -0.25, gripRight: V(0, -0.07, 0.1), supportGrip: V(0, 0.0, -0.4), ejectPort: V(0.022, 0.045, -0.01), gripAngle: 0.55 };
};

const marksman = (low = false): WeaponSpec => {
  const k = new Kit(low);
  const T = SURF.polymerTan,
    D = SURF.darkSteel,
    A = SURF.anodized,
    P = SURF.polymer;
  // Chassis forend, grip, stock with cheek riser.
  k.profile([[0.4, 0.044], [0.4, 0.006], [0.372, -0.012], [-0.05, -0.012], [-0.05, 0.044]], 0.052, T);
  k.profile([[-0.004, -0.004], [-0.04, -0.004], [-0.082, -0.11], [-0.074, -0.124], [-0.04, -0.124], [-0.014, -0.062]], 0.032, P);
  k.profile([[-0.05, 0.05], [-0.43, 0.072], [-0.452, 0.06], [-0.452, -0.07], [-0.43, -0.085], [-0.3, -0.062], [-0.2, -0.024], [-0.12, -0.012], [-0.05, -0.012]], 0.046, T);
  k.box(0.04, 0.03, 0.15, T, [0, 0.085, 0.32], [0, 0, 0], "static", 0.008);
  k.box(0.048, 0.13, 0.012, SURF.rubber, [0, 0.0, 0.458], [0, 0, 0], "static", 0.004);
  k.profile([[0.046, -0.012], [0.046, -0.044], [0.0, -0.05], [-0.028, -0.042], [-0.03, -0.012]], 0.012, D, [0, 0, 0], "static", [[[0.039, -0.016], [0.039, -0.038], [0.0, -0.043], [-0.022, -0.037], [-0.023, -0.016]]], 0.001);
  k.box(0.005, 0.02, 0.006, D, [0, -0.026, -0.012], [0.35, 0, 0], "static", 0.001);
  // Receiver, heavy barrel, muzzle brake with ports.
  k.tube(0.019, 0.24, D, [0, 0.058, -0.02]);
  k.tube(0.013, 0.1, D, [0, 0.058, -0.19]);
  k.tube(0.011, 0.5, D, [0, 0.058, -0.49]);
  k.box(0.034, 0.03, 0.075, D, [0, 0.058, -0.775], [0, 0, 0], "static", 0.004);
  for (const sx of [-1, 1]) for (let i = 0; i < 3; i++) k.box(0.004, 0.018, 0.012, SURF.rubber, [sx * 0.0172, 0.058, -0.75 - i * 0.022], [0, 0, 0], "static", 0);
  // Scope: rings, tube, bells, turrets, lenses.
  for (const z of [-0.1, 0.05]) k.box(0.026, 0.034, 0.018, A, [0, 0.088, z], [0, 0, 0], "static", 0.003);
  k.tube(0.0158, 0.3, A, [0, 0.112, -0.02]);
  k.tube(0.0158, 0.07, A, [0, 0.112, -0.205], "static", 18, 0.025);
  k.tube(0.0195, 0.06, A, [0, 0.112, 0.155], "static", 18, 0.0158);
  const tur = new THREE.CylinderGeometry(0.011, 0.011, 0.024, 14);
  k.add(tur, A, [0, 0.136, -0.025]);
  const tur2 = new THREE.CylinderGeometry(0.011, 0.011, 0.024, 14);
  tur2.rotateZ(Math.PI / 2);
  k.add(tur2, A, [0.027, 0.112, -0.025]);
  const lens = new THREE.CylinderGeometry(0.022, 0.022, 0.002, 18);
  lens.rotateX(Math.PI / 2);
  k.add(lens, SURF.glass, [0, 0.112, -0.241]);
  // Folded bipod.
  for (const sx of [-1, 1]) k.tube(0.005, 0.18, D, [sx * 0.012, -0.022, -0.28]);
  // Bolt handle (animated) and detachable box magazine.
  const stem = new THREE.CylinderGeometry(0.0048, 0.0048, 0.05, 10);
  stem.rotateZ(Math.PI / 2 - 0.35);
  k.add(stem, D, [0.032, 0.05, 0.06], [0, 0, 0], "bolt");
  k.add(new THREE.SphereGeometry(0.009, 12, 8), D, [0.056, 0.04, 0.06], [0, 0, 0], "bolt");
  k.box(0.03, 0.075, 0.09, P, [0, -0.034, -0.02], [0, 0, 0], "mag", 0.004);
  return { kit: k, muzzle: V(0, 0.058, -0.82), sightY: 0.112, adsZ: -0.26, gripRight: V(0, -0.065, 0.045), supportGrip: V(0, -0.012, -0.3), ejectPort: V(0.025, 0.065, -0.02), gripAngle: 0.38 };
};

const pistol = (low = false): WeaponSpec => {
  const k = new Kit(low);
  const D = SURF.darkSteel,
    P = SURF.polymer;
  // Slide (animated) with serrations, port and sights.
  k.profile([[-0.035, 0.013], [0.14, 0.013], [0.15, 0.021], [0.15, 0.04], [0.132, 0.047], [-0.03, 0.047], [-0.035, 0.04]], 0.028, D, [0, 0, 0], "slide");
  for (const sx of [-1, 1]) k.slots(7, 0.03, 0.005, 0.002, 0.026, 0.0022, SURF.rubber, sx * 0.0142, 0.031, "slide");
  k.box(0.012, 0.004, 0.034, SURF.rubber, [0.005, 0.047, -0.03], [0, 0, 0], "slide", 0);
  k.box(0.004, 0.006, 0.006, D, [0, 0.05, -0.138], [0, 0, 0], "slide", 0.001);
  k.box(0.018, 0.007, 0.007, D, [0, 0.05, 0.026], [0, 0, 0], "slide", 0.001);
  const crown = new THREE.CylinderGeometry(0.0058, 0.0058, 0.006, 12);
  crown.rotateX(Math.PI / 2);
  k.add(crown, SURF.rubber, [0, 0.03, -0.152], [0, 0, 0], "slide");
  // Polymer frame with integral trigger guard and rail, angled grip, base plate.
  k.profile([[-0.025, 0.013], [0.14, 0.013], [0.14, -0.002], [0.066, -0.004], [0.06, -0.04], [0.045, -0.046], [0.0, -0.046], [-0.006, -0.01], [-0.025, -0.005]], 0.026, P, [0, 0, 0], "static", [[[0.05, -0.009], [0.05, -0.036], [0.009, -0.036], [0.004, -0.009]]], 0.0012);
  k.profile([[-0.004, -0.004], [-0.04, -0.004], [-0.076, -0.114], [-0.069, -0.126], [-0.03, -0.126], [-0.006, -0.06]], 0.03, P);
  k.box(0.032, 0.008, 0.044, P, [0, -0.128, 0.05], [0.33, 0, 0], "static", 0.002);
  k.box(0.004, 0.018, 0.005, D, [0, -0.02, -0.025], [0.3, 0, 0], "static", 0.001);
  return { kit: k, muzzle: V(0, 0.03, -0.158), sightY: 0.054, adsZ: -0.3, gripRight: V(0, -0.062, 0.036), supportGrip: V(-0.012, -0.07, 0.03), ejectPort: V(0.018, 0.045, -0.03), gripAngle: 0.33 };
};

/** Ravager A-8: box-fed semi-auto combat shotgun (AR-style controls, skeleton stock). */
const combatShotgun = (low = false): WeaponSpec => {
  const k = new Kit(low);
  const A = SURF.anodized,
    P = SURF.polymer,
    S = SURF.steel,
    D = SURF.darkSteel;
  // Tall receiver and lower.
  k.profile([[-0.11, 0.0], [0.16, 0.0], [0.16, 0.07], [0.14, 0.078], [-0.085, 0.078], [-0.11, 0.064]], 0.042, A);
  k.profile([[0.046, -0.006], [0.046, -0.044], [0.0, -0.05], [-0.028, -0.042], [-0.03, -0.006]], 0.012, A, [0, 0, 0], "static", [[[0.039, -0.012], [0.039, -0.038], [0.0, -0.043], [-0.022, -0.037], [-0.023, -0.012]]], 0.001);
  k.box(0.005, 0.022, 0.006, D, [0, -0.022, -0.012], [0.35, 0, 0], "static", 0.001);
  // Pistol grip.
  k.profile([[-0.004, -0.002], [-0.036, -0.002], [-0.078, -0.106], [-0.07, -0.12], [-0.036, -0.12], [-0.012, -0.06]], 0.032, P);
  // Skeleton folding stock: hinge, two struts, butt plate.
  k.box(0.03, 0.05, 0.03, A, [0, 0.036, 0.17], [0, 0, 0], "static", 0.004);
  k.tube(0.0065, 0.2, D, [0, 0.058, 0.27]);
  k.tube(0.0065, 0.2, D, [0, 0.012, 0.27]);
  k.box(0.044, 0.13, 0.016, SURF.rubber, [0, 0.03, 0.374], [0, 0, 0], "static", 0.004);
  // Vented polymer handguard over a heavy barrel; muzzle brake with ports.
  k.box(0.05, 0.05, 0.26, P, [0, 0.042, -0.27], [0, 0, 0], "static", 0.008);
  for (const sx of [-1, 1]) k.slots(5, -0.18, 0.04, 0.003, 0.016, 0.022, D, sx * 0.0252, 0.042);
  k.tube(0.0125, 0.2, S, [0, 0.05, -0.49]);
  k.tube(0.017, 0.07, D, [0, 0.05, -0.62]);
  for (let i = 0; i < 3; i++) for (const sx of [-1, 1]) k.box(0.002, 0.008, 0.012, SURF.rubber, [sx * 0.017, 0.05, -0.6 - i * 0.02], [0, 0, 0], "static", 0);
  // Full-length top rail with cross slots, front sight post.
  k.box(0.022, 0.008, 0.5, A, [0, 0.082, -0.14], [0, 0, 0], "static", 0.001);
  k.slots(30, 0.09, 0.016, 0.024, 0.004, 0.005, D, 0, 0.085);
  k.box(0.012, 0.022, 0.014, A, [0, 0.095, -0.36], [0, 0, 0], "static", 0.002);
  // Charging handle (right side), ejection port, bolt release.
  k.box(0.018, 0.012, 0.03, D, [0.026, 0.05, -0.04], [0, 0, 0], "static", 0.002);
  k.box(0.002, 0.024, 0.06, D, [0.0215, 0.048, -0.005], [0, 0, 0], "static", 0);
  k.box(0.004, 0.012, 0.018, D, [-0.0215, 0.026, 0.02], [0, 0, 0], "static", 0.001);
  // Holographic sight (same optic as the rifle).
  k.box(0.03, 0.01, 0.07, A, [0, 0.091, -0.05], [0, 0, 0], "static", 0.002);
  k.box(0.046, 0.022, 0.09, P, [0, 0.107, -0.048], [0, 0, 0], "static", 0.004);
  for (const sx of [-1, 1]) k.box(0.005, 0.038, 0.05, P, [sx * 0.0205, 0.136, -0.07], [0, 0, 0], "static", 0.0015);
  k.box(0.046, 0.006, 0.05, P, [0, 0.156, -0.07], [0, 0, 0], "static", 0.002);
  k.box(0.0028, 0.0028, 0.001, SURF.reticle, [0, 0.133, -0.06], [0, 0, 0], "static", 0);
  // Straight box magazine (animated) with base plate.
  k.profile([[0.12, -0.002], [0.124, -0.12], [0.128, -0.152], [0.058, -0.152], [0.054, -0.12], [0.052, -0.002]], 0.038, P, [0, 0, 0], "mag");
  k.box(0.042, 0.012, 0.076, P, [0, -0.156, -0.091], [0, 0, 0], "mag", 0.003);
  return { kit: k, muzzle: V(0, 0.05, -0.66), sightY: 0.133, adsZ: -0.18, gripRight: V(0, -0.06, 0.04), supportGrip: V(0, 0.018, -0.27), ejectPort: V(0.022, 0.05, -0.012), gripAngle: 0.38 };
};

// hornet: the rifle shape until its scanned SMG model is loaded (public/models/gun-hornet.glb).
const BUILDERS: Record<WeaponId, (low?: boolean) => WeaponSpec> = { vanta: rifle, breaker: shotgun, lance: marksman, sting: pistol, ravager: combatShotgun, hornet: rifle, mp40: rifle };

const specCache = new Map<string, WeaponSpec>();
export const weaponSpec = (id: WeaponId, low = false): WeaponSpec => {
  const key = `${id}|${low}|${GunLibrary.guns.has(id)}`;
  let s = specCache.get(key);
  if (!s) {
    s = BUILDERS[id](low);
    // Scanned model loaded: its measured hand, sight and muzzle points replace the procedural ones.
    const a = GUN_ASSETS[id];
    if (a && GunLibrary.guns.has(id)) {
      const p = a.spec;
      s = {
        ...s,
        muzzle: V(...p.muzzle),
        sightY: p.sightY,
        adsZ: p.adsZ,
        gripRight: V(...p.gripRight),
        supportGrip: V(...p.supportGrip),
        ejectPort: V(...p.ejectPort),
        gripAngle: p.gripAngle,
        trigger: V(...p.trigger),
      };
    }
    specCache.set(key, s);
  }
  return s;
};

let fpMaterial: THREE.MeshStandardMaterial | null = null;
export const weaponMaterial = () => (fpMaterial ??= surfaceMaterial({ detail: true }));

/** First-person model: static parts merged, animated parts as child meshes. */
export const buildWeapon = (id: WeaponId): WeaponModel => {
  const spec = weaponSpec(id);
  const root = new THREE.Group();
  root.name = `weapon:${id}`;
  const parts: Record<string, THREE.Object3D> = {};
  const scanned = GunLibrary.guns.get(id);
  if (scanned) {
    // Scanned model: part holders (static, mag, slide, bolt, pump) come named from the converter.
    for (const holder of scanned.fp.clone().children) {
      root.add(holder);
      parts[holder.name] = holder;
    }
  }
  for (const part of scanned ? [] : spec.kit.parts()) {
    const g = spec.kit.mergedPart(part);
    if (!g) continue;
    const mesh = new THREE.Mesh(g, weaponMaterial());
    const holder = new THREE.Group();
    holder.add(mesh);
    root.add(holder);
    parts[part] = holder;
  }
  const muzzleNode = new THREE.Object3D();
  muzzleNode.position.copy(spec.muzzle);
  root.add(muzzleNode);
  const { kit: _k, ...meta } = spec;
  void _k;
  return { ...meta, root, muzzleNode, mag: parts.mag, pump: parts.pump, slide: parts.slide, bolt: parts.bolt };
};

/** Third-person LOD: every part merged into one indexed geometry (skinned onto a gun bone). */
export const weaponGeometry = (id: WeaponId): THREE.BufferGeometry => {
  const spec = weaponSpec(id, true);
  const geos = spec.kit
    .parts()
    .map((p) => spec.kit.mergedPart(p))
    .filter((g): g is THREE.BufferGeometry => !!g);
  const out = mergeGeometries(geos, false)!;
  for (const g of geos) g.dispose();
  return out;
};
