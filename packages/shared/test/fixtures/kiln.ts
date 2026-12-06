import {
  block,
  box,
  cyl,
  cylMirrorX,
  cylRotate180,
  decal,
  decalMirrorX,
  decalRotate180,
  drum,
  drumLying,
  mirrorX,
  ramp,
  rotate180,
} from "../../src/maps/builders";
import type { BoxDef, CylinderDef, DecalDef, LampDef, MapDef, SpawnDef } from "../../src/maps/types";

/**
 * KILN — a decommissioned foundry yard. Point-symmetric layout:
 * central "Crucible" platform with a glowing core, bridges to two
 * hollow foundry halls (roof decks + ground tunnels), container yards
 * north and south, silos in the corners.
 */
const H = 40; // inner half-size of the arena
const WALL_H = 9;

const boxes: BoxDef[] = [];
const add = (...b: BoxDef[]) => boxes.push(...b);
const cylinders: CylinderDef[] = [];
const decals: DecalDef[] = [];
const YELLOW = 0xd8a428;

// ── Ground & perimeter ────────────────────────────────────────────────
add(box([0, -0.5, 0], [H * 2 + 4, 1, H * 2 + 4], "floor"));
add(box([0, WALL_H / 2, -H - 1], [H * 2 + 4, WALL_H, 2], "concreteDark"));
add(box([0, WALL_H / 2, H + 1], [H * 2 + 4, WALL_H, 2], "concreteDark"));
add(box([-H - 1, WALL_H / 2, 0], [2, WALL_H, H * 2], "concreteDark"));
add(box([H + 1, WALL_H / 2, 0], [2, WALL_H, H * 2], "concreteDark"));
// Wall buttresses + top trim (gives the perimeter rhythm and scale).
for (let i = -3; i <= 3; i++) {
  const t = i * 11;
  add(box([t, WALL_H / 2, -H + 0.35], [1.2, WALL_H, 0.7], "concrete"));
  add(box([t, WALL_H / 2, H - 0.35], [1.2, WALL_H, 0.7], "concrete"));
  if (Math.abs(t) < 14 || Math.abs(t) > 26) {
    add(box([-H + 0.35, WALL_H / 2, t], [0.7, WALL_H, 1.2], "concrete"));
    add(box([H - 0.35, WALL_H / 2, t], [0.7, WALL_H, 1.2], "concrete"));
  }
}
add(box([0, WALL_H + 0.15, -H + 0.2], [H * 2, 0.3, 0.8], "trim", { collide: false }));
add(box([0, WALL_H + 0.15, H - 0.2], [H * 2, 0.3, 0.8], "trim", { collide: false }));
add(box([-H + 0.2, WALL_H + 0.15, 0], [0.8, 0.3, H * 2], "trim", { collide: false }));
add(box([H - 0.2, WALL_H + 0.15, 0], [0.8, 0.3, H * 2], "trim", { collide: false }));
// Glow strips along the base of the perimeter.
add(box([0, 0.6, -H + 0.03], [H * 2 - 2, 0.12, 0.06], "glowTeal", { collide: false, shadow: false }));
add(box([0, 0.6, H - 0.03], [H * 2 - 2, 0.12, 0.06], "glowTeal", { collide: false, shadow: false }));

// ── Crucible (centre platform) ────────────────────────────────────────
add(block(0, 0, [12, 3, 12], "concrete"));
add(box([0, 3.02, 0], [11.6, 0.04, 11.6], "metalDark", { collide: false, shadow: false }));
// Hazard lips on the platform edges.
for (const s of [-1, 1]) {
  add(box([0, 2.85, s * 6.02], [12.04, 0.3, 0.05], "hazard", { collide: false, shadow: false }));
  add(box([s * 6.02, 2.85, 0], [0.05, 0.3, 12.04], "hazard", { collide: false, shadow: false }));
}
// Furnace core: glowing pillar inside a metal cage.
add(block(0, 0, [1.6, 3.2, 1.6], "glowOrange", 3));
add(block(0, 0, [2.6, 0.5, 2.6], "metalDark", 3));
add(block(0, 0, [2.6, 0.4, 2.6], "metalDark", 6.2));
for (const [x, z] of [[-1.2, -1.2], [1.2, -1.2], [-1.2, 1.2], [1.2, 1.2]] as const) {
  add(block(x, z, [0.25, 3.7, 0.25], "metal", 3));
}
// Cover blocks on the platform.
for (const [x, z] of [[-3.6, -4.2], [3.6, -4.2], [-3.6, 4.2], [3.6, 4.2]] as const) {
  add(block(x, z, [2.2, 1.1, 0.7], "concreteDark", 3));
}
// Ramps north/south onto the Crucible.
add(ramp([0, 0, -16], [0, 3, -6], 4, "metal"));
add(ramp([0, 0, 16], [0, 3, 6], 4, "metal"));
for (const s of [-1, 1]) {
  for (const x of [-2.05, 2.05]) {
    add(ramp([x, 0.9, s * 16], [x, 3.9, s * 6], 0.1, "trim", 0.1)); // handrails
    // Mid-rail and posts bolted to the slab side (the rails used to float).
    add({ ...ramp([x, 0.45, s * 16], [x, 3.45, s * 6], 0.05, "trim", 0.05), collide: false, shadow: false });
    for (let k = 0; k <= 6; k++) {
      const t = 0.04 + (k / 6) * 0.92;
      add(box([x, 3 * t + 0.12, s * (16 - 10 * t)], [0.06, 1.44, 0.06], "trim", { collide: false }));
    }
  }
  // Steel trestles under the ramp instead of an open void.
  for (const t of [0.42, 0.72]) {
    const z = s * (16 - 10 * t);
    const top = 3 * t - 0.63;
    for (const x of [-1.6, 1.6]) add(block(x, z, [0.28, top, 0.28], "metalDark"));
    add(box([0, top - 0.1, z], [3.5, 0.2, 0.24], "metalDark", { collide: false }));
  }
}

// ── East foundry hall (mirrored to west) ──────────────────────────────
const hall: BoxDef[] = [];
// Outer block against the wall, roof slab over the tunnel, inner wall with doorways.
hall.push(block(38, 0, [4, 3, 24], "concreteDark"));
hall.push(box([32, 2.75, 0], [8, 0.5, 24], "concrete"));
hall.push(block(29, -9.5, [2, 2.5, 5], "brick"));
hall.push(block(29, 0, [2, 2.5, 8], "brick"));
hall.push(block(29, 9.5, [2, 2.5, 5], "brick"));
// Steel portal columns on the façade (flanking the doors and at the corners).
for (const z of [-11.9, -7.12, -3.88, 3.88, 7.12, 11.9]) hall.push(block(27.88, z, [0.22, 2.5, 0.22], "metalDark"));
// Roof-edge fascia.
hall.push(box([27.93, 2.75, 0], [0.14, 0.5, 24], "trim", { collide: false }));
// Doorway frames.
for (const z of [-5.5, 5.5]) {
  hall.push(box([28.1, 2.35, z], [0.25, 0.3, 3.2], "hazard", { collide: false }));
}
// Tunnel lights.
hall.push(box([33, 2.47, 0], [0.3, 0.06, 20], "glowTeal", { collide: false, shadow: false }));
// Roof parapets facing the Crucible (gap where the bridge lands).
hall.push(box([28.2, 3.45, -6.8], [0.4, 0.9, 10.4], "concrete"));
hall.push(box([28.2, 3.45, 6.8], [0.4, 0.9, 10.4], "concrete"));
// Roof cover.
hall.push(block(33, -8, [1.1, 1.1, 1.1], "crate", 3));
hall.push(block(31.5, 7.5, [1.1, 1.1, 1.1], "crate", 3));
hall.push(block(31.5, 8.7, [1.1, 1.1, 1.1], "crate", 3));
hall.push(block(36.5, 2, [2.4, 1.2, 1.2], "metalDark", 3));
// Access ramps at both ends (outside the tunnel mouth).
hall.push(ramp([38, 0, 23], [38, 3, 12], 3.6, "metal"));
hall.push(ramp([38, 0, -23], [38, 3, -12], 3.6, "metal"));
for (const s of [-1, 1]) {
  // Handrail on the open side, with posts, and trestles under the slab.
  hall.push(ramp([36.15, 0.9, s * 23], [36.15, 3.9, s * 12], 0.08, "trim", 0.08));
  for (let k = 0; k <= 6; k++) {
    const t = 0.04 + (k / 6) * 0.92;
    hall.push(box([36.15, 3 * t + 0.12, s * (23 - 11 * t)], [0.06, 1.44, 0.06], "trim", { collide: false }));
  }
  for (const t of [0.45, 0.75]) {
    const z = s * (23 - 11 * t);
    const top = 3 * t - 0.63;
    for (const x of [36.6, 39.4]) hall.push(block(x, z, [0.28, top, 0.28], "metalDark"));
    hall.push(box([38, top - 0.1, z], [3.1, 0.2, 0.24], "metalDark", { collide: false }));
  }
}
// Bridge to the Crucible + railings.
hall.push(box([17, 2.8, 0], [22, 0.4, 3.2], "metal"));
hall.push(box([17, 3.45, -1.55], [22, 0.9, 0.1], "trim"));
hall.push(box([17, 3.45, 1.55], [22, 0.9, 0.1], "trim"));
hall.push(box([17, 2.62, 0], [21.6, 0.04, 0.3], "glowOrange", { collide: false, shadow: false }));
// Bridge supports.
for (const x of [12, 22]) {
  hall.push(block(x, 0, [0.6, 2.6, 0.6], "metalDark"));
}
// Ground cover near the hall.
hall.push(block(22, -7, [3, 1, 0.6], "concrete", 0, { yaw: 0.35 }));
hall.push(block(22, 7, [3, 1, 0.6], "concrete", 0, { yaw: -0.35 }));
hall.push(block(25, -15.5, [1.1, 1.1, 1.1], "crate"));
hall.push(block(25.2, -14.3, [1.1, 1.1, 1.1], "crate", 0, { yaw: 0.2 }));
hall.push(block(25.1, -15.4, [1.1, 1.1, 1.1], "crate", 1.1, { yaw: -0.15 }));
// Roof vent unit + exhaust stack.
hall.push(block(37.6, -9.5, [1.5, 0.9, 1.3], "metalDark", 3));
// Pallet with drums on the ground near the hall crates.
hall.push(block(23, -17.2, [1.2, 0.29, 1.0], "pallet", 0, { yaw: 0.4 }));
// Perimeter wall above the hall: corrugated cladding over the concrete, clerestory windows.
const wallUpper = (along: "x" | "z", fixed: number, sign: number, segments: [number, number][]) => {
  const out: BoxDef[] = [];
  const at = (u: number, y: number, depth: number): [number, number, number] =>
    along === "x" ? [u, y, fixed + sign * depth] : [fixed + sign * depth, y, u];
  const size = (len: number, h: number, t: number): [number, number, number] => (along === "x" ? [len, h, t] : [t, h, len]);
  out.push(box(at(0, 6.8, 0.06), size(H * 2, 4.4, 0.1), "cladding", { collide: false, shadow: false }));
  out.push(box(at(0, 4.6, 0.16), size(H * 2, 0.12, 0.3), "trim", { collide: false, shadow: false }));
  for (const [c, w] of segments) {
    out.push(box(at(c, 7.6, 0.14), size(w, 1.2, 0.04), "glass", { collide: false, shadow: false }));
    out.push(box(at(c, 6.97, 0.18), size(w + 0.1, 0.06, 0.12), "trim", { collide: false, shadow: false }));
    out.push(box(at(c, 8.23, 0.18), size(w + 0.1, 0.06, 0.12), "trim", { collide: false, shadow: false }));
  }
  return out;
};
hall.push(
  ...wallUpper("z", H, -1, [
    [-36.8, 5],
    [-27.3, 8.6],
    [-16.7, 8.6],
    [-5.5, 8.6],
    [5.5, 8.6],
    [16.7, 8.6],
    [27.3, 8.6],
    [36.8, 5],
  ]),
);
const hallCyl: CylinderDef[] = [
  cyl([38.9, 3, -7.6], [38.9, 5.8, -7.6], 0.24, "pipe"),
  // Façade gutter (split where the bridge lands) and corner downpipes.
  cyl([27.84, 3.02, -12], [27.84, 3.02, -1.7], 0.07, "pipe", { collide: false }),
  cyl([27.84, 3.02, 1.7], [27.84, 3.02, 12], 0.07, "pipe", { collide: false }),
  cyl([27.84, 3.0, -11.75], [27.84, 0.1, -11.75], 0.05, "pipe", { collide: false }),
  cyl([27.84, 3.0, 11.75], [27.84, 0.1, 11.75], 0.05, "pipe", { collide: false }),
  drum(22.8, -17.0, "drumRust", 0.29),
  drum(23.35, -17.45, "drumBlue", 0.29),
  // Tunnel service pipes (overhead, decorative).
  cyl([35.45, 2.22, -11.9], [35.45, 2.22, 11.9], 0.1, "pipe", { collide: false }),
  cyl([35.75, 2.3, -11.9], [35.75, 2.3, 11.9], 0.065, "pipe", { collide: false }),
  // Perimeter wall pipe above the hall + downpipes in the yards.
  cyl([39.0, 6.8, -39.5], [39.0, 6.8, 39.5], 0.16, "pipe"),
  cyl([39.05, 6.8, -29.5], [39.05, 0.2, -29.5], 0.09, "pipe", { collide: false }),
  cyl([39.05, 6.8, 27.5], [39.05, 0.2, 27.5], 0.09, "pipe", { collide: false }),
];
for (let z = -36; z <= 36; z += 6) hallCyl.push(cyl([39.0, 6.8, z - 0.04], [39.0, 6.8, z + 0.04], 0.2, "pipe", { collide: false }));
const hallDecals: DecalDef[] = [
  decal(37.6, -9.5, [1.2, 1.0], "drain", 0, 3.9), // vent grate
  decal(33, -6.5, [2.2, 3.4], "puddle", 0.1),
  decal(32.2, 4.5, [1.5, 1.3], "oil", 0.7),
  decal(35.6, 0, [0.12, 23.6], "line", 0, 0, YELLOW),
  decal(30.4, 0, [0.12, 23.6], "line", 0, 0, YELLOW),
  decal(24.5, -10.5, [2.4, 2.0], "puddle", 0.6),
  decal(21.5, 3, [3.2, 3.2], "crack", 1.1),
  decal(38.55, -29.5, [0.6, 0.6], "drain", 0),
  decal(38.55, 27.5, [0.6, 0.6], "drain", 0),
  decal(23.6, -16.2, [1.6, 1.6], "oil", 2.1),
];
add(...hall, ...hall.map(mirrorX));
cylinders.push(...hallCyl, ...hallCyl.map(cylMirrorX));
decals.push(...hallDecals, ...hallDecals.map(decalMirrorX));

// ── North container yard (rotated 180° for the south yard) ───────────
const yard: BoxDef[] = [];
const container = (x: number, z: number, yaw: number, mat: BoxDef["mat"], baseY = 0) =>
  block(x, z, [6.1, 2.6, 2.5], mat, baseY, { yaw });
yard.push(container(-14, -26, 0, "containerRust"));
yard.push(container(-14, -26, 0.08, "containerTeal", 2.6));
yard.push(container(12, -30, Math.PI / 2, "containerSand"));
yard.push(container(6, -21.5, 0.18, "containerTeal"));
yard.push(container(-25, -34, 0, "containerSand"));
yard.push(container(-25, -31.4, 0, "containerRust"));
yard.push(container(22, -35, 0.05, "containerRust"));
// Crate stacks (climbable: 1.1 m steps).
for (const [x, z, y, yaw] of [
  [-6, -25, 0, 0],
  [-4.8, -25.2, 0, 0.3],
  [-5.4, -25.1, 1.1, 0.1],
  [16, -24, 0, 0.5],
  [17.2, -24.4, 0, 0],
  [-31, -22, 0, 0.2],
  [-32.1, -22.3, 0, 0],
  [-31.6, -22.1, 1.1, 0.7],
  [3, -35, 0, 0],
] as const) {
  yard.push(block(x, z, [1.1, 1.1, 1.1], "crate", y, { yaw }));
}
// Jersey barriers.
yard.push(block(0, -28, [3.2, 1, 0.6], "concrete"));
yard.push(block(20, -19.5, [3.2, 1, 0.6], "concrete", 0, { yaw: 0.6 }));
yard.push(block(-20, -17, [3.2, 1, 0.6], "concrete", 0, { yaw: -0.4 }));
yard.push(block(-9, -36, [3.2, 1, 0.6], "concrete", 0, { yaw: 0.1 }));
// Pillars framing the ramp approach.
yard.push(block(-10, -12, [1.4, 6, 1.4], "concrete"));
yard.push(block(10, -12, [1.4, 6, 1.4], "concrete"));
yard.push(box([0, 6.2, -12], [21.4, 0.6, 0.8], "metalDark"));
yard.push(box([0, 5.8, -11.58], [18, 0.1, 0.05], "glowOrange", { collide: false, shadow: false }));
// Corner silo ladder (starts out of reach, as real anti-climb ladders do).
{
  const [cx, cz] = [-33, -34];
  const len = Math.hypot(cx, cz);
  const dx = -cx / len,
    dz = -cz / len; // towards the arena centre
  const px = -dz,
    pz = dx;
  const bx = cx + dx * 2.82,
    bz = cz + dz * 2.82;
  const yaw = Math.atan2(-pz, px);
  for (const side of [-1, 1]) yard.push(box([bx + px * 0.22 * side, 6.35, bz + pz * 0.22 * side], [0.05, 7.9, 0.05], "trim", { collide: false, yaw }));
  for (let y = 2.6; y <= 10.1; y += 0.3) yard.push(box([bx, y, bz], [0.46, 0.035, 0.035], "trim", { collide: false, shadow: false, yaw }));
}
yard.push(...wallUpper("x", -H, 1, [
  [-36.8, 5],
  [-27.5, 8.6],
  [-16.5, 8.6],
  [-5.5, 8.6],
  [5.5, 8.6],
  [16.5, 8.6],
  [27.5, 8.6],
  [36.8, 5],
]));
// Pallets.
yard.push(block(6.5, -31.2, [1.2, 0.43, 1.0], "pallet", 0, { yaw: 0.12 }));
yard.push(block(8.0, -31.7, [1.2, 0.144, 1.0], "pallet", 0, { yaw: -0.3 }));
// Pipe brackets on the perimeter buttresses.
for (let i = -3; i <= 3; i++) yard.push(box([i * 11, 6.45, -39.15], [0.14, 0.9, 0.36], "trim", { collide: false }));
const yardCyl: CylinderDef[] = [
  // Round concrete silo: plinth, body, steel roof, vent, hoops, beacon band.
  cyl([-33, 0, -34], [-33, 0.5, -34], 2.95, "concreteDark"),
  cyl([-33, 0.5, -34], [-33, 10, -34], 2.7, "concrete"),
  cyl([-33, 10, -34], [-33, 10.35, -34], 2.85, "metalDark"),
  cyl([-33, 10.35, -34], [-33, 11.1, -34], 0.45, "metalDark", { collide: false }),
  cyl([-33, 4, -34], [-33, 4.2, -34], 2.72, "glowTeal", { collide: false, shadow: false }),
  cyl([-33, 2.2, -34], [-33, 2.32, -34], 2.75, "trim", { collide: false }),
  cyl([-33, 6.6, -34], [-33, 6.72, -34], 2.75, "trim", { collide: false }),
  cyl([-33, 8.7, -34], [-33, 8.82, -34], 2.75, "trim", { collide: false }),
  // Drum clusters.
  drum(-9.7, -28.5, "drumBlue"),
  drum(-9.05, -28.95, "drumBlue"),
  drum(-9.35, -27.85, "drumRust"),
  drumLying(-8.3, -27.4, 1.2, "drumOlive"),
  drum(18.5, -32.0, "drumOlive"),
  drum(17.9, -32.45, "drumRust"),
  drum(18.7, -31.35, "drumOlive"),
  drum(6.3, -31.1, "drumBlue", 0.43),
  // Bollards at the ramp foot.
  cyl([-3.4, 0, -16.7], [-3.4, 1.0, -16.7], 0.11, "paintYellow"),
  cyl([3.4, 0, -16.7], [3.4, 1.0, -16.7], 0.11, "paintYellow"),
  // Perimeter wall pipes + downpipes.
  cyl([-39.5, 6.2, -39.0], [39.5, 6.2, -39.0], 0.16, "pipe"),
  cyl([-39.5, 6.75, -39.05], [39.5, 6.75, -39.05], 0.09, "pipe"),
  cyl([-27.5, 6.2, -38.95], [-27.5, 0.2, -38.95], 0.09, "pipe", { collide: false }),
  cyl([5.5, 6.2, -38.95], [5.5, 0.2, -38.95], 0.09, "pipe", { collide: false }),
];
for (let x = -36; x <= 36; x += 6) yardCyl.push(cyl([x - 0.04, 6.2, -39.0], [x + 0.04, 6.2, -39.0], 0.2, "pipe", { collide: false }));
const yardDecals: DecalDef[] = [
  decal(-8.2, -30.4, [3.0, 2.2], "puddle", 0.3),
  decal(-9.2, -29.3, [1.7, 1.6], "oil", 0.4),
  decal(14.6, -25.8, [2.6, 1.7], "puddle", -0.2),
  decal(-21, -27.5, [2.2, 3.2], "puddle", 0.9),
  decal(4.2, -14.2, [2.8, 1.9], "puddle", 1.4),
  decal(-28, -13.5, [2.4, 2.0], "puddle", 0.2),
  decal(11.2, -23.6, [1.3, 1.2], "oil", 1.9),
  decal(-18.2, -22, [2.1, 1.5], "oil", 0.3),
  decal(17.5, -31, [1.4, 1.4], "oil", 2.6),
  decal(-3, -31, [0.7, 0.7], "drain", 0),
  decal(24, -28, [0.7, 0.7], "drain", 0.2),
  decal(-27.5, -38.6, [0.6, 0.6], "drain", 0),
  decal(5.5, -38.6, [0.6, 0.6], "drain", 0),
  decal(8, -37.8, [0.95, 0.95], "manhole", 0.3),
  decal(-26, -8.5, [0.95, 0.95], "manhole", 1.2),
  decal(-24, -19.3, [0.14, 24], "line", Math.PI / 2, 0, YELLOW),
  decal(-4.6, -22, [0.14, 10], "line", Math.PI / 2, 0, 0xd8d4c8),
  decal(-27.4, -26.6, [0.12, 8.6], "line", 0, 0, 0xd8d4c8),
  decal(-22.6, -26.6, [0.12, 8.6], "line", 0, 0, 0xd8d4c8),
  decal(2, -24, [0.7, 7.5], "tyre", 0.3),
  decal(-15.5, -33.5, [0.7, 6], "tyre", 1.35),
  decal(0, -18.8, [3.2, 3.2], "scorch", 0.4),
  decal(-12, -20, [3.2, 3.2], "crack", 0),
  decal(16, -14.5, [2.6, 2.6], "crack", 0.8),
  decal(-24.5, -30.5, [3, 3], "crack", 2.2),
  decal(30, -33, [3, 3], "crack", 0.5),
];
add(...yard, ...yard.map(rotate180));
cylinders.push(...yardCyl, ...yardCyl.map(cylRotate180));
decals.push(...yardDecals, ...yardDecals.map(decalRotate180));

// ── Spawns ────────────────────────────────────────────────────────────
const spawnPoints: [number, number, number][] = [
  [-30, 0, -28], [30, 0, -26], [-30, 0, 26], [30, 0, 28],
  [-2, 0, -37], [2, 0, 37],
  [-18, 0, -8], [18, 0, 8], [-18, 0, 9], [18, 0, -9],
  [33, 0, -2], [-33, 0, 2],
  [34, 3, -5], [-34, 3, 5],
  [-12, 0, -33], [12, 0, 33],
];
const spawns: SpawnDef[] = spawnPoints.map(([x, y, z]) => ({
  pos: { x, y, z },
  yaw: Math.atan2(x, z), // face the centre
}));

// ── Lighting fixtures ────────────────────────────────────────────────
const lamps: LampDef[] = [
  { pos: { x: 0, y: 5, z: 0 }, color: 0xff7a2e, intensity: 8, range: 9, kind: "core", light: true },
  { pos: { x: 33, y: 2.2, z: 0 }, color: 0x7fe8dc, intensity: 18, range: 16, kind: "hanging", light: true },
  { pos: { x: -33, y: 2.2, z: 0 }, color: 0x7fe8dc, intensity: 18, range: 16, kind: "hanging", light: true },
  { pos: { x: -18, y: 7, z: -30 }, color: 0xffb45a, intensity: 26, range: 24, kind: "post" },
  { pos: { x: 18, y: 7, z: 30 }, color: 0xffb45a, intensity: 26, range: 24, kind: "post" },
  { pos: { x: 26, y: 7, z: -24 }, color: 0xffb45a, intensity: 22, range: 22, kind: "post" },
  { pos: { x: -26, y: 7, z: 24 }, color: 0xffb45a, intensity: 22, range: 22, kind: "post" },
];
for (const l of lamps) {
  if (l.kind === "post") add(block(l.pos.x, l.pos.z, [0.35, l.pos.y, 0.35], "metalDark"));
}

export const KILN: MapDef = {
  id: "kiln",
  name: "KILN",
  tagline: "Decommissioned foundry yard · Late afternoon",
  halfSize: H,
  boxes,
  cylinders,
  decals,
  spawns,
  lamps,
  sunDir: { x: -0.5, y: 0.62, z: -0.6 },
  showcase: [
    { pos: { x: -30, y: 14, z: 30 }, look: { x: 0, y: 3, z: 0 } },
    { pos: { x: 30, y: 10, z: 22 }, look: { x: 0, y: 3, z: -4 } },
    { pos: { x: 24, y: 9, z: -30 }, look: { x: -4, y: 3, z: 0 } },
    { pos: { x: -28, y: 11, z: -20 }, look: { x: 4, y: 3, z: 4 } },
  ],
};
