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
 * The playable floor is an oval (semi-axes A × B) ringed by scanned cliff
 * rocks (visual) behind an invisible collision wall, with pines and distant
 * mountains beyond (client backdrop, `theme: "wild"`). Rocks inside the arena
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

// Cliff ring: a front row of rock faces (inner face ≈ 1.5 m beyond the wall),
// a taller back row, both turned so the scan's open face looks into the arena.
{
  const n = 30;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + range(-0.03, 0.03);
    const depth = range(6, 8);
    const p = oval(a, 1.6 + depth / 2);
    scans.push({ model: i % 2, pos: [p.x, -0.3, p.z], size: [range(9.5, 12.5), range(6, 9.5), depth], yaw: p.yaw + range(-0.12, 0.12) });
  }
  const m = 22;
  for (let i = 0; i < m; i++) {
    const a = ((i + 0.5) / m) * Math.PI * 2 + range(-0.05, 0.05);
    const depth = range(9, 12);
    const p = oval(a, 8 + depth / 2);
    scans.push({ model: (i + 1) % 2, pos: [p.x, -0.5, p.z], size: [range(15, 20), range(11, 17), depth], yaw: p.yaw + range(-0.2, 0.2) });
  }
  // Fallen boulders at the cliff foot (inside the wall only where they can't trap anyone).
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2 + 0.11;
    const p = oval(a, 0.6);
    const s = range(1.6, 2.6);
    scans.push({ model: SCAN.boulder, pos: [p.x, -0.15, p.z], size: [s, s * range(0.5, 0.75), s * 1.6], yaw: p.yaw + range(-0.6, 0.6) });
  }
  // Pine forest on the slopes behind the cliffs.
  for (let i = 0; i < 230; i++) {
    const a = rnd() * Math.PI * 2;
    const out = 12 + rnd() * rnd() * 70;
    trees.push({ pos: [Math.cos(a) * (A + out), 0, Math.sin(a) * (B + out)], height: range(11, 21) + out * 0.08 });
  }
}

// ── Containers & props ────────────────────────────────────────────────
type Mat = MaterialId;
/** 20 ft container (6.1 × 2.6 × 2.5); `long` = 40 ft. */
const container = (x: number, z: number, yaw: number, mat: Mat, long = false, baseY = 0) => {
  const L = long ? 12.2 : 6.1;
  add(block(x, z, [L, 2.6, 2.5], mat, baseY, { yaw }));
  // Dark door end and corner posts: reads as a container at any distance.
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  const end = (L / 2 + 0.02) * (rnd() < 0.5 ? 1 : -1);
  add(dress([x + end * c, baseY + 1.3, z - end * s], [0.05, 2.5, 2.4], "metalDark", false, yaw));
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      const ox = sx * (L / 2 - 0.08),
        oz = sz * 1.17;
      add(dress([x + ox * c + oz * s, baseY + 1.3, z - ox * s + oz * c], [0.18, 2.62, 0.18], "metalDark", false, yaw));
    }
};
/** 10 ft half container. */
const halfBox = (x: number, z: number, yaw: number, mat: Mat) => add(block(x, z, [3.0, 2.6, 2.5], mat, 0, { yaw }));

/**
 * Scanned wooden crate (0.53 × 0.46 × 1.16 m source, shown 2.1× = 1.1 × 0.97 × 2.4 m),
 * long axis along local Z. `k` scales it further; `y` stacks it on another crate.
 */
const CRATE: [number, number, number] = [0.529 * 2.1, 0.464 * 2.1, 1.162 * 2.1];
const crate = (x: number, z: number, yaw: number, k = 1, y = 0) => {
  const size: [number, number, number] = [CRATE[0] * k, CRATE[1] * k, CRATE[2] * k];
  scans.push({ model: SCAN.crate, pos: [x, y, z], size, yaw });
  add(hull([x, y + size[1] / 2, z], [size[0] * 0.96, size[1], size[2] * 0.97], yaw));
};
/** Height of a crate at scale `k` (for stacking). */
const crateH = (k = 1) => CRATE[1] * k;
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

// ── Centre: rock formation with crates and drums around it ────────────
rock(SCAN.cliffB, 0.2, -0.3, [9.2, 4.8, 6.8], 0.42, 0.72);
rock(SCAN.boulder, 3.1, 2.4, [3.6, 2.5, 5.6], -0.7, 0.7);
rock(SCAN.boulder, -3.9, -2.6, [2.6, 1.0, 4.2], 0.9, 0.7);
rock(SCAN.boulder, -2.6, 3.2, [2.4, 1.6, 3.4], 2.2, 0.68);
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
  rock(SCAN.boulder, side * 11, side * 1.5, [2.8, 1.25, 4.4], side * 0.4, 0.7);
  rock(SCAN.boulder, side * 9.2, side * -6.2, [2.2, 1.4, 3.2], side * -1.2, 0.68);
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
