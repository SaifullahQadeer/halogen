import { block, box, cyl, cylMirrorX, decal, decalMirrorX, drum, drumLying, mirrorX, wallDecal } from "../../src/maps/builders";
import type { BoxDef, CylinderDef, DecalDef, LampDef, MapDef, MaterialId, SpawnDef } from "../../src/maps/types";

/**
 * DEPOT — a logistics depot fought between two loading yards.
 *
 *   Team A yard (west) ── north lane (silo, two overpasses) ── Team B yard (east)
 *            └─ mid lane under the middle overpasses ─ centre crate court ─┘
 *            └──────── south side route around the brick shed ────────────┘
 *
 * Warehouse blocks separate the lanes and have walk-through passages.
 * Mirror-symmetric across X = 0 (A ↔ B); the B side swaps props/colours.
 */
const W = 52; // inner half-length (X)
const D = 34; // inner half-depth (Z)
const WALL_H = 12;
const YELLOW = 0xd8a428;
const WHITE = 0xd8d4c8;

const boxes: BoxDef[] = [];
const cylinders: CylinderDef[] = [];
const decals: DecalDef[] = [];
const add = (...b: BoxDef[]) => boxes.push(...b);

/** Non-colliding, non-shadowing dressing box. */
const dress = (pos: [number, number, number], size: [number, number, number], mat: MaterialId, shadow = false, yaw = 0): BoxDef => box(pos, size, mat, { collide: false, shadow, yaw });

/**
 * Roll-up door on a wall face: shutter curtain (lowered to `open` of its
 * height), steel guide rails, roll housing above, bottom bar. `n` is the
 * outward normal ("+z" | "-z" | "+x" | "-x"); (cx, cz) is the door centre on
 * the wall face. `collide` gives the curtain a collider (doors in openings).
 */
const rollerDoor = (out: BoxDef[], cx: number, cz: number, n: "+z" | "-z" | "+x" | "-x", w = 3.2, h = 3.4, open = 0, collide = false) => {
  const sign = n[0] === "+" ? 1 : -1;
  const alongX = n[1] === "z";
  const at = (u: number, y: number, depth: number): [number, number, number] => (alongX ? [cx + u, y, cz + sign * depth] : [cx + sign * depth, y, cz + u]);
  const size = (l: number, hh: number, t: number): [number, number, number] => (alongX ? [l, hh, t] : [t, hh, l]);
  const bottom = h * open;
  if (h - bottom > 0.05) {
    const curtain = size(w, h - bottom, 0.08);
    out.push(box(at(0, (bottom + h) / 2, 0.04), curtain, "shutter", { collide, shadow: collide }));
    out.push(dress(at(0, bottom + 0.05, 0.1), size(w, 0.1, 0.08), "trim"));
  }
  for (const side of [-1, 1]) out.push(dress(at(side * (w / 2 + 0.07), h / 2, 0.08), size(0.14, h, 0.16), "metalDark", true));
  out.push(dress(at(0, h + 0.28, 0.24), size(w + 0.4, 0.56, 0.48), "metalDark", true));
};

// ── Ground & perimeter ────────────────────────────────────────────────
add(box([0, -0.5, 0], [W * 2 + 4, 1, D * 2 + 4], "floor"));
add(box([0, WALL_H / 2, -D - 1], [W * 2 + 4, WALL_H, 2], "concreteDark"));
add(box([0, WALL_H / 2, D + 1], [W * 2 + 4, WALL_H, 2], "concreteDark"));
add(box([-W - 1, WALL_H / 2, 0], [2, WALL_H, D * 2], "concreteDark"));
add(box([W + 1, WALL_H / 2, 0], [2, WALL_H, D * 2], "concreteDark"));

/**
 * Industrial façade on a wall face: cladding over the upper storey, a window
 * band, a sill and a coping. `face` = outward axis of the visible side.
 */
const facade = (out: BoxDef[], along: "x" | "z", fixed: number, sign: number, from: number, to: number, h: number, windows = true) => {
  const len = to - from;
  const mid = (from + to) / 2;
  const at = (u: number, y: number, depth: number): [number, number, number] => (along === "x" ? [u, y, fixed + sign * depth] : [fixed + sign * depth, y, u]);
  const size = (l: number, hh: number, t: number): [number, number, number] => (along === "x" ? [l, hh, t] : [t, hh, l]);
  const cladFrom = Math.min(h - 1, Math.max(3.2, h * 0.5));
  out.push(dress(at(mid, (cladFrom + h) / 2, 0.05), size(len, h - cladFrom, 0.1), "cladding"));
  out.push(dress(at(mid, cladFrom, 0.14), size(len, 0.14, 0.28), "trim"));
  out.push(dress(at(mid, h + 0.18, 0.1), size(len + 0.2, 0.36, 0.5), "trim"));
  if (windows && len > 6) {
    const wy = cladFrom + (h - cladFrom) * 0.5;
    const n = Math.max(1, Math.floor(len / 7));
    const step = len / n;
    for (let i = 0; i < n; i++) {
      const c = from + step * (i + 0.5);
      out.push(dress(at(c, wy, 0.13), size(step - 1.6, 1.1, 0.04), "glass"));
    }
  }
};

for (const [along, fixed, sign] of [
  ["x", -D, 1],
  ["x", D, -1],
  ["z", -W, 1],
  ["z", W, -1],
] as const)
  facade(boxes, along, fixed, sign, along === "x" ? -W : -D, along === "x" ? W : D, WALL_H);
// Buttresses on the long walls.
for (let x = -44; x <= 44; x += 11) {
  add(block(x, -D + 0.35, [1.1, WALL_H, 0.7], "concrete"));
  add(block(x, D - 0.35, [1.1, WALL_H, 0.7], "concrete"));
}

// ── West half (Team A); mirrored for Team B with swapped props ───────
const half: BoxDef[] = [];
const halfCyl: CylinderDef[] = [];
const halfDecals: DecalDef[] = [];

/** Warehouse block with façade dressing on every face, optional passage along Z. */
const warehouse = (x0: number, x1: number, z0: number, z1: number, h: number, passage?: [number, number], brickLower = false) => {
  const solid = (a: number, b: number) => half.push(box([(a + b) / 2, h / 2, (z0 + z1) / 2], [b - a, h, z1 - z0], "concrete"));
  if (passage) {
    const [p0, p1] = passage;
    solid(x0, p0);
    solid(p1, x1);
    const ph = 3.6;
    half.push(box([(p0 + p1) / 2, (ph + h) / 2, (z0 + z1) / 2], [p1 - p0, h - ph, z1 - z0], "concrete"));
    // Passage lintel trim, hazard header and a lamp each side.
    for (const z of [z0, z1]) {
      const s = z === z0 ? -1 : 1;
      half.push(dress([(p0 + p1) / 2, ph + 0.2, z + s * 0.06], [p1 - p0 + 0.4, 0.4, 0.12], "hazard"));
      half.push(dress([(p0 + p1) / 2, ph + 0.75, z + s * 0.1], [0.5, 0.14, 0.2], "glowOrange"));
    }
    // Lit, sheltered interior: dark floor strip under the lintel.
    halfDecals.push(decal((p0 + p1) / 2, (z0 + z1) / 2, [p1 - p0 - 0.4, z1 - z0], "oil", 0));
  } else solid(x0, x1);
  facade(half, "x", z0, -1, x0, x1, h);
  facade(half, "x", z1, 1, x0, x1, h);
  facade(half, "z", x0, -1, z0, z1, h, false);
  facade(half, "z", x1, 1, z0, z1, h, false);
  if (brickLower) {
    for (const [z, s] of [
      [z0, -1],
      [z1, 1],
    ] as const) {
      const segs = passage ? [[x0, passage[0]], [passage[1], x1]] : [[x0, x1]];
      for (const [a, b] of segs) half.push(dress([(a + b) / 2, 1.6, z + s * 0.05], [b - a, 3.2, 0.1], "brick"));
    }
  }
  // Roll-up shutters on the long faces (closed doors).
  for (const [z, s] of [
    [z0, -1],
    [z1, 1],
  ] as const) {
    const span = passage ? [x0 + 2.5, passage[0] - 2.2] : [x0 + 3, x1 - 3];
    if (span[1] - span[0] > 3.8) rollerDoor(half, (span[0] + span[1]) / 2, z, s > 0 ? "+z" : "-z");
  }
  // Downpipes at the corners.
  for (const x of [x0 + 0.3, x1 - 0.3])
    for (const [z, s] of [
      [z0, -1],
      [z1, 1],
    ] as const)
      halfCyl.push(cyl([x, h, z + s * 0.25], [x, 0.1, z + s * 0.25], 0.07, "pipe", { collide: false }));
};

/** Overpass between two blocks: concrete deck, hazard fascia, yellow railings, columns. */
const overpass = (x: number, z0: number, z1: number, width = 4, colZ: number[] = []) => {
  const zc = (z0 + z1) / 2,
    len = z1 - z0;
  half.push(box([x, 5.3, zc], [width, 0.6, len], "concrete"));
  for (const s of [-1, 1]) {
    half.push(dress([x + s * (width / 2 + 0.03), 5.15, zc], [0.06, 0.3, len], "hazard"));
    // Railing: top rail, mid rail, posts.
    half.push(box([x + s * (width / 2 - 0.08), 6.6, zc], [0.08, 0.08, len], "railYellow", { collide: false }));
    half.push(dress([x + s * (width / 2 - 0.08), 6.1, zc], [0.05, 0.05, len], "railYellow"));
    for (let z = z0 + 0.4; z <= z1 - 0.39; z += 1.6) half.push(dress([x + s * (width / 2 - 0.08), 6.1, z], [0.06, 1.0, 0.06], "railYellow"));
  }
  for (const z of colZ) for (const s of [-1, 1]) half.push(block(x + s * (width / 2 - 0.45), z, [0.7, 5.0, 0.7], "concrete"));
};

// Team A loading yard.
half.push(block(-W + 1.6, 0, [3.2, 1.2, 22], "concrete")); // loading dock
half.push(dress([-W + 3.25, 1.05, 0], [0.1, 0.3, 22], "hazard"));
for (const z of [-7.5, 7.5]) rollerDoor(half, -W, z, "+x", 3.4, 3.0);
// Big team stencil above the dock, below the cladding line.
halfDecals.push(wallDecal([-W + 0.03, 3.5, 0], [7.5, 3.75], Math.PI / 2, "stencilA"));

// Warehouse blocks (north and south of the mid lane) with walk-through passages.
warehouse(-32, -13, 12, 21, 9, [-25, -22], true);
warehouse(-32, -13, -21, -12, 8, [-29, -26]);
halfDecals.push(wallDecal([-32.03, 2.4, 16.5], [5, 2.5], -Math.PI / 2, "stencilA"));
halfDecals.push(wallDecal([-32.03, 2.2, -16.5], [5, 2.5], -Math.PI / 2, "stencilA"));

// Overpasses: over the north lane (block → perimeter) and across the mid lane.
overpass(-20, 21, D, 4, [23.2, 32.6]);
overpass(-16, -12, 12, 3.6, [-5.5, 5.5]);

// Guard booth in the mid lane.
half.push(block(-28, 0, [3, 2.8, 3], "brick"));
half.push(box([-28, 2.95, 0], [3.4, 0.3, 3.4], "trim"));
half.push(dress([-26.47, 1.6, 0], [0.04, 0.9, 1.8], "glass"));

// Mid-lane cover.
half.push(block(-36, -6.5, [3.2, 1.05, 0.6], "concrete", 0, { yaw: 0.25 }));
half.push(block(-36, 6.5, [3.2, 1.05, 0.6], "concrete", 0, { yaw: -0.25 }));
half.push(block(-21.5, -8.5, [3.2, 1.05, 0.6], "concrete", 0, { yaw: 0.1 }));
half.push(block(-21.5, 8.5, [3.2, 1.05, 0.6], "concrete", 0, { yaw: -0.1 }));

// North lane props.
half.push(block(-30, 30.6, [6.1, 2.6, 2.5], "containerGreen", 0, { yaw: 0.04 }));
half.push(block(-11, 24.4, [6.1, 2.6, 2.5], "containerBlue", 0, { yaw: Math.PI / 2 }));
// South side route props.
half.push(block(-24, -30.5, [6.1, 2.6, 2.5], "containerGreen", 0, { yaw: -0.05 }));
half.push(block(-17, -24.2, [3.2, 1.05, 0.6], "concrete", 0, { yaw: 0.5 }));

/** Military ammo crate (green, with latches). */
const ammoCrate = (x: number, z: number, y = 0, yaw = 0) => {
  half.push(block(x, z, [1.5, 0.9, 0.95], "ammoCrate", y, { yaw }));
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  for (const o of [-0.45, 0.45]) half.push(dress([x + o * c, y + 0.62, z - o * s], [0.12, 0.16, 0.98], "trim", false, yaw));
};
for (const [x, z, y, yaw] of [
  [-45, 10, 0, 0],
  [-45, 11.05, 0, 0],
  [-45, 10.5, 0.9, 0.05],
  [-43.3, 10.4, 0, 0.1],
  [-41, -10, 0, 0.3],
  [-41.3, -11.1, 0, 0.3],
  [-41.1, -10.5, 0.9, 0.25],
  [-34, 26, 0, 0],
  [-34, 27.05, 0, 0],
  [-27, -26.4, 0, 0.1],
] as const)
  ammoCrate(x, z, y, yaw);

halfCyl.push(
  drum(-47, 14.2, "drumBlue"),
  drum(-46.4, 14.6, "drumBlue"),
  drum(-46.9, 13.6, "drumRust"),
  drum(-38.5, -14.5, "drumOlive"),
  drumLying(-37.6, -14.1, 0.8, "drumBlue"),
  drum(-14.2, 30.5, "drumRust"),
  drum(-13.6, 31.0, "drumBlue"),
  drum(-9.5, -32.4, "drumBlue"),
);

// Floor paint and wear (west half).
halfDecals.push(
  decal(-44, 0, [0.16, 26], "line", 0, 0, YELLOW),
  decal(-40, 0, [2.2, 3.6], "arrow", Math.PI / 2),
  decal(-40, 20, [2.2, 3.6], "arrow", Math.PI / 2 - 0.5),
  decal(-40, -20, [2.2, 3.6], "arrow", Math.PI / 2 + 0.5),
  decal(-24, 27.5, [0.14, 24], "line", Math.PI / 2, 0, YELLOW),
  decal(-24, -27.5, [0.14, 24], "line", Math.PI / 2, 0, YELLOW),
  decal(-22, 0, [0.14, 20], "line", Math.PI / 2, 0, WHITE),
  decal(-46, -6, [0.12, 6], "line", 0, 0, WHITE),
  decal(-42, -6, [0.12, 6], "line", 0, 0, WHITE),
  decal(-46, 6, [0.12, 6], "line", 0, 0, WHITE),
  decal(-42, 6, [0.12, 6], "line", 0, 0, WHITE),
  decal(-33, 3, [3.0, 2.2], "puddle", 0.3),
  decal(-19, -30, [2.6, 1.8], "puddle", 1.1),
  decal(-27, 25, [2.4, 2.0], "puddle", 0.6),
  decal(-44.5, 12, [1.8, 1.6], "oil", 0.4),
  decal(-30, -4, [1.6, 1.4], "oil", 1.8),
  decal(-12, 27, [1.5, 1.3], "oil", 2.2),
  decal(-38, 24, [3.2, 3.2], "crack", 0.4),
  decal(-20, -3, [3.0, 3.0], "crack", 1.2),
  decal(-36, -26, [3.0, 3.0], "crack", 2.4),
  decal(-31, 18, [0.7, 0.7], "drain", 0),
  decal(-25, -33.4, [0.7, 0.7], "drain", 0),
  decal(-35, 0, [0.95, 0.95], "manhole", 0.3),
  decal(-28, 3, [0.7, 7], "tyre", 0.2),
  decal(-46, -2, [0.7, 6.5], "tyre", -0.2),
);
// Rain grime under the window bands of the blocks.
for (const [x, z, yaw] of [
  [-22, 21.12, 0],
  [-22, 11.88, Math.PI],
  [-22, -11.88, 0],
  [-22, -21.12, Math.PI],
] as const)
  halfDecals.push(wallDecal([x, 6.0, z], [16, 3], yaw, "grime"));

// Team B: mirror with swapped colours (red containers, wooden crates).
const forB = (b: BoxDef): BoxDef => {
  const swap: Partial<Record<MaterialId, MaterialId>> = { containerGreen: "containerRed", containerBlue: "containerSand", ammoCrate: "woodCrate" };
  const m = mirrorX(b);
  return { ...m, mat: swap[m.mat] ?? m.mat };
};
add(...half, ...half.map(forB));
cylinders.push(...halfCyl, ...halfCyl.map(cylMirrorX));
decals.push(
  ...halfDecals,
  ...halfDecals.map((d) => {
    const m = decalMirrorX(d);
    return m.kind === "stencilA" ? { ...m, kind: "stencilB" as const } : m;
  }),
);
// B containers carry a big "B" too.
decals.push(wallDecal([30, 1.3, 29.33], [5.0, 2.4], Math.PI, "stencilB"), wallDecal([24, 1.3, -29.23], [5.0, 2.4], 0, "stencilB"));

// ── Centre (not mirrored) ─────────────────────────────────────────────
/** Wooden crate with a darker frame (corner posts + rims). */
const woodCrate = (x: number, z: number, s = 1.2, y = 0, yaw = 0) => {
  add(block(x, z, [s, s, s], "woodCrate", y, { yaw }));
  const c = Math.cos(yaw),
    sn = Math.sin(yaw);
  const e = s / 2 - 0.045;
  for (const [ox, oz] of [
    [-e, -e],
    [e, -e],
    [-e, e],
    [e, e],
  ])
    add(dress([x + ox * c + oz * sn, y + s / 2, z - ox * sn + oz * c], [0.1, s + 0.01, 0.1], "woodFrame", false, yaw));
  for (const yy of [y + 0.05, y + s - 0.05]) add(dress([x, yy, z], [s + 0.02, 0.1, s + 0.02], "woodFrame", false, yaw));
  // Diagonal brace on two faces.
  for (const side of [-1, 1]) add(box([x + side * (s / 2 + 0.006) * sn, y + s / 2, z + side * (s / 2 + 0.006) * c], [s * 1.25, 0.09, 0.02], "woodFrame", { collide: false, shadow: false, yaw: yaw }));
};
// Crate court: stacks you can play around (and climb: 1.2 m steps need a jump).
woodCrate(0, 0, 1.4);
woodCrate(1.45, 0.1, 1.4, 0, 0.05);
woodCrate(0.7, 0.05, 1.4, 1.4, 0.02);
woodCrate(-6, 6.5, 1.2, 0, 0.3);
woodCrate(-7.2, 6.2, 1.2, 0, 0.2);
woodCrate(6, -6.5, 1.2, 0, 0.3);
woodCrate(7.2, -6.2, 1.2, 0, 0.2);
woodCrate(-5.5, -7.5, 1.2, 0, -0.4);
woodCrate(5.5, 7.5, 1.2, 0, -0.4);
add(block(0, 10.2, [7, 1.1, 0.6], "concrete"));
add(block(0, -10.2, [7, 1.1, 0.6], "concrete"));
add(block(-9.6, 0, [0.6, 1.1, 5], "concrete"));
add(block(9.6, 0, [0.6, 1.1, 5], "concrete"));
decals.push(
  decal(0, 0, [9, 9], "crack", 0.7),
  decal(3, 4, [2.6, 2.0], "puddle", 0.4),
  decal(-3.5, -3.5, [1.6, 1.5], "oil", 1.0),
  decal(0, 6.5, [0.14, 16], "line", Math.PI / 2, 0, YELLOW),
  decal(0, -6.5, [0.14, 16], "line", Math.PI / 2, 0, YELLOW),
);

// North lane silo (splits the long sight line), with hoops, roof and ladder.
cylinders.push(
  cyl([0, 0, 28], [0, 0.5, 28], 3.25, "concreteDark"),
  cyl([0, 0.5, 28], [0, 12, 28], 3.0, "concrete"),
  cyl([0, 12, 28], [0, 12.4, 28], 3.15, "metalDark"),
  cyl([0, 12.4, 28], [0, 13.3, 28], 0.5, "metalDark", { collide: false }),
  cyl([0, 3.0, 28], [0, 3.14, 28], 3.05, "trim", { collide: false }),
  cyl([0, 7.0, 28], [0, 7.14, 28], 3.05, "trim", { collide: false }),
  cyl([0, 10.0, 28], [0, 10.14, 28], 3.05, "trim", { collide: false }),
);
for (const s of [-1, 1]) add(dress([s * 0.24, 7.2, 24.88], [0.05, 9.2, 0.05], "railYellow", true));
for (let y = 2.8; y <= 11.8; y += 0.3) add(dress([0, y, 24.88], [0.5, 0.035, 0.035], "railYellow"));

// South-route shelter: hollow brick shed with a roof. The north door is
// rolled up (walk in); the south curtain is half down (crouch under it).
{
  const x0 = -6,
    x1 = 6,
    zs = -30,
    zn = -25,
    H = 4.2,
    t = 0.3,
    dw = 3.2,
    dh = 3.2;
  const wallSeg = (a: number, b: number, z: number) => add(box([(a + b) / 2, H / 2, z], [b - a, H, t], "brick"));
  for (const z of [zn - t / 2, zs + t / 2]) {
    wallSeg(x0, -dw / 2, z);
    wallSeg(dw / 2, x1, z);
    add(box([0, (dh + H) / 2, z], [dw, H - dh, t], "brick")); // lintel
  }
  for (const x of [x0 + t / 2, x1 - t / 2]) add(box([x, H / 2, (zs + zn) / 2], [t, H, zn - zs - 2 * t], "brick"));
  add(box([0, H + 0.15, (zs + zn) / 2], [x1 - x0 + 0.6, 0.3, zn - zs + 0.6], "concrete")); // roof slab
  add(dress([0, H + 0.33, (zs + zn) / 2], [x1 - x0 + 0.7, 0.08, zn - zs + 0.7], "trim"));
  // Pale painted lining on the inner faces: brightens the interior at no runtime cost.
  const li = 0.03,
    zi0 = zs + t + li / 2,
    zi1 = zn - t - li / 2;
  for (const z of [zi0, zi1]) {
    for (const [a, b] of [[x0 + t, -dw / 2], [dw / 2, x1 - t]]) add(dress([(a + b) / 2, H / 2, z], [b - a, H, li], "concrete"));
    add(dress([0, (dh + H) / 2, z], [dw, H - dh, li], "concrete"));
  }
  for (const x of [x0 + t + li / 2, x1 - t - li / 2]) add(dress([x, H / 2, (zs + zn) / 2], [li, H, zn - zs - 2 * t], "concrete"));
  rollerDoor(boxes, 0, zn, "+z", dw, dh, 1.0); // fully rolled up
  rollerDoor(boxes, 0, zs, "-z", dw, dh, 0.42, true); // half down: crouch under
  // Inside: a pallet with drums, a crate stack, a lamp.
  add(block(-4.3, -27.6, [1.2, 0.144, 1.0], "pallet"));
  cylinders.push(drum(-4.5, -27.8, "drumBlue", 0.144), drum(-4.0, -27.4, "drumRust", 0.144));
  add(block(4.4, -28.6, [1.1, 1.1, 1.1], "woodCrate"), block(4.3, -27.3, [1.1, 1.1, 1.1], "woodCrate", 0, { yaw: 0.2 }));
  add(dress([0, H - 0.12, (zs + zn) / 2], [1.2, 0.08, 0.2], "glowOrange"));
  decals.push(wallDecal([0, 2.9, zn + 0.02], [12, 2.4], 0, "grime"));
}

// ── Spawns ────────────────────────────────────────────────────────────
const spawnPoints: [number, number, number][] = [
  // Team A yard / Team B yard.
  [-46, 0, -6], [-46, 0, 6], [-42, 0, -14], [-42, 0, 14], [-38, 0, 1],
  [46, 0, 6], [46, 0, -6], [42, 0, 14], [42, 0, -14], [38, 0, -1],
  // Lanes.
  [-26, 0, 27.5], [26, 0, 27.5], [-30, 0, -26], [30, 0, -26],
  [-9, 0, -31.5], [9, 0, 31.5],
  [-22, 0, -4.5], [22, 0, 4.5],
];
const spawns: SpawnDef[] = spawnPoints.map(([x, y, z]) => ({ pos: { x, y, z }, yaw: Math.atan2(x, z) }));

// No dynamic lights on DEPOT: a point light costs ~0.5–1 ms/frame on the HD 630.
const lamps: LampDef[] = [];

export const DEPOT: MapDef = {
  id: "depot",
  name: "DEPOT",
  tagline: "Logistics depot · Team A yard vs Team B yard",
  halfSize: W,
  boxes,
  cylinders,
  decals,
  spawns,
  lamps,
  sunDir: { x: -0.5, y: 0.62, z: -0.6 },
  showcase: [
    { pos: { x: -40, y: 12, z: 26 }, look: { x: 0, y: 2, z: 0 } },
    { pos: { x: 30, y: 9, z: -28 }, look: { x: -6, y: 2, z: 4 } },
    { pos: { x: 44, y: 8, z: 10 }, look: { x: 0, y: 3, z: -4 } },
    { pos: { x: -10, y: 14, z: -30 }, look: { x: 4, y: 2, z: 10 } },
  ],
};
