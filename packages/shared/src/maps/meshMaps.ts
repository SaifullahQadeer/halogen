import { ARENA_MESH } from "./mesh/arena";
import { INDUSTRIAL_MESH } from "./mesh/industrial";
import { WAREHOUSE_MESH } from "./mesh/warehouse";
import type { BoxDef, MapDef, SpawnDef } from "./types";

/**
 * Maps made from 3D models (collision from the model's own triangles, see scripts/build-mesh-maps.py).
 * Models by Riyan (@Riyan.Afridi), Sketchfab, CC BY 4.0. Blue spawns west, red east.
 */
const planBoxes = (plan: readonly (readonly [number, number, number, number, number])[]): BoxDef[] =>
  plan.map(([x, z, w, d, top]) => ({ pos: [x, top / 2, z], size: [w, top, d], mat: "concrete", plan: true, hidden: true }));

/**
 * Team spawns at both ends (blue west, red east), each with open view toward the middle (tests check floor,
 * room and view), plus a few off the middle for free-for-all.
 */
const spawns = (west: [number, number][], east: [number, number][], mid: [number, number][]): SpawnDef[] => [
  ...west.map(([x, z]) => ({ pos: { x, y: 0.3, z }, yaw: -Math.PI / 2 })),
  ...east.map(([x, z]) => ({ pos: { x, y: 0.3, z }, yaw: Math.PI / 2 })),
  ...mid.map(([x, z]) => ({ pos: { x, y: 0.3, z }, yaw: x < 0 ? -Math.PI / 2 : Math.PI / 2 })),
];

/**
 * The boundary around a mesh map: nobody can climb or jump over the model's outer walls (they could, from
 * the containers) or see past them. A plain wall stands inside the model wall's thickness from the floor to
 * WALL_TOP (hidden by the model wall where that one covers it), and an unseen collider runs from the floor to
 * far above. `x` / `z` are the inner faces of the model's walls. The tall wall casts no shadow.
 */
const WALL_TOP = 14;
const boundary = (x: number, z: number): BoxDef[] => {
  const out: BoxDef[] = [];
  for (const s of [-1, 1]) {
    out.push({ pos: [s * (x + 0.6), WALL_TOP / 2, 0], size: [0.4, WALL_TOP, 2 * z + 1.6], mat: "concrete", shadow: false, collide: false });
    out.push({ pos: [0, WALL_TOP / 2, s * (z + 0.6)], size: [2 * x + 1.6, WALL_TOP, 0.4], mat: "concrete", shadow: false, collide: false });
    out.push({ pos: [s * (x + 0.45), 20, 0], size: [1, 42, 2 * z + 2], mat: "concrete", hidden: true });
    out.push({ pos: [0, 20, s * (z + 0.45)], size: [2 * x + 2, 42, 1], mat: "concrete", hidden: true });
  }
  return out;
};

const common = {
  redSide: "east" as const,
  lamps: [],
  sunDir: { x: -0.5, y: 0.75, z: -0.43 },
  showcase: [
    { pos: { x: -34, y: 20, z: 30 }, look: { x: 0, y: 1, z: 0 } },
    { pos: { x: 34, y: 16, z: 24 }, look: { x: 0, y: 2, z: -4 } },
    { pos: { x: 28, y: 14, z: -30 }, look: { x: -4, y: 2, z: 0 } },
    { pos: { x: -30, y: 18, z: -24 }, look: { x: 4, y: 2, z: 4 } },
  ],
};

export const ARENA: MapDef = {
  id: "arena",
  name: "ARENA",
  tagline: "Tight lanes around a raised middle",
  halfSize: ARENA_MESH.extent,
  boxes: [...planBoxes(ARENA_MESH.plan), ...boundary(40, 32)],
  mesh: { positions: ARENA_MESH.positions, indices: ARENA_MESH.indices },
  model: "models/maps/map1.gltf",
  spawns: spawns(
    [[-38, -18], [-38, -11], [-38, -4], [-38, 4], [-38, 11], [-38, 18]],
    [[38, -18], [38, -11], [38, -4], [38, 4], [38, 11], [38, 18]],
    [[-14, -27], [14, 27], [-14, 27], [14, -27]],
  ),
  ...common,
};

export const WAREHOUSE: MapDef = {
  id: "warehouse",
  name: "WAREHOUSE",
  tagline: "Brick warehouses, containers and streets",
  halfSize: WAREHOUSE_MESH.extent,
  boxes: [...planBoxes(WAREHOUSE_MESH.plan), ...boundary(30, 40)],
  mesh: { positions: WAREHOUSE_MESH.positions, indices: WAREHOUSE_MESH.indices },
  model: "models/maps/map2.glb",
  spawns: spawns(
    [[-29, -18], [-23, -11], [-29, -4], [-29, 4], [-29, 11], [-29, 18]],
    [[29, -18], [29, -11], [29, -4], [29, 4], [23, 11], [29, 18]],
    [[-10, -36], [10, 36], [-10, 36], [10, -36]],
  ),
  ...common,
};

/**
 * INDUSTRIAL ZONE: the main street of "Low Poly Industrial Zone" by novikto (Sketchfab, CC BY 4.0): hangars on one
 * side, small buildings on the other, a long open street between them. Cut out of the bigger model (see
 * scripts/build-mesh-maps.py); only invisible walls close the street, so the rest of the compound is scenery.
 */
const INDUSTRIAL_X = 31;
const INDUSTRIAL_Z = 28;
export const INDUSTRIAL: MapDef = {
  id: "industrial",
  name: "INDUSTRIAL ZONE",
  tagline: "Hangars, workshops and a long street",
  halfSize: 33,
  theme: "wild",
  boxes: [
    ...planBoxes(INDUSTRIAL_MESH.plan.filter(([x, z]) => Math.abs(x) < INDUSTRIAL_X + 1 && Math.abs(z) < INDUSTRIAL_Z + 2)),
    ...boundary(INDUSTRIAL_X, INDUSTRIAL_Z).filter((b) => b.hidden),
  ],
  mesh: { positions: INDUSTRIAL_MESH.positions, indices: INDUSTRIAL_MESH.indices },
  model: "models/maps/map3.glb",
  modelOffset: [31, -0.85, -30],
  spawns: spawns(
    [[-27, -14], [-27, -11], [-27, -8], [-27, -5], [-27, -2], [-27, 1]],
    [[27, -14], [27, -11], [27, -8], [27, -5], [27, -2], [27, 1]],
    [[-6, -8], [6, 2], [-6, 2], [6, -8]],
  ),
  ...common,
};
