import { block, box, decal, drum } from "./builders";
import { SCAN, type BoxDef, type CylinderDef, type DecalDef, type MapDef, type MaterialId, type ScanDef, type SpawnDef, type TreeDef } from "./types";

/**
 * ROCKYARD — a compact container arena in a pine valley.
 *
 *            north lane: red 40 ft container, crates, drums
 *   Team A  ┌──────────────────────────────────────────────┐  Team B
 *   (blue)  │ NW blue box      central rock      NE rust box │  (red)
 *   west    │        crates + drums around the rocks         │  east
 *   spawn   │ SW red box                         SE blue box │  spawn
 *            south lane: blue + red containers, drums
 *
 * The playable floor is an oval (semi-axes A × B) ringed by walls of stacked
 * granite boulders (scans, visual) behind an invisible collision wall, with
 * pines on top and a photographed valley beyond (client backdrop, `theme: "wild"`). Rocks inside the arena
 * get conservative box colliders slightly inside their visual hull.
 */
const A = 36; // oval semi-axis, X (west–east)
const B = 27; // oval semi-axis, Z (north–south)
const WALL_H = 14;

const boxes: BoxDef[] = [];
const cylinders: CylinderDef[] = [];
const decals: DecalDef[] = [];
const scans: ScanDef[] = [];
const trees: TreeDef[] = [];
const add = (...b: BoxDef[]) => boxes.push(...b);

/** Small deterministic RNG so the dressing is identical on client and server. */
let seed = 0x5eed;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const range = (a: number, b: number) => a + (b - a) * rnd();

/** Non-colliding dressing box. */
const dress = (pos: [number, number, number], size: [number, number, number], mat: MaterialId, shadow = false, yaw = 0): BoxDef =>
  box(pos, size, mat, { collide: false, shadow, yaw });

/** Invisible collider (perimeter walls, hulls of scanned models). */
const hull = (pos: [number, number, number], size: [number, number, number], yaw = 0): BoxDef => ({ ...box(pos, size, "concrete", { yaw }), hidden: true });

/**
 * Scanned rock with a box collider. `fit` shrinks the collider inside the
 * visual hull (rocks are rounded, a box's corners would stick out).
 */
const rock = (model: number, x: number, z: number, size: [number, number, number], yaw: number, fit = 0.74, collide = true, y = 0) => {
  scans.push({ model, pos: [x, y, z], size, yaw });
  if (collide) add(hull([x, y + (size[1] * 0.9) / 2, z], [size[0] * fit, size[1] * 0.9, size[2] * fit], yaw));
};

// ── Ground & perimeter ────────────────────────────────────────────────
add(box([0, -0.5, 0], [260, 1, 260], "dirt", { shadow: false }));

/** Point on the oval scaled outward by `out` metres, and its tangent yaw. */
const oval = (a: number, out: number): { x: number; z: number; yaw: number } => {
  const x = Math.cos(a) * (A + out),
    z = Math.sin(a) * (B + out);
  // Tangent of the ellipse; the box's local X runs along it.
  const tx = -Math.sin(a) * (A + out),
    tz = Math.cos(a) * (B + out);
  return { x, z, yaw: -Math.atan2(tz, tx) };
};

// Invisible wall: tangent boxes just outside the oval (inner face ≈ 1 m out).
{
  const n = 40;
  for (let i = 0; i < n; i++) {
    const a = ((i + 0.5) / n) * Math.PI * 2;
    const p = oval(a, 2);
    const p0 = oval((i / n) * Math.PI * 2, 2),
      p1 = oval(((i + 1) / n) * Math.PI * 2, 2);
    const len = Math.hypot(p1.x - p0.x, p1.z - p0.z) + 1.2;
    add(hull([p.x, WALL_H / 2, p.z], [len, WALL_H, 2], p.yaw));
  }
}

// Boulder walls: a front row of stacked-granite cliff scans (inner face ≈ 1.5 m
// beyond the collision wall) and a taller back row, both turned so the open
// face looks into the arena; pines grow on top and on the slopes behind.
{
  const n = 30;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + range(-0.03, 0.03);
    const w = range(11, 14);
    const h = w * range(0.72, 0.9);
    const depth = w * 0.55;
    const p = oval(a, 1.4 + depth / 2);
    scans.push({ model: SCAN.cliff, pos: [p.x, -0.4, p.z], size: [w, h, depth], yaw: p.yaw + range(-0.15, 0.15), shadow: false });
    // A pine on roughly every other boulder pile, rooted near the top.
    if (rnd() < 0.55) {
      const t = oval(a + range(-0.05, 0.05), 1.4 + depth * 0.75);
      trees.push({ pos: [t.x, h * 0.72, t.z], height: range(7, 11) });
    }
  }
  const m = 24;
  for (let i = 0; i < m; i++) {
    const a = ((i + 0.5) / m) * Math.PI * 2 + range(-0.05, 0.05);
    const w = range(16, 21);
    const h = w * range(0.75, 0.95);
    const depth = w * 0.55;
    const p = oval(a, 7.5 + depth / 2);
    scans.push({ model: SCAN.cliff, pos: [p.x, -0.6, p.z], size: [w, h, depth], yaw: p.yaw + range(-0.25, 0.25), shadow: false });
    if (rnd() < 0.7) {
      const t = oval(a + range(-0.04, 0.04), 7.5 + depth * 0.7);
      trees.push({ pos: [t.x, h * 0.75, t.z], height: range(9, 14) });
    }
  }
  // Loose boulders at the foot of the walls.
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2 + 0.11;
    const p = oval(a, 0.7);
    const k = range(0.8, 1.25);
    const model = i % 2 ? SCAN.boulderA : SCAN.boulderB;
    const size: [number, number, number] = model === SCAN.boulderA ? [2.5 * k, 1.9 * k, 2.5 * k] : [2.4 * k, 1.5 * k, 3.0 * k];
    scans.push({ model, pos: [p.x, -0.2, p.z], size, yaw: rnd() * 6.28, shadow: false });
  }
  // Pine forest on the slopes behind the walls.
  for (let i = 0; i < 200; i++) {
    const a = rnd() * Math.PI * 2;
    const out = 16 + rnd() * rnd() * 70;
    trees.push({ pos: [Math.cos(a) * (A + out), 2 + out * 0.12, Math.sin(a) * (B + out)], height: range(12, 20) + out * 0.08 });
  }
}

// ── Containers & props ────────────────────────────────────────────────
type Mat = MaterialId;
/** 20 ft container (6.1 × 2.6 × 2.5); `long` = 40 ft. */
/** Paint colours for the container scan (its rust and grime are kept). */
const PAINT: Partial<Record<Mat, number>> = {
  containerRed: 0xb3342a,
  containerBlue: 0x2f5f99,
  containerRust: 0x9a4a2c,
  containerGreen: 0x3c4651,
};
/**
 * Shipping container: the scanned container (frame, doors, corrugated sides)
 * painted `mat`, over an invisible collider. A 40 ft (`long`) container is two
 * 20 ft units end to end so the corrugation keeps its proportions.
 */
const container = (x: number, z: number, yaw: number, mat: Mat, long = false, baseY = 0, L0 = 6.1) => {
  const L = long ? L0 * 2 : L0;
  add(hull([x, baseY + 1.3, z], [L, 2.6, 2.5], yaw));
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  const tint = PAINT[mat] ?? 0x7a7a7a;
  for (const off of long ? [-L0 / 2, L0 / 2] : [0]) {
    // Alternate which end the doors face.
    const y = yaw + (rnd() < 0.5 ? 0 : Math.PI);
    for (const model of [SCAN.containerFrame, SCAN.containerDoors, SCAN.containerSides])
      scans.push({ model, pos: [x + off * c, baseY, z - off * s], size: [L0, 2.6, 2.5], yaw: y, tint });
  }
};
/** 10 ft half container. */
const halfBox = (x: number, z: number, yaw: number, mat: Mat) => container(x, z, yaw, mat, false, 0, 3.0);

/**
 * Wooden crate (Wooden Boxes by MaX3Dd): square or long, about 1.2 m tall.
 * `k` scales it; `y` stacks it on another crate. The type alternates by position.
 */
const crate = (x: number, z: number, yaw: number, k = 1, y = 0) => {
  const long = Math.abs(Math.round(x * 3.7 + z * 1.3)) % 2 === 1;
  const size: [number, number, number] = long ? [1.15 * k, 1.2 * k, 1.5 * k] : [1.2 * k, 1.25 * k, 1.15 * k];
  scans.push({ model: long ? SCAN.crateLong : SCAN.crate, pos: [x, y, z], size, yaw });
  add(hull([x, y + size[1] / 2, z], [size[0] * 0.97, size[1], size[2] * 0.97], yaw));
};
/** Height of a crate at scale `k` (for stacking). */
const crateH = (k = 1) => 1.2 * k;
/** Scanned 200 L drum: blue steel or red; collider is the standard drum cylinder. */
const drums = (list: [number, number, "blue" | "red"][]) => {
  for (const [x, z, kind] of list) {
    scans.push({ model: kind === "blue" ? SCAN.drumBlue : SCAN.drumRed, pos: [x, 0, z], size: [0.6, 0.9, 0.6], yaw: (x * 7.3 + z * 3.1) % 6.28 });
    cylinders.push({ ...drum(x, z, "drumBlue"), hidden: true });
  }
};

// North lane: red 40 ft container with crates and drums at its east end.
container(-1, -23.6, 0.02, "containerRed", true);
crate(7.4, -22.4, Math.PI / 2 + 0.05);
crate(7.5, -21.2, Math.PI / 2 - 0.04);
crate(7.4, -21.8, Math.PI / 2 + 0.2, 0.85, crateH());
drums([
  [10.0, -21.0, "blue"],
  [10.6, -20.4, "red"],
]);
drums([[-8.6, -22.6, "blue"]]);

// North-west: blue container along X with a 10 ft blue box behind it.
container(-14.6, -11.3, 0.05, "containerBlue");
halfBox(-11.5, -17, 0.3, "containerBlue");
crate(-19.0, -9.6, 0.1);
drums([
  [-10.6, -9.6, "blue"],
  [-11.2, -9.1, "blue"],
]);

// North-east: rust container along Z, crates to the west, drums to the east.
container(14.5, -15.7, Math.PI / 2 + 0.04, "containerRust");
crate(12.2, -15.4, 0.06);
crate(11.1, -15.6, -0.05, 0.9);
drums([
  [16.6, -13.4, "red"],
  [16.9, -14.2, "red"],
]);

// South-west: red container along Z with drums and crates.
container(-17.5, 10, Math.PI / 2 - 0.05, "containerRed");
crate(-15.2, 12.6, 0.3);
drums([
  [-15.4, 7.8, "blue"],
  [-14.8, 7.2, "red"],
  [-19.8, 13.6, "blue"],
]);

// South-east: blue container along Z with drums and crates.
container(17.7, 10.6, Math.PI / 2 + 0.06, "containerBlue");
crate(15.3, 8.6, -0.1);
crate(15.3, 8.6, 0.25, 0.85, crateH());
drums([
  [20.0, 13.9, "red"],
  [19.6, 7.1, "blue"],
]);

// South lane: blue container, red one staggered behind it, drums between.
container(-3.2, 18.6, -0.04, "containerBlue");
container(4.6, 22.9, 0.03, "containerRed");
drums([
  [1.3, 20.6, "blue"],
  [2.0, 20.1, "red"],
  [-7.6, 21.4, "red"],
]);

// Spawn cover: a dark container flank and crates in front of each spawn.
for (const side of [-1, 1]) {
  container(side * 26.2, side * -9.6, Math.PI / 2, "containerGreen");
  crate(side * 25.6, side * 7.2, 0.12 * side);
  crate(side * 26.8, side * 7.4, -0.08 * side, 0.9);
  drums([[side * 27.6, side * 4.9, side < 0 ? "blue" : "red"]]);
}

// ── Centre: granite boulder pile with crates and drums around it ──────
rock(SCAN.boulderA, 0.2, -0.2, [5.4, 4.1, 5.4], 0.6, 0.72);
rock(SCAN.boulderB, 2.9, 2.1, [3.4, 2.1, 4.3], -0.7, 0.7);
rock(SCAN.boulderA, -2.6, -1.9, [3.2, 2.4, 3.2], 1.9, 0.7);
rock(SCAN.boulderB, -2.4, 2.9, [2.6, 1.6, 3.2], 2.2, 0.68);
rock(SCAN.boulderA, 2.4, -2.9, [2.4, 1.8, 2.4], -1.2, 0.68);
crate(-6.0, 4.0, 0.25);
crate(6.2, -4.2, -0.3);
crate(6.2, -4.2, 0.1, 0.85, crateH());
drums([
  [5.1, 5.6, "blue"],
  [5.8, 6.1, "red"],
  [-5.0, -5.1, "red"],
  [-4.4, -5.6, "blue"],
]);

// Mid-lane cover boulders (west/east of centre, mirrored).
for (const side of [-1, 1]) {
  rock(SCAN.boulderB, side * 11, side * 1.5, [2.6, 1.6, 3.3], side * 0.4, 0.7);
  rock(SCAN.boulderA, side * 9.2, side * -6.2, [2.1, 1.6, 2.1], side * -1.2, 0.68);
}

// ── Spawn pads & ground marks ─────────────────────────────────────────
add(dress([-31.5, 0.012, 0], [7, 0.024, 15], "padBlue"));
add(dress([31.5, 0.012, 0], [7, 0.024, 15], "padRed"));
for (const [x, z, yaw] of [
  [-20, -2, 1.5],
  [-8, 14, 1.4],
  [9, -12, 1.6],
  [21, 3, 1.5],
  [0, -18, 1.57],
  [-2, 25, 1.6],
] as [number, number, number][])
  decals.push(decal(x, z, [1.6, 9], "tyre", yaw));
for (const [x, z] of [
  [-12, 4],
  [13, -4],
  [-24, -14],
  [24, 16],
  [3, 12],
  [-6, -14],
])
  decals.push(decal(x, z, [3.2, 3.2], "crack", rnd() * 6));

// ── Spawns ────────────────────────────────────────────────────────────
const spawnPoints: [number, number, number][] = [
  // Team A pad (west) / Team B pad (east).
  [-32.5, 0, -5], [-32.5, 0, 5], [-30, 0, -1.5], [-30, 0, 2.5], [-33, 0, 0.5],
  [32.5, 0, 5], [32.5, 0, -5], [30, 0, 1.5], [30, 0, -2.5], [33, 0, -0.5],
  // Lanes (free-for-all and late respawns).
  [-8, 0, -19.5], [9, 0, 19.5], [-22, 0, -18], [22, 0, 18], [-22, 0, 18], [22, 0, -18],
  [-11, 0, 6], [11, 0, -6],
];
const spawns: SpawnDef[] = spawnPoints.map(([x, y, z]) => ({ pos: { x, y, z }, yaw: Math.atan2(x, z) }));

export const ROCKYARD: MapDef = {
  id: "rockyard",
  name: "ROCKYARD",
  tagline: "Container arena in the pines · Compact, balanced, fast",
  halfSize: 38,
  boxes,
  cylinders,
  decals,
  scans,
  trees,
  theme: "wild",
  redSide: "east",
  spawns,
  lamps: [],
  sunDir: { x: -0.5, y: 0.66, z: 0.56 },
  showcase: [
    { pos: { x: -30, y: 10, z: 22 }, look: { x: 0, y: 2, z: 0 } },
    { pos: { x: 28, y: 8, z: -20 }, look: { x: -4, y: 2, z: 2 } },
    { pos: { x: 0, y: 16, z: 30 }, look: { x: 0, y: 1, z: -4 } },
    { pos: { x: 30, y: 7, z: 10 }, look: { x: 0, y: 2, z: -2 } },
  ],
};
