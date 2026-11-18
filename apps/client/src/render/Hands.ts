import * as THREE from "three";
import type { WeaponId } from "@halogen/shared";
import { Kit, SURF, camoTexture, surfaceMaterial, type Surface } from "./Kit";
import { weaponSpec } from "./WeaponModels";

const GLOVE: Surface = { color: 0x191919, roughness: 0.82, metalness: 0 };
const GLOVE_PAD: Surface = { color: 0x1b1b1a, roughness: 0.9, metalness: 0 };
const KNUCKLE: Surface = { color: 0x3a3832, roughness: 0.6, metalness: 0.05 };
const SLEEVE: Surface = { color: 0x4d4f53, roughness: 0.95, metalness: 0, camo: 0.12 };
const CUFF: Surface = { color: 0x1a1b1d, roughness: 0.85, metalness: 0 };
const WATCH: Surface = { color: 0x141414, roughness: 0.4, metalness: 0.3 };

type V3 = [number, number, number];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** Rotate a grip-local offset by the grip angle (about X). */
const onGrip = (origin: THREE.Vector3, angle: number, x: number, y: number, z: number): V3 => {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return [origin.x + x, origin.y + y * c - z * s, origin.z + y * s + z * c];
};

/**
 * First-person gloved hands and camo sleeves, posed on a specific weapon's
 * grips (fingers wrapped round the pistol grip and handguard, index finger
 * on the trigger, thumb over the frame). One merged mesh per weapon.
 */
export const buildHands = (id: WeaponId): THREE.Mesh => {
  const spec = weaponSpec(id);
  const k = new Kit();
  const g = spec.gripRight;
  const ang = spec.gripAngle;

  // ── Right (firing) hand ──
  k.box(0.036, 0.09, 0.07, GLOVE, onGrip(g, ang, 0.014, -0.006, 0.02), [ang, 0, 0], "static", 0.014);
  k.box(0.012, 0.07, 0.05, KNUCKLE, onGrip(g, ang, 0.03, -0.006, 0.01), [ang, 0, 0], "static", 0.004);
  // Three fingers wrapped around the front of the grip.
  for (let i = 0; i < 3; i++) {
    const y = 0.012 - i * 0.026;
    k.capsule(onGrip(g, ang, 0.022, y, -0.004), onGrip(g, ang, 0.012, y, -0.03), 0.0095, GLOVE);
    k.capsule(onGrip(g, ang, 0.012, y, -0.03), onGrip(g, ang, -0.016, y, -0.03), 0.009, GLOVE);
    k.capsule(onGrip(g, ang, -0.016, y, -0.03), onGrip(g, ang, -0.022, y, -0.006), 0.0085, GLOVE_PAD);
  }
  // Index finger on the trigger, thumb wrapped over the left side.
  const trig: V3 = spec.trigger ? [spec.trigger.x, spec.trigger.y, spec.trigger.z] : [g.x, g.y + 0.04, g.z - 0.05];
  k.capsule(onGrip(g, ang, 0.022, 0.035, -0.004), add(trig, [0.012, 0.0, 0.005]), 0.009, GLOVE);
  k.capsule(add(trig, [0.012, 0.0, 0.005]), add(trig, [-0.002, -0.004, -0.004]), 0.0085, GLOVE_PAD);
  k.capsule(onGrip(g, ang, -0.012, 0.03, 0.03), onGrip(g, ang, -0.024, 0.045, -0.012), 0.0105, GLOVE);
  // Wrist, cuff, forearm sleeve towards the bottom-right of the screen.
  const wrist = onGrip(g, ang, 0.012, -0.03, 0.06);
  const elbow: V3 = [g.x + 0.17, g.y - 0.2, g.z + 0.46];
  k.limb(wrist, add(wrist, [0.02, -0.02, 0.05]), 0.03, 0.034, CUFF);
  k.limb(add(wrist, [0.015, -0.015, 0.04]), elbow, 0.037, 0.05, SLEEVE, "static", 14);

  // ── Support hand ──
  const s = spec.supportGrip;
  if (id === "sting") {
    // Two-handed pistol grip: support palm on the left side wrapping the firing hand.
    k.box(0.03, 0.085, 0.07, GLOVE, onGrip(g, ang, -0.03, -0.012, 0.012), [ang, 0, 0.12], "static", 0.013);
    for (let i = 0; i < 3; i++) {
      const y = -0.004 - i * 0.025;
      k.capsule(onGrip(g, ang, -0.03, y, -0.025), onGrip(g, ang, 0.02, y, -0.038), 0.0092, GLOVE);
    }
    k.capsule(onGrip(g, ang, -0.03, 0.02, -0.01), onGrip(g, ang, -0.02, 0.036, -0.06), 0.0105, GLOVE);
    const lw = onGrip(g, ang, -0.04, -0.04, 0.05);
    k.limb(lw, add(lw, [-0.02, -0.02, 0.05]), 0.03, 0.034, CUFF);
    k.limb(add(lw, [-0.015, -0.015, 0.04]), [g.x - 0.22, g.y - 0.2, g.z + 0.4], 0.037, 0.05, SLEEVE, "static", 14);
  } else {
    // C-grip under the handguard: palm below, fingers curled up the right side, thumb over the left.
    const below = id === "lance" ? -0.004 : 0;
    k.box(0.062, 0.028, 0.085, GLOVE, [s.x - 0.004, s.y - 0.024 + below, s.z + 0.005], [0, 0, 0.1], "static", 0.012);
    for (let i = 0; i < 4; i++) {
      const z = s.z - 0.03 + i * 0.021;
      k.capsule([s.x + 0.012, s.y - 0.026 + below, z], [s.x + 0.03, s.y - 0.006, z - 0.004], 0.0088, GLOVE);
      k.capsule([s.x + 0.03, s.y - 0.006, z - 0.004], [s.x + 0.026, s.y + 0.018, z - 0.008], 0.0082, GLOVE_PAD);
    }
    k.capsule([s.x - 0.026, s.y - 0.02, s.z + 0.03], [s.x - 0.028, s.y + 0.012, s.z - 0.02], 0.0105, GLOVE);
    const lw: V3 = [s.x - 0.012, s.y - 0.05, s.z + 0.05];
    k.limb(lw, add(lw, [-0.012, -0.02, 0.05]), 0.03, 0.034, CUFF);
    k.box(0.04, 0.012, 0.035, WATCH, add(lw, [-0.008, -0.008, 0.035]), [0.4, 0, 0], "static", 0.004);
    k.limb(add(lw, [-0.01, -0.016, 0.042]), [s.x - 0.16, s.y - 0.36, s.z + 0.3], 0.037, 0.05, SLEEVE, "static", 14);
  }

  const geo = k.mergedPart("static")!;
  k.dispose();
  return new THREE.Mesh(geo, armsMaterial());
};

let mat: THREE.MeshStandardMaterial | null = null;
export const armsMaterial = () => (mat ??= surfaceMaterial({ camo: camoTexture(), detail: true }));

export { SURF };
