import { block, box, cyl, cylMirrorX, decal, decalMirrorX, drum, mirrorX, ramp, wallDecal } from "./builders";
import { SCAN, type BoxDef, type CylinderDef, type DecalDef, type MapDef, type MaterialId, type ScanDef, type SpawnDef, type TreeDef } from "./types";

/**
 * HOMESTEAD — a two-storey farmhouse in a fenced pine clearing.
 *
 *   Team A yard (west) ─ sheds ─ lane ─ ┌──── HOUSE ────┐ ─ lane ─ sheds ─ Team B yard (east)
 *                                       │ hall + 4 rooms │
 *            front garden (cars, hedges, picket fence) to the south
 *            back garden (well, woodpile, beds) to the north
 *
 * The house (28 × 16 m) is the middle of the map: ground-floor rooms joined by
 * 3 m doorways, an upper floor reached by an outside stair on each end (south
 * side) that lands on a porch deck, windows you can shoot and jump through.
 * Mirror-symmetric across X = 0 (Team A west, blue ↔ Team B east, red).
 *
 * Doorways are 2.8–3 m wide and sit on the 2.5 m bot-navigation grid, stairs
 * are 2.4 m ramps with a solid underside, so bots use every room and floor.
 *
 * Look: the same bright, clean, hand-painted family as HARBOR. A lavender paving-slab court (`paving`) with
 * yellow and white painted lines sits in a flat green lawn (`lawn`, `hedge`); the house is cream plaster (`cream`)
 * with team-coloured painted trim and shutters (`paintBlue` west / `paintRed` east), a warm `clay` roof, painted
 * white wood (`whiteWood`) and pale honey planks (`woodPale`); sheds are lavender ribbed panels under a team roof.
 * Only materials, decals and non-colliding dressing differ from the layout: every collider is unchanged.
 */
const EX = 40; // arena half-extent X
const EZ = 30; // arena half-extent Z
const WALL_H = 14;
const HX = 14; // house end walls (centre line)
const HZ = 8; // house front/back walls (centre line)
const T = 0.4; // wall thickness
const F1 = 3.5; // upper floor surface
const F2 = 6.5; // upper floor ceiling (underside of the roof slab)

const boxes: BoxDef[] = [];
const cylinders: CylinderDef[] = [];
const decals: DecalDef[] = [];
const scans: ScanDef[] = [];
const trees: TreeDef[] = [];
const add = (...b: BoxDef[]) => boxes.push(...b);

/** Small deterministic RNG so the dressing is identical on client and server. */
let seed = 0x40e5;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const range = (a: number, b: number) => a + (b - a) * rnd();

/** Non-colliding dressing box. */
const dress = (pos: [number, number, number], size: [number, number, number], mat: MaterialId, shadow = false, yaw = 0): BoxDef => box(pos, size, mat, { collide: false, shadow, yaw });
/** Invisible collider (perimeter walls, hulls of scanned models). */
const hull = (pos: [number, number, number], size: [number, number, number], yaw = 0): BoxDef => ({ ...box(pos, size, "concrete", { yaw }), hidden: true });

// ── Wall builder with door / window openings ─────────────────────────────
interface Opening {
  /** Centre along the wall. */
  c: number;
  w: number;
  /** Height of the opening's bottom above the wall base (0 = doorway). */
  sill?: number;
  /** Height of the opening's top above the wall base. */
  head?: number;
}

const cut = (lo: number, hi: number, y0: number, y1: number, ops: Opening[], make: (a: number, b: number, ya: number, yb: number) => BoxDef): BoxDef[] => {
  const out: BoxDef[] = [];
  let cur = lo;
  for (const o of [...ops].sort((p, q) => p.c - q.c)) {
    const a = o.c - o.w / 2,
      b = o.c + o.w / 2;
    if (a > cur + 1e-6) out.push(make(cur, a, y0, y1));
    const sill = o.sill ?? 0,
      head = o.head ?? 2.4;
    if (sill > 0) out.push(make(a, b, y0, y0 + sill));
    if (y0 + head < y1 - 1e-6) out.push(make(a, b, y0 + head, y1));
    cur = b;
  }
  if (hi > cur + 1e-6) out.push(make(cur, hi, y0, y1));
  return out;
};

/** Door/window trim: two jambs, a head and (windows) a sill, straddling the wall. */
const sideMat = (u: number): MaterialId => (Math.abs(u) < 1 ? "paintRed" : u < 0 ? "paintBlue" : "paintRed");
const trim = (out: BoxDef[], alongX: boolean, fixed: number, o: Opening, y0: number, t: number, tm?: MaterialId) => {
  const mat = tm ?? sideMat(alongX ? o.c : fixed);
  const sill = o.sill ?? 0,
    head = o.head ?? 2.4;
  const at = (u: number, y: number): [number, number, number] => (alongX ? [u, y, fixed] : [fixed, y, u]);
  const size = (l: number, h: number): [number, number, number] => (alongX ? [l, h, t + 0.1] : [t + 0.1, h, l]);
  for (const s of [-1, 1]) out.push(dress(at(o.c + s * (o.w / 2 + 0.05), y0 + (sill + head) / 2), size(0.1, head - sill), mat, true));
  out.push(dress(at(o.c, y0 + head + 0.06), size(o.w + 0.3, 0.12), mat, true));
  if (sill > 0) out.push(dress(at(o.c, y0 + sill - 0.04), size(o.w + 0.3, 0.08), mat, true));
};

/** Wall running along X at depth `z`, from x0 to x1. */
const wallX = (out: BoxDef[], z: number, x0: number, x1: number, y0: number, y1: number, mat: MaterialId, ops: Opening[] = [], t = T, frames = true, tm?: MaterialId) => {
  out.push(...cut(x0, x1, y0, y1, ops, (a, b, ya, yb) => box([(a + b) / 2, (ya + yb) / 2, z], [b - a, yb - ya, t], mat)));
  if (frames) for (const o of ops) trim(out, true, z, o, y0, t, tm);
};
/** Wall running along Z at `x`, from z0 to z1. */
const wallZ = (out: BoxDef[], x: number, z0: number, z1: number, y0: number, y1: number, mat: MaterialId, ops: Opening[] = [], t = T, frames = true, tm?: MaterialId) => {
  out.push(...cut(z0, z1, y0, y1, ops, (a, b, ya, yb) => box([x, (ya + yb) / 2, (a + b) / 2], [t, yb - ya, b - a], mat)));
  if (frames) for (const o of ops) trim(out, false, x, o, y0, t, tm);
};
/** Painted shutters beside the windows of an exterior wall (visual only), on the outward face; team colour by side. */
const shutters = (out: BoxDef[], alongX: boolean, fixed: number, ops: Opening[], y0: number, t: number) => {
  const off = Math.sign(fixed) * (t / 2 + 0.04);
  for (const o of ops) {
    const sill = o.sill ?? 0,
      head = o.head ?? 2.4,
      h = head - sill;
    if (!sill) continue;
    for (const s of [-1, 1]) {
      const u = o.c + s * (o.w / 2 + 0.3);
      const mat = sideMat(alongX ? u : fixed);
      out.push(dress(alongX ? [u, y0 + sill + h / 2, fixed + off] : [fixed + off, y0 + sill + h / 2, u], alongX ? [0.5, h, 0.08] : [0.08, h, 0.5], mat));
    }
  }
};

// ── Ground, perimeter, rock walls and pines ───────────────────────────────
add(box([0, -0.5, 0], [260, 1, 260], "lawn", { shadow: false }));
// Paving-slab court inside the fence line (visual only; the lawn collider is the ground).
add(dress([0, 0.01, 0], [2 * EX, 0.02, 2 * (EZ - 6)], "paving"));
{
  const wx = 2 * EX + 8,
    wz = 2 * EZ + 8;
  add(hull([0, WALL_H / 2, -EZ - 1], [wx, WALL_H, 2]), hull([0, WALL_H / 2, EZ + 1], [wx, WALL_H, 2]));
  add(hull([-EX - 1, WALL_H / 2, 0], [2, WALL_H, wz]), hull([EX + 1, WALL_H / 2, 0], [2, WALL_H, wz]));

  // Stacked-granite walls (front row + taller back row) on all four sides, open face inward.
  const edges = [
    { pos: (u: number, out: number): [number, number] => [u, -EZ - out], yaw: 0, len: EX },
    { pos: (u: number, out: number): [number, number] => [u, EZ + out], yaw: Math.PI, len: EX },
    { pos: (u: number, out: number): [number, number] => [-EX - out, u], yaw: Math.PI / 2, len: EZ },
    { pos: (u: number, out: number): [number, number] => [EX + out, u], yaw: -Math.PI / 2, len: EZ },
  ];
  for (const e of edges) {
    for (const [row, wMin, wMax, hMul, depthMul, base, treeP] of [
      [0, 11, 14, 0.8, 0.55, 1.4, 0.55],
      [1, 16, 21, 0.85, 0.55, 7.5, 0.7],
    ] as const) {
      let u = -e.len - 8;
      while (u < e.len + 8) {
        const w = range(wMin, wMax);
        const h = w * range(hMul - 0.08, hMul + 0.1);
        const depth = w * depthMul;
        const [x, z] = e.pos(u + w / 2, base + depth / 2);
        scans.push({ model: SCAN.cliff, pos: [x, row ? -0.6 : -0.4, z], size: [w, h, depth], yaw: e.yaw + range(-0.15, 0.15), shadow: false });
        if (rnd() < treeP) {
          const [tx, tz] = e.pos(u + w / 2 + range(-1, 1), base + depth * 0.72);
          trees.push({ pos: [tx, h * 0.72, tz], height: range(row ? 9 : 7, row ? 14 : 11) });
        }
        u += w * 0.88;
      }
    }
    // Loose boulders at the foot of the walls.
    for (let i = 0; i < 9; i++) {
      const [x, z] = e.pos(-e.len + (i + 0.5) * ((2 * e.len) / 9) + range(-1.5, 1.5), 0.7);
      const k = range(0.8, 1.25);
      const model = i % 2 ? SCAN.boulderA : SCAN.boulderB;
      const size: [number, number, number] = model === SCAN.boulderA ? [2.5 * k, 1.9 * k, 2.5 * k] : [2.4 * k, 1.5 * k, 3.0 * k];
      scans.push({ model, pos: [x, -0.2, z], size, yaw: rnd() * 6.28, shadow: false });
    }
  }
  // Pine forest on the slopes behind the walls.
  for (let i = 0; i < 220; i++) {
    const a = rnd() * Math.PI * 2;
    const out = 14 + rnd() * rnd() * 70;
    trees.push({ pos: [Math.cos(a) * (EX + out) * 1.0, 2 + out * 0.12, Math.sin(a) * (EZ + out * 1.1)], height: range(12, 20) + out * 0.08 });
  }
}

// ── The house ─────────────────────────────────────────────────────────────
const ZE = HZ - T / 2 + 0.2; // interior walls stop just inside the front/back walls
{
  const out = boxes;
  // Ground-floor exterior walls.
  const frontLow: Opening[] = [
    { c: 0, w: 3, head: 2.6 },
    ...[-12, -8, 8, 12].map((c): Opening => ({ c, w: Math.abs(c) === 8 ? 2 : 1.6, sill: 1.0, head: 2.3 })),
  ];
  const frontUp: Opening[] = [-12, -8, -2.2, 2.2, 8, 12].map((c): Opening => ({ c, w: Math.abs(c) === 8 ? 2.4 : 1.6, sill: 1.0, head: 2.3 }));
  for (const z of [-HZ, HZ]) {
    wallX(out, z, -HX - T / 2, HX + T / 2, 0, F1, "cream", frontLow);
    wallX(out, z, -HX - T / 2, HX + T / 2, F1, F2, "cream", frontUp);
    shutters(out, true, z, frontLow, 0, T);
    shutters(out, true, z, frontUp, F1, T);
  }
  const endLow: Opening[] = [-4, 4].map((c): Opening => ({ c, w: 3, head: 2.5 }));
  const endUp: Opening[] = [
    { c: 5, w: 3, head: 2.5 },
    { c: 0, w: 1.6, sill: 1.0, head: 2.3 },
    { c: -5.5, w: 1.6, sill: 1.0, head: 2.3 },
  ];
  for (const x of [-HX, HX]) {
    wallZ(out, x, -ZE, ZE, 0, F1, "cream", endLow);
    wallZ(out, x, -ZE, ZE, F1, F2, "cream", endUp);
    shutters(out, false, x, endUp, F1, T);
  }
  // Hall walls and room partitions.
  for (const s of [-1, 1]) {
    wallZ(out, s * 4, -ZE, ZE, 0, F1, "cream", [-4, 4].map((c): Opening => ({ c, w: 3, head: 2.5 })));
    wallZ(out, s * 4, -ZE, ZE, F1, F2, "cream", [{ c: 0, w: 3, head: 2.5 }]);
    const x0 = s < 0 ? -HX + T / 2 : 4 + T / 2,
      x1 = s < 0 ? -4 - T / 2 : HX - T / 2;
    wallX(out, 0, x0, x1, 0, F1, "cream", [{ c: s * 9, w: 3, head: 2.5 }]);
  }

  // Floors: slab (collider) + plank dressing; flat roof slab = ceiling of the upper floor.
  add(box([0, F1 - 0.15, 0], [2 * HX, 0.3, 2 * ZE], "cream"));
  add(dress([0, F1 + 0.012, 0], [2 * HX - 0.4, 0.024, 2 * ZE - 0.4], "woodPale"));
  add(dress([0, 0.02, 0], [2 * HX - 0.4, 0.04, 2 * ZE - 0.4], "woodPale"));
  add(box([0, F2 + 0.15, 0], [2 * HX + 0.6, 0.3, 2 * HZ + 0.8], "cream"));

  // Brick plinth and eave line around the outside.
  for (const z of [-HZ, HZ]) add(dress([0, 0.4, z + Math.sign(z) * 0.22], [2 * HX + 0.8, 0.8, 0.06], "ribbed", true));
  for (const x of [-HX, HX]) add(dress([x + Math.sign(x) * 0.22, 0.4, 0], [0.06, 0.8, 2 * HZ + 0.4], "ribbed", true));
  for (const z of [-HZ, HZ]) add(dress([0, F1 + 0.02, z + Math.sign(z) * 0.2], [2 * HX + 0.8, 0.14, 0.12], "whiteWood", true));

  // Pitched roof: two tiles panels, a ridge cap and stepped gable ends.
  const RUN = HZ + 1.1,
    RISE = 3.2,
    EAVE = F2 + 0.3,
    th = Math.atan2(RISE, RUN);
  const len = Math.hypot(RUN, RISE) + 0.25;
  for (const s of [-1, 1]) {
    const q: [number, number, number, number] = [s * Math.sin(th / 2), 0, 0, Math.cos(th / 2)];
    add({ ...dress([0, EAVE + RISE / 2 + 0.05, (s * RUN) / 2], [2 * HX + 1.6, 0.2, len], "clay", true), rot: q });
  }
  add(dress([0, EAVE + RISE + 0.08, 0], [2 * HX + 1.7, 0.22, 0.6], "clay", true));
  const layers = 14,
    lh = RISE / layers;
  for (const x of [-HX, HX])
    for (let i = 0; i < layers; i++) {
      const top = EAVE + lh * (i + 1);
      const half = Math.min(HZ + 0.2, RUN * (1 - (top - EAVE + 0.2) / RISE) - 0.05);
      if (half > 0.1) add(dress([x, EAVE - 0.05 + lh * i + lh / 2, 0], [T + 0.1, lh + 0.02, half * 2], "cream", true));
    }
  // Chimneys.
  for (const x of [-10, 10]) {
    add(dress([x, F2 + 3.4, -2.4], [1.3, 6.4, 1.3], "paintRed", true));
    add(dress([x, F2 + 6.65, -2.4], [1.6, 0.25, 1.6], "stucco", true));
  }
  // Porch canopy on posts over the front door.
  add(dress([0, 3.3, HZ + 1.5], [4.6, 0.22, 3.0], "whiteWood", true));
  add(dress([0, 3.6, HZ + 1.5], [4.8, 0.16, 3.2], "clay", true));
  for (const s of [-1, 1]) cylinders.push(cyl([s * 2.05, 0, HZ + 2.7], [s * 2.05, 3.25, HZ + 2.7], 0.14, "whiteWood"));
  add(dress([0, 0.08, HZ + 1.6], [3.4, 0.16, 2.4], "stucco"));
  // Lamps: emissive strips under each ceiling.
  for (const [x, z, y] of [
    [0, 0, 3.12],
    [-9, 4, 3.12],
    [9, 4, 3.12],
    [-9, -4, 3.12],
    [9, -4, 3.12],
    [0, 0, 6.42],
    [-9, 0, 6.42],
    [9, 0, 6.42],
  ] as const)
    add(dress([x, y, z], [1.4, 0.06, 0.25], "glowOrange"));
}

// ── Furniture (house interior) ────────────────────────────────────────────
for (const s of [-1, 1]) {
  const pad: MaterialId = s < 0 ? "padBlue" : "padRed";
  // Ground floor, front room (living): sofa, low table, bookshelf, rug.
  add(block(s * 10.8, 7.0, [3.2, 0.9, 1.0], pad));
  add(block(s * 8.2, 3.4, [1.9, 0.75, 1.0], "whiteWood"));
  add(block(s * 13.55, 1.3, [0.5, 2.0, 1.4], "ribbed"));
  add(dress([s * 9, 0.05, 4], [5, 0.02, 4], pad));
  // Back room (kitchen): counter along the north wall, island, fridge.
  add(block(s * 9.4, -7.3, [5.4, 0.95, 0.8], "stucco"));
  add(block(s * 9, -3.2, [2.4, 0.95, 1.0], "stucco"));
  add(block(s * 13.35, -7.2, [0.9, 1.9, 0.9], "ribbed"));
  // Hall (ground): a long table down the middle and a coat rack by the front door.
  add(block(0, -0.6, [1.2, 0.9, 4.2], "whiteWood"));
  add(block(s * 3.4, 6.8, [0.5, 1.9, 0.9], "ribbed"));
  // Upper floor rooms: bed, wardrobe, desk.
  add(block(s * 11.4, -5.6, [2.0, 0.7, 2.4], pad, F1));
  add(block(s * 13.5, -2.4, [0.8, 2.2, 2.4], "ribbed", F1));
  add(block(s * 8, 6.6, [2.4, 0.85, 0.9], "whiteWood", F1));
  add(block(s * 8.4, -2.4, [0.6, 1.0, 3.0], "whiteWood", F1));
  // Upper hall: sofa pair and a bookcase wall.
  add(block(s * 1.9, -6.8, [3.0, 0.9, 1.0], pad, F1));
  add(block(s * 3.45, 4.2, [0.7, 2.0, 2.4], "ribbed", F1));
}
add(block(0, 0, [1.6, 0.9, 1.6], "whiteWood", F1));

// ── Outside, west half (mirrored for Team B with swapped colours) ─────────
const half: BoxDef[] = [];
const halfCyl: CylinderDef[] = [];
const halfDecals: DecalDef[] = [];
const hadd = (...b: BoxDef[]) => half.push(...b);

/** Scanned wooden crate with a hidden box collider. */
const crate = (x: number, z: number, yaw: number, k = 1, y = 0) => {
  const long = Math.abs(Math.round(x * 3.7 + z * 1.3)) % 2 === 1;
  const size: [number, number, number] = long ? [1.15 * k, 1.2 * k, 1.5 * k] : [1.2 * k, 1.25 * k, 1.15 * k];
  scans.push({ model: long ? SCAN.crateLong : SCAN.crate, pos: [x, y, z], size, yaw });
  hadd(hull([x, y + size[1] / 2, z], [size[0] * 0.97, size[1], size[2] * 0.97], yaw));
};
const crateH = (k = 1) => 1.2 * k;
/** Scanned 200 L drum, mirrored through `halfScan`. */
const drums = (list: [number, number, "blue" | "red"][]) => {
  for (const [x, z, kind] of list) {
    scans.push({ model: kind === "blue" ? SCAN.drumBlue : SCAN.drumRed, pos: [x, 0, z], size: [0.6, 0.9, 0.6], yaw: (x * 7.3 + z * 3.1) % 6.28 });
    halfCyl.push({ ...drum(x, z, "drumBlue"), hidden: true });
  }
};
/** Outside scans placed on the west half also appear on the east half. */
const mirroredScans: ScanDef[] = [];

// Outside stair on the south end: ramp up to the porch deck at the upper door.
{
  const x = -15.7,
    z0 = 18.5,
    z1 = 7.6;
  hadd(ramp([x, 0, z0], [x, F1, z1], 2.4, "woodPale", 0.6));
  // Solid underside (stepped), so nobody can crawl under the stair.
  const run = z0 - z1,
    slope = F1 / run;
  for (let d = 1; d < run - 0.2; d += 1) {
    const d1 = Math.min(d + 1, run - 0.1);
    const h = slope * d - 0.68;
    if (h < 0.2) continue;
    hadd(box([x, h / 2, z0 - (d + d1) / 2], [2.3, h, d1 - d], "cream"));
  }
  // Handrail (visual) along the open west side and the deck.
  hadd({ ...ramp([x - 1.1, 1.05, z0], [x - 1.1, F1 + 1.05, z1], 0.08, "whiteWood", 0.08), collide: false, shadow: false });
  // Deck at the upper door.
  hadd(box([-15.8, F1 - 0.15, 5], [3.2, 0.3, 5.2], "woodPale"));
  hadd(box([-17.3, F1 + 0.475, 5], [0.16, 0.95, 5.2], "whiteWood"));
  hadd(box([-15.8, F1 + 0.475, 2.5], [3.0, 0.95, 0.16], "whiteWood"));
  for (const zz of [2.5, 7.5]) halfCyl.push(cyl([-17.2, 0, zz], [-17.2, F1 - 0.3, zz], 0.13, "whiteWood"));
  hadd(dress([-15.8, 0.05, 4], [3, 0.1, 4.2], "stucco"));
}

// Sheds (hollow wooden huts with a door facing the lane), one north and one south.
const shed = (x0: number, x1: number, z0: number, z1: number, doorOnZ0: boolean) => {
  const H = 3.0,
    t = 0.3;
  const door: Opening[] = [{ c: (x0 + x1) / 2, w: 2.8, head: 2.4 }];
  wallX(half, z0, x0, x1, 0, H, "ribbed", doorOnZ0 ? door : [], t, doorOnZ0, "whiteWood");
  wallX(half, z1, x0, x1, 0, H, "ribbed", doorOnZ0 ? [] : door, t, !doorOnZ0, "whiteWood");
  wallZ(half, x0, z0 + t / 2, z1 - t / 2, 0, H, "ribbed", [], t);
  wallZ(half, x1, z0 + t / 2, z1 - t / 2, 0, H, "ribbed", [{ c: (z0 + z1) / 2, w: 1.6, sill: 1.0, head: 2.2 }], t, true, "whiteWood");
  hadd(box([(x0 + x1) / 2, H + 0.1, (z0 + z1) / 2], [x1 - x0 + 0.7, 0.2, z1 - z0 + 0.7], "paintBlue"));
  hadd(dress([(x0 + x1) / 2, H + 0.3, (z0 + z1) / 2], [x1 - x0 + 0.8, 0.12, z1 - z0 + 0.8], "whiteWood", true));
  hadd(dress([(x0 + x1) / 2, H - 0.12, (z0 + z1) / 2], [1.2, 0.06, 0.25], "glowOrange"));
};
shed(-31, -24, -21, -15, false); // north shed: door on the south face
shed(-31, -24, 15, 21, true); // south shed: door on the north face
// Shed contents.
crate(-29.6, -19.6, 0.2);
crate(-29.4, -18.3, -0.1, 0.85);
drums([[-25.2, -19.8, "blue"], [-25.6, -19.3, "red"]]);
crate(-29.6, 19.7, -0.2);
crate(-26.4, 19.5, 0.3);
crate(-26.4, 19.5, 0.1, 0.85, crateH());
drums([[-29.4, 16.4, "red"]]);

// Front garden (south): picket fence with gates, hedges along the path, parked car, benches.
const fence = (x0: number, x1: number, z: number) => {
  hadd(box([(x0 + x1) / 2, 0.52, z], [x1 - x0, 1.04, 0.14], "whiteWood"));
  for (let x = x0 + 0.2; x < x1; x += 1.6) hadd(dress([x, 0.55, z], [0.16, 1.1, 0.2], "whiteWood", true));
};
for (const [a, b] of [[-39.6, -30], [-26, -17.5], [-13, -4]] as const) {
  fence(a, b, 24);
  fence(a, b, -24);
}
hadd(block(-5, 13, [5, 1.2, 1.0], "hedge"), block(-5, 20, [5, 1.2, 1.0], "hedge"));
hadd(block(-11, 12, [0.6, 1.2, 4], "stucco"));
// Parked car (body + cabin + wheels).
{
  const x = -9.5,
    z = 17,
    yaw = 0.12;
  hadd(box([x, 0.65, z], [4.4, 0.7, 1.9], "paintBlue", { yaw }));
  hadd(box([x - 0.2 * Math.cos(yaw), 1.2, z + 0.2 * Math.sin(yaw)], [2.4, 0.5, 1.7], "paintBlue", { yaw }));
  hadd(dress([x - 0.2 * Math.cos(yaw), 1.22, z + 0.2 * Math.sin(yaw)], [2.46, 0.3, 1.74], "trim", false, yaw));
  for (const [ox, oz] of [[-1.4, -0.95], [1.4, -0.95], [-1.4, 0.95], [1.4, 0.95]] as const)
    hadd(dress([x + ox * Math.cos(yaw) + oz * Math.sin(yaw), 0.32, z - ox * Math.sin(yaw) + oz * Math.cos(yaw)], [0.7, 0.64, 0.24], "rubber", false, yaw));
}
// Garden wall pieces (stone) on the lane side and wood stacks beside the house.
hadd(block(-19, 10.5, [0.5, 1.1, 5.5], "stucco"), block(-19, -10.5, [0.5, 1.1, 5.5], "stucco"));
hadd(block(-22, 14, [2.6, 1.3, 1.1], "woodPale"));
crate(-22.2, 6.6, 0.3);
crate(-22.2, -6.4, -0.3);
drums([[-21.0, 7.4, "blue"], [-21.6, 7.9, "red"]]);

// Back garden (north): well, wood pile, planting beds, hedges.
halfCyl.push(cyl([-9, 0, -16], [-9, 1.0, -16], 0.95, "ribbed"), cyl([-9, 1.0, -16], [-9, 1.12, -16], 1.05, "stucco", { collide: false }));
hadd(dress([-9, 0.5, -16], [2.5, 0.04, 2.5], "dirt"));
hadd(block(-17.5, -14.5, [3.2, 1.3, 1.2], "woodPale", 0, { yaw: 0.12 }));
hadd(block(-5, -13, [5, 1.2, 1.0], "hedge"), block(-5, -20, [5, 1.2, 1.0], "hedge"));
hadd(block(-11, -12, [0.6, 1.2, 4], "stucco"));
for (const z of [-19, -21.5, -26.5]) hadd(dress([-17, 0.09, z], [7, 0.18, 1.2], "hedge"));
crate(-19.3, -20.4, 0.15);
drums([[-13.4, -21.2, "blue"]]);

// Team yard: pad, a low wall behind it and cover in front.
hadd(dress([-35, 0.03, 0], [8, 0.02, 16], "padBlue"));
hadd(block(-39.2, 0, [1.0, 1.1, 8], "paintBlue"));
crate(-30, -9.2, 0.1);
crate(-30, 9.2, -0.15);
crate(-30.2, 10.3, 0.1, 0.85);
drums([[-32.4, 4.6, "blue"], [-32.9, 5.1, "blue"], [-32.4, -4.8, "red"]]);
hadd(block(-27, 0, [0.5, 1.1, 6], "paintBlue"));

// Lawn patches (raised a hair above the slabs) around the hedges, the well and the beds.
hadd(dress([-5, 0.035, 16.5], [6, 0.03, 11], "lawn"), dress([-8, 0.035, -17.5], [12, 0.03, 12], "lawn"));

// Painted ground marks: yellow boundary lines, white bays, arrows and drains over the slabs; a few cracks.
const YELLOW = 0xe3b323,
  WHITE = 0xf1eee8;
/** White rounded bay outline. */
const bay = (cx: number, cz: number, w: number, d: number, y = 0.02) => {
  const lw = 0.14;
  halfDecals.push(decal(cx, cz - d / 2, [lw, w], "line", Math.PI / 2, y, WHITE), decal(cx, cz + d / 2, [lw, w], "line", Math.PI / 2, y, WHITE));
  halfDecals.push(decal(cx - w / 2, cz, [lw, d], "line", 0, y, WHITE), decal(cx + w / 2, cz, [lw, d], "line", 0, y, WHITE));
};
halfDecals.push(
  // Team yard boundary.
  decal(-29.6, 0, [0.16, 21.2], "line", 0, 0.02, YELLOW),
  decal(-34.8, -10.5, [0.16, 10.4], "line", Math.PI / 2, 0.02, YELLOW),
  decal(-34.8, 10.5, [0.16, 10.4], "line", Math.PI / 2, 0.02, YELLOW),
  decal(-37, -4, [1.0, 1.7], "arrow", Math.PI / 2, 0.04, WHITE),
  decal(-37, 4, [1.0, 1.7], "arrow", Math.PI / 2, 0.04, WHITE),
  // Path guides from the middle gate to the house, front and back.
  decal(-1.7, 17.2, [0.16, 12.8], "line", 0, 0.02, YELLOW),
  decal(-1.7, -17.2, [0.16, 12.8], "line", 0, 0.02, YELLOW),
  decal(-0.8, 15, [0.9, 1.5], "arrow", Math.PI, 0.02, WHITE),
  // Drains at the gates and a manhole by the well and one in the lane.
  decal(-15.25, 22.9, [4.4, 1.0], "drain", 0),
  decal(-28, 22.9, [3.6, 1.0], "drain", 0),
  decal(-15.25, -22.9, [4.4, 1.0], "drain", 0),
  decal(-28, -22.9, [3.6, 1.0], "drain", 0),
  decal(-22, 0, [0.8, 0.8], "manhole", 0.3),
  decal(-9, -12.6, [0.8, 0.8], "manhole", 0.1),
  // Cracks and tyre marks.
  decal(-8, 14.6, [0.7, 6], "tyre", 0.08),
  decal(-14, 3, [3.0, 3.0], "crack", 0.5),
  decal(-33, -10, [3.0, 3.0], "crack", 2.1),
  decal(-25, 11, [3.0, 3.0], "crack", 1.2),
  decal(-20, -19, [3.0, 3.0], "crack", 0.2),
  decal(-33, 19, [3.0, 3.0], "crack", 2.6),
);
bay(-9.5, 17, 5.6, 3.0);

const forB = (b: BoxDef): BoxDef => {
  const swap: Partial<Record<MaterialId, MaterialId>> = { padBlue: "padRed", paintBlue: "paintRed" };
  const m = mirrorX(b);
  return { ...m, mat: swap[m.mat] ?? m.mat };
};
add(...half, ...half.map(forB));
cylinders.push(...halfCyl, ...halfCyl.map(cylMirrorX));
decals.push(...halfDecals, ...halfDecals.map(decalMirrorX));
// Mirror the outside scans (crates, drums) placed so far; cliffs/boulders (placed before) stay as they are.
{
  const outside = scans.filter((s) => s.model === SCAN.crate || s.model === SCAN.crateLong || s.model === SCAN.drumBlue || s.model === SCAN.drumRed);
  for (const s of outside) mirroredScans.push({ ...s, pos: [-s.pos[0], s.pos[1], s.pos[2]], yaw: -s.yaw });
  scans.push(...mirroredScans);
}

// Painted house stencils between the upper windows (team side tints them).
decals.push(wallDecal([-5, 5.0, HZ + 0.22], [2.2, 1.1], 0, "stencilA"), wallDecal([5, 5.0, HZ + 0.22], [2.2, 1.1], 0, "stencilB"));
decals.push(wallDecal([-5, 5.0, -HZ - 0.22], [2.2, 1.1], Math.PI, "stencilA"), wallDecal([5, 5.0, -HZ - 0.22], [2.2, 1.1], Math.PI, "stencilB"));

// ── Spawns ────────────────────────────────────────────────────────────────
const spawnPoints: [number, number, number][] = [
  // Team A yard (west) / Team B yard (east).
  [-37, 0, -6], [-37, 0, 6], [-34, 0, -2.5], [-34, 0, 2.5], [-32.5, 0, 9],
  [37, 0, 6], [37, 0, -6], [34, 0, 2.5], [34, 0, -2.5], [32.5, 0, -9],
  // Lanes, gardens and rooms (free-for-all and late respawns).
  [-20, 0, 18], [20, 0, -18], [-20, 0, -18], [20, 0, 18],
  [0, 0, 20], [0, 0, -20],
  [-11, 0, 3.4], [11, 0, -3.4],
];
const spawns: SpawnDef[] = spawnPoints.map(([x, y, z]) => ({ pos: { x, y, z }, yaw: Math.atan2(x, z) }));

export const HOMESTEAD: MapDef = {
  id: "homestead",
  name: "HOMESTEAD",
  tagline: "Farmhouse in the pines · Rooms, stairs and yards",
  halfSize: 40.8,
  boxes,
  cylinders,
  decals,
  scans,
  trees,
  theme: "wild",
  redSide: "east",
  spawns,
  lamps: [],
  sunDir: { x: -0.45, y: 0.66, z: 0.6 },
  showcase: [
    { pos: { x: -30, y: 12, z: 27 }, look: { x: 0, y: 3, z: 0 } },
    { pos: { x: 30, y: 9, z: -24 }, look: { x: -2, y: 2, z: 2 } },
    { pos: { x: 0, y: 15, z: 27 }, look: { x: 0, y: 3, z: -2 } },
    { pos: { x: -34, y: 6, z: -12 }, look: { x: 2, y: 3, z: 4 } },
  ],
};
