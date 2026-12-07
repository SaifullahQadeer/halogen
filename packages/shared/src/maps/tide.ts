import { block, decal, decalRotate180, mirrorX, rotate180 } from "./builders";
import type { BoxDef, DecalDef, MapDef, SpawnDef } from "./types";

/**
 * TIDE — a compact Mediterranean villa yard in the spirit of DEADSHOT's Tide: sand paving, plaster walls with
 * terracotta caps, teal shutters, hedged planters and garden walls. Each team spawns in an alcove that faces a
 * pillared screen wall (blue west, red east) and leaves by either end of it. Few, large pieces of cover, laid out the same for both
 * teams (turned half way round). 44 × 30 m inside the walls.
 */
const HX = 22;
const HZ = 15;
const WALL_H = 5.2;

const boxes: BoxDef[] = [];
const decals: DecalDef[] = [];
const add = (...b: BoxDef[]) => boxes.push(...b);
const solid = (pos: [number, number, number], size: [number, number, number], mat: BoxDef["mat"]): BoxDef => ({ pos, size, mat, collide: true, shadow: true });

// ── Ground and perimeter ──────────────────────────────────────────────
add(solid([0, -0.5, 0], [HX * 2 + 4, 1, HZ * 2 + 4], "paving"));
add(solid([0, WALL_H / 2, -HZ - 1], [HX * 2 + 4, WALL_H, 2], "stucco"), solid([0, WALL_H / 2, HZ + 1], [HX * 2 + 4, WALL_H, 2], "stucco"));
add(solid([-HX - 1, WALL_H / 2, 0], [2, WALL_H, HZ * 2], "stucco"), solid([HX + 1, WALL_H / 2, 0], [2, WALL_H, HZ * 2], "stucco"));
// Terracotta caps and pilasters.
add({ pos: [0, WALL_H + 0.18, -HZ - 1], size: [HX * 2 + 4.6, 0.36, 2.6], mat: "roofTile", collide: false, shadow: true });
add({ pos: [0, WALL_H + 0.18, HZ + 1], size: [HX * 2 + 4.6, 0.36, 2.6], mat: "roofTile", collide: false, shadow: true });
add({ pos: [-HX - 1, WALL_H + 0.18, 0], size: [2.6, 0.36, HZ * 2 + 0.6], mat: "roofTile", collide: false, shadow: true });
add({ pos: [HX + 1, WALL_H + 0.18, 0], size: [2.6, 0.36, HZ * 2 + 0.6], mat: "roofTile", collide: false, shadow: true });
for (let x = -HX + 4; x <= HX - 4; x += 8) {
  add({ pos: [x, WALL_H / 2, -HZ + 0.2], size: [1, WALL_H, 0.4], mat: "cream", collide: false, shadow: true });
  add({ pos: [x, WALL_H / 2, HZ - 0.2], size: [1, WALL_H, 0.4], mat: "cream", collide: false, shadow: true });
}

// ── Spawn alcoves: a pillared screen wall in front of each team ───────
const screen = [
  solid([-HX + 7.5, 1.7, 0], [0.7, 3.4, 8], "stucco"),
  solid([-HX + 7.5, 1.95, -4.4], [1, 3.9, 1], "cream"),
  solid([-HX + 7.5, 1.95, 4.4], [1, 3.9, 1], "cream"),
  { pos: [-HX + 7.5, 3.55, 0], size: [1.1, 0.3, 9.8], mat: "cream", collide: false, shadow: true } as BoxDef,
];
add(...screen, ...screen.map(mirrorX));
add({ pos: [-HX + 2.6, 0.02, 0], size: [5.2, 0.04, 14], mat: "padBlue", collide: false, shadow: false });
add({ pos: [HX - 2.6, 0.02, 0], size: [5.2, 0.04, 14], mat: "padRed", collide: false, shadow: false });

// ── Cover: few, big shapes (turned half way round for the other side) ──
const pair = (...b: BoxDef[]) => {
  for (const x of b) add(x, rotate180(x));
};
// A villa with a terracotta roof and a teal shutter, along the north wall (and its twin on the south).
pair(
  solid([-6.5, 2.1, -11.2], [8, 4.2, 5], "plaster"),
  solid([-6.5, 4.4, -11.2], [8.6, 0.4, 5.6], "roofTile"),
  { pos: [-6.5, 1.5, -8.64], size: [2.4, 1.3, 0.1], mat: "paintBlue", collide: false, shadow: true },
);
// A hedged planter bed in the open courtyard (and its twin).
pair(solid([-9, 0.45, 6.2], [6, 0.9, 2.2], "stucco"), solid([-9, 1.2, 6.2], [5.6, 0.6, 1.8], "hedge"));
// A pillar either side of the middle.
pair(solid([-5, 1.8, -1.8], [0.9, 3.6, 0.9], "cream"));
// Crates by one spawn corner on each side.
pair(solid([-17.6, 0.65, -11], [1.3, 1.3, 1.3], "woodCrate"), solid([-17.6, 1.95, -11], [1.3, 1.3, 1.3], "woodCrate"));

// ── The middle: a raised planter with a hedge ─────────────────────────
add(block(0, 0, [3.6, 0.9, 3.6], "stucco"), block(0, 0, [3.2, 0.6, 3.2], "hedge", 0.9));

// ── Floor markings ────────────────────────────────────────────────────
const lane: DecalDef[] = [decal(-12, -2.5, [2.4, 1.8], "puddle", 0.4)];
decals.push(...lane, ...lane.map(decalRotate180));

// ── Spawns ────────────────────────────────────────────────────────────
const bay = [-8, -6, -3, 0, 3, 6, 8];
const spawns: SpawnDef[] = [
  ...bay.map((z) => ({ pos: { x: -HX + 4.4, y: 0.3, z }, yaw: -Math.PI / 2 })),
  ...bay.map((z) => ({ pos: { x: HX - 4.4, y: 0.3, z }, yaw: Math.PI / 2 })),
  { pos: { x: -11, y: 0.3, z: 0.4 }, yaw: -Math.PI / 2 },
  { pos: { x: 11, y: 0.3, z: -0.4 }, yaw: Math.PI / 2 },
  { pos: { x: -11, y: 0.3, z: 2.4 }, yaw: -Math.PI / 2 },
  { pos: { x: 11, y: 0.3, z: -2.4 }, yaw: Math.PI / 2 },
];

export const TIDE: MapDef = {
  id: "tide",
  name: "TIDE",
  tagline: "Villa courtyard · compact team fights",
  halfSize: 24,
  theme: "wild",
  boxes,
  decals,
  redSide: "east",
  spawns,
  lamps: [],
  sunDir: { x: -0.45, y: 0.8, z: -0.4 },
  showcase: [
    { pos: { x: -20, y: 11, z: 13 }, look: { x: 0, y: 1, z: 0 } },
    { pos: { x: 20, y: 9, z: 11 }, look: { x: 0, y: 1, z: -2 } },
    { pos: { x: 18, y: 8, z: -13 }, look: { x: -2, y: 1, z: 0 } },
    { pos: { x: -18, y: 9, z: -11 }, look: { x: 2, y: 1, z: 2 } },
  ],
};
