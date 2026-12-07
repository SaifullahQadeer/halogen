import { block, cyl, cylMirrorX, cylRotate180, decal, decalMirrorX, decalRotate180, drum, mirrorX, ramp, rotate180 } from "./builders";
import type { BoxDef, CylinderDef, DecalDef, MapDef, SpawnDef } from "./types";

/**
 * CROSSFIRE — a compact team-deathmatch yard, made for fast fights: one centre deck with ramps, containers
 * that split the lanes, low walls to crouch behind and a spawn bay at each end (blue west, red east).
 * The layout is mirrored on both axes, so both teams and both flanks play the same. 48 × 32 m inside the walls.
 */
const HX = 24; // inner half-length (x)
const HZ = 16; // inner half-width (z)
const WALL_H = 6;

const boxes: BoxDef[] = [];
const cylinders: CylinderDef[] = [];
const decals: DecalDef[] = [];
const add = (...b: BoxDef[]) => boxes.push(...b);

/** z → -z (x stays): the mirror of the x → -x mirror turned half way round. */
const mirrorZ = (b: BoxDef): BoxDef => rotate180(mirrorX(b));
const cylMirrorZ = (c: CylinderDef): CylinderDef => cylRotate180(cylMirrorX(c));
const decalMirrorZ = (d: DecalDef): DecalDef => decalRotate180(decalMirrorX(d));

/** A feature in the north-west quarter, repeated in the other three. */
const quarter = (b: BoxDef) => add(b, mirrorX(b), mirrorZ(b), rotate180(b));

// ── Ground, perimeter, spawn pads ─────────────────────────────────────
add({ pos: [0, -0.5, 0], size: [HX * 2 + 4, 1, HZ * 2 + 4], mat: "floor", collide: true, shadow: true });
add({ pos: [0, WALL_H / 2, -HZ - 1], size: [HX * 2 + 4, WALL_H, 2], mat: "brick", collide: true, shadow: true });
add({ pos: [0, WALL_H / 2, HZ + 1], size: [HX * 2 + 4, WALL_H, 2], mat: "brick", collide: true, shadow: true });
add({ pos: [-HX - 1, WALL_H / 2, 0], size: [2, WALL_H, HZ * 2], mat: "concreteDark", collide: true, shadow: true });
add({ pos: [HX + 1, WALL_H / 2, 0], size: [2, WALL_H, HZ * 2], mat: "concreteDark", collide: true, shadow: true });
// Top trim and pilasters give the walls some rhythm.
add({ pos: [0, WALL_H + 0.15, -HZ - 1], size: [HX * 2 + 4.4, 0.3, 2.4], mat: "concrete", collide: false, shadow: true });
add({ pos: [0, WALL_H + 0.15, HZ + 1], size: [HX * 2 + 4.4, 0.3, 2.4], mat: "concrete", collide: false, shadow: true });
for (let x = -HX + 4; x <= HX - 4; x += 8) {
  add({ pos: [x, WALL_H / 2, -HZ + 0.15], size: [0.9, WALL_H, 0.3], mat: "concrete", collide: false, shadow: true });
  add({ pos: [x, WALL_H / 2, HZ - 0.15], size: [0.9, WALL_H, 0.3], mat: "concrete", collide: false, shadow: true });
}
// Team pads: blue bay west, red bay east.
add({ pos: [-HX + 2.6, 0.02, 0], size: [5.2, 0.04, 22], mat: "padBlue", collide: false, shadow: false });
add({ pos: [HX - 2.6, 0.02, 0], size: [5.2, 0.04, 22], mat: "padRed", collide: false, shadow: false });

// ── One quarter (north-west), mirrored ────────────────────────────────
// Spawn-bay walls: they cover the bay from the north and south lanes but leave the middle open.
quarter(block(-16, -8, [0.6, 2.8, 6], "concrete"));
// Crates in the bay corners.
quarter(block(-20.6, -13.2, [1.3, 1.3, 1.3], "woodCrate"));
quarter(block(-20.6, -13.2, [1.3, 1.3, 1.3], "woodCrate", 1.3));
quarter(block(-19.0, -13.7, [1.3, 1.3, 1.3], "woodCrate"));
// A container along the north wall, a long gap behind it for the flank.
quarter(block(-9, -12.2, [6, 2.6, 2.4], "containerRust"));
// A container across the lane toward the middle (long side north-south).
quarter(block(-3.8, -9.5, [2.4, 2.6, 6], "containerTeal"));
// Low walls: crouch cover in the open middle of each half.
quarter(block(-10.2, -5.2, [0.5, 1.1, 4.2], "concrete"));
quarter(block(-12.4, -7.5, [3.4, 1.1, 0.5], "concrete"));
// A pillar next to the middle deck, and a yellow-banded block on the lane edge.
quarter(block(-7, -2.4, [1, 3.4, 1], "concrete"));
quarter(block(-14.5, -1.8, [1.6, 1.0, 1.6], "crate"));

// ── The middle: a deck with ramps from both ends ──────────────────────
add(block(0, 0, [8, 1.2, 6], "concrete"));
add(block(0, 0, [8.2, 0.12, 6.2], "hazard", 1.2, { collide: false }));
add(ramp([-8.5, 0, 0], [-4, 1.2, 0], 4.4, "metal"));
add(ramp([8.5, 0, 0], [4, 1.2, 0], 4.4, "metal"));
// Cover on the deck and in the lanes north and south of it.
add(block(0, 0, [1.6, 1.0, 1.6], "woodCrate", 1.2));
add(block(0, -7, [2.2, 1.1, 2.2], "concrete"), block(0, 7, [2.2, 1.1, 2.2], "concrete"));

// ── Drums ─────────────────────────────────────────────────────────────
const drums: CylinderDef[] = [drum(-22.4, -14.6, "drumBlue"), drum(-21.7, -15.0, "drumRust"), drum(-13.2, -14.8, "drumOlive"), drum(-1.8, -14.2, "drumBlue")];
cylinders.push(...drums, ...drums.map(cylMirrorX), ...drums.map(cylMirrorZ), ...drums.map(cylRotate180));
// Yellow bollards at the ramp feet.
for (const [x, z] of [[-8.9, -2.6], [-8.9, 2.6], [8.9, -2.6], [8.9, 2.6]] as const) cylinders.push(cyl([x, 0, z], [x, 1.0, z], 0.11, "paintYellow"));

// ── Floor markings ────────────────────────────────────────────────────
const lane: DecalDef[] = [
  decal(-16.4, -2.2, [0.14, 6], "line", 0, 0, 0xd8d4c8),
  decal(-6, -5.2, [0.14, 5], "line", Math.PI / 2, 0, 0xd8a428),
  decal(-12, -10.6, [2.2, 2.2], "puddle", 0.4),
  decal(-4.6, -14, [2.4, 1.8], "oil", 0.8),
];
decals.push(...lane, ...lane.map(decalMirrorX), ...lane.map(decalMirrorZ), ...lane.map(decalRotate180));
decals.push(decal(0, 0, [6.4, 0.14], "line", 0, 1.2, 0xd8a428));

// ── Spawns: blue west, red east, a few off the middle for free-for-all ─
const bay = [-9, -6, -3, 0, 3, 6, 9];
const spawns: SpawnDef[] = [
  ...bay.map((z) => ({ pos: { x: -HX + 1.2, y: 0.3, z }, yaw: -Math.PI / 2 })),
  ...bay.map((z) => ({ pos: { x: HX - 1.2, y: 0.3, z }, yaw: Math.PI / 2 })),
  { pos: { x: -12, y: 0.3, z: -1 }, yaw: -Math.PI / 2 },
  { pos: { x: 12, y: 0.3, z: 1 }, yaw: Math.PI / 2 },
  { pos: { x: -12, y: 0.3, z: 1.4 }, yaw: -Math.PI / 2 },
  { pos: { x: 12, y: 0.3, z: -1.4 }, yaw: Math.PI / 2 },
];

export const CROSSFIRE: MapDef = {
  id: "crossfire",
  name: "CROSSFIRE",
  tagline: "Compact yard · fast team fights",
  halfSize: 26,
  boxes,
  cylinders,
  decals,
  redSide: "east",
  spawns,
  lamps: [],
  sunDir: { x: -0.5, y: 0.75, z: -0.43 },
  showcase: [
    { pos: { x: -22, y: 12, z: 14 }, look: { x: 0, y: 1, z: 0 } },
    { pos: { x: 22, y: 10, z: 12 }, look: { x: 0, y: 1, z: -2 } },
    { pos: { x: 20, y: 9, z: -14 }, look: { x: -2, y: 1, z: 0 } },
    { pos: { x: -20, y: 10, z: -12 }, look: { x: 2, y: 1, z: 2 } },
  ],
};
