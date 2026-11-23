import { block, box, cyl, cylMirrorX, decal, decalMirrorX, drum, mirrorX, ramp, wallDecal } from "./builders";
import { SCAN, type BoxDef, type CylinderDef, type DecalDef, type MapDef, type MaterialId, type ScanDef, type SpawnDef } from "./types";

/**
 * HARBOR — a shipping-port plaza in bright daylight.
 *
 *   ┌────────────────── asphalt road (trucks, gate booth) ──────────────────┐
 *   │ Team A yard │ blue warehouse │ ·· central container stack ·· │ warehouse │ Team B yard │
 *   │ (west)      │ + roll-up doors│  striped office · bays · lane  │  (mirror) │   (east)    │
 *   │             │ loading deck   │  carrier trucks · tank         │   deck    │             │
 *   └────────────────── container lane (stacks, pipes, drums) ───────────────┘
 *
 * 84 × 60 m, mirror-symmetric across X = 0 (Team A west, blue ↔ Team B east, red). The middle is a stack of
 * three containers with a machinery unit on top; each half has a hollow warehouse (walk-through bays along
 * both axes, roll-up door row, light well in the roof) and a loading deck on a low building reached by an
 * outside stair (2.4 m ramp, solid underside). Painted bays, yellow boundary lines and drain strips guide
 * movement across big pale paving slabs (new materials `paving`, `asphalt`, `paintBlue`, `paintRed`, `stucco`,
 * `ribbed`; it also uses `grass`, `plaster` and `roofTile`, which Homestead shares).
 *
 * Bot navigation: halfSize = 2.5 k + 0.8 (grid lines on multiples of 2.5), doorways 3 m wide centred on grid
 * lines, building walls on cell mid-lines (2.5 n + 1.25), stair ramps 2.4 m with slope <= 0.33.
 */
const EX = 42; // arena half-extent X (inner face of the hidden walls)
const EZ = 30; // arena half-extent Z
const WALL_H = 14;
const T = 0.4; // wall thickness
const BX0 = -31.25; // building end walls (west half), on cell mid-lines
const BX1 = -13.75;
const WH_H = 6.2; // warehouse wall height
const LOW_H = 2.6; // loading-deck building wall height
const DECK = 3.0; // deck surface

const boxes: BoxDef[] = [];
const cylinders: CylinderDef[] = [];
const decals: DecalDef[] = [];
const scans: ScanDef[] = [];
const add = (...b: BoxDef[]) => boxes.push(...b);

/** Small deterministic RNG so the dressing is identical on client and server. */
let seed = 0x4a2b0;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const range = (a: number, b: number) => a + (b - a) * rnd();

type V3 = [number, number, number];
/** Non-colliding dressing box. */
const dress = (pos: V3, size: V3, mat: MaterialId, shadow = false, yaw = 0): BoxDef => box(pos, size, mat, { collide: false, shadow, yaw });
/** Invisible collider (perimeter walls, hulls of scanned models). */
const hull = (pos: V3, size: V3, yaw = 0): BoxDef => ({ ...box(pos, size, "concrete", { yaw }), hidden: true });

// ── Wall builder with door / window openings ─────────────────────────────
interface Opening {
  /** Centre along the wall. */
  c: number;
  w: number;
  sill?: number;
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
      head = o.head ?? 2.8;
    if (sill > 0) out.push(make(a, b, y0, y0 + sill));
    if (y0 + head < y1 - 1e-6) out.push(make(a, b, y0 + head, y1));
    cur = b;
  }
  if (hi > cur + 1e-6) out.push(make(cur, hi, y0, y1));
  return out;
};

/** Door frame: two jambs and a head straddling the wall. */
const trim = (out: BoxDef[], alongX: boolean, fixed: number, o: Opening, y0: number, t: number, mat: MaterialId) => {
  const sill = o.sill ?? 0,
    head = o.head ?? 2.8;
  const at = (u: number, y: number): V3 => (alongX ? [u, y, fixed] : [fixed, y, u]);
  const size = (l: number, h: number): V3 => (alongX ? [l, h, t + 0.12] : [t + 0.12, h, l]);
  for (const s of [-1, 1]) out.push(dress(at(o.c + s * (o.w / 2 + 0.09), y0 + (sill + head) / 2), size(0.18, head - sill), mat, true));
  out.push(dress(at(o.c, y0 + head + 0.1), size(o.w + 0.5, 0.2), mat, true));
};

const wallX = (out: BoxDef[], z: number, x0: number, x1: number, y0: number, y1: number, mat: MaterialId, ops: Opening[] = [], frame: MaterialId = "paintBlue") => {
  out.push(...cut(x0, x1, y0, y1, ops, (a, b, ya, yb) => box([(a + b) / 2, (ya + yb) / 2, z], [b - a, yb - ya, T], mat)));
  for (const o of ops) trim(out, true, z, o, y0, T, frame);
};
const wallZ = (out: BoxDef[], x: number, z0: number, z1: number, y0: number, y1: number, mat: MaterialId, ops: Opening[] = [], frame: MaterialId = "paintBlue") => {
  out.push(...cut(z0, z1, y0, y1, ops, (a, b, ya, yb) => box([x, (ya + yb) / 2, (a + b) / 2], [T, yb - ya, b - a], mat)));
  for (const o of ops) trim(out, false, x, o, y0, T, frame);
};

interface Doors {
  n?: number[];
  s?: number[];
  w?: number[];
  e?: number[];
}
const DOOR_W = 4.4; // wide enough that a diagonal bot link (2.5 m grid) past a jamb keeps the capsule clear of it
const doorway = (c: number): Opening => ({ c, w: DOOR_W, head: 2.8 });
/** Four walls with 4.4 m doorways (centres on grid lines). n/s = z0/z1 walls, w/e = x0/x1 walls. */
const shell = (out: BoxDef[], x0: number, x1: number, z0: number, z1: number, h: number, mat: MaterialId, d: Doors) => {
  wallX(out, z0, x0 - T / 2, x1 + T / 2, 0, h, mat, (d.n ?? []).map(doorway));
  wallX(out, z1, x0 - T / 2, x1 + T / 2, 0, h, mat, (d.s ?? []).map(doorway));
  wallZ(out, x0, z0 + T / 2, z1 - T / 2, 0, h, mat, (d.w ?? []).map(doorway));
  wallZ(out, x1, z0 + T / 2, z1 - T / 2, 0, h, mat, (d.e ?? []).map(doorway));
};

/** Painted band around the top of a building (outside faces) and a coping above the roof edge. */
const topBand = (out: BoxDef[], x0: number, x1: number, z0: number, z1: number, yTop: number, h: number, mat: MaterialId) => {
  const lx = x1 - x0 + T + 0.3,
    lz = z1 - z0 + T + 0.3;
  const y = yTop - h / 2;
  out.push(dress([(x0 + x1) / 2, y, z0 - T / 2 - 0.05], [lx, h, 0.14], mat, true));
  out.push(dress([(x0 + x1) / 2, y, z1 + T / 2 + 0.05], [lx, h, 0.14], mat, true));
  out.push(dress([x0 - T / 2 - 0.05, y, (z0 + z1) / 2], [0.14, h, lz], mat, true));
  out.push(dress([x1 + T / 2 + 0.05, y, (z0 + z1) / 2], [0.14, h, lz], mat, true));
};

/** Roll-up door row on a wall face (closed shutters): curtain, guide rails and a roll housing. */
const rollerDoor = (out: BoxDef[], cx: number, cz: number, n: "+z" | "-z" | "+x" | "-x", w = 3.2, h = 3.4) => {
  const sign = n[0] === "+" ? 1 : -1;
  const alongX = n[1] === "z";
  const at = (u: number, y: number, depth: number): V3 => (alongX ? [cx + u, y, cz + sign * depth] : [cx + sign * depth, y, cz + u]);
  const size = (l: number, hh: number, t: number): V3 => (alongX ? [l, hh, t] : [t, hh, l]);
  out.push(dress(at(0, h / 2, 0.12), size(w, h, 0.08), "shutter"));
  out.push(dress(at(0, 0.08, 0.14), size(w, 0.16, 0.1), "trim"));
  for (const side of [-1, 1]) out.push(dress(at(side * (w / 2 + 0.08), h / 2, 0.14), size(0.16, h, 0.16), "paintBlue", true));
  out.push(dress(at(0, h + 0.26, 0.22), size(w + 0.5, 0.52, 0.4), "paintBlue", true));
};

/** Round exhaust fan on a wall: pale housing, coloured ring, recessed grey disc, blades and hub. `n` = outward normal. */
const fan = (out: BoxDef[], cyls: CylinderDef[], x: number, y: number, z: number, n: "+z" | "-z" | "+x" | "-x", r = 0.95) => {
  const sign = n[0] === "+" ? 1 : -1;
  const alongX = n[1] === "z";
  const p = (d: number): V3 => (alongX ? [x, y, z + sign * d] : [x + sign * d, y, z]);
  cyls.push(cyl(p(0), p(0.3), r * 1.12, "stucco", { collide: false, shadow: false }));
  cyls.push(cyl(p(0.3), p(0.34), r * 0.94, "paintRed", { collide: false, shadow: false }));
  cyls.push(cyl(p(0.34), p(0.38), r * 0.84, "ribbed", { collide: false, shadow: false }));
  cyls.push(cyl(p(0.38), p(0.44), r * 0.16, "paintRed", { collide: false, shadow: false }));
  for (let a = 0; a < 5; a++) {
    const th = (a * Math.PI * 2) / 5 + 0.4;
    const u = Math.cos(th) * r * 0.42,
      v = Math.sin(th) * r * 0.42;
    out.push(dress(alongX ? [x + u, y + v, z + sign * 0.41] : [x + sign * 0.41, y + v, z + u], alongX ? [r * 0.5, r * 0.2, 0.03] : [0.03, r * 0.2, r * 0.5], "stucco", false, 0));
  }
};

// ── Containers ────────────────────────────────────────────────────────────
// Boxes in bright painted corrugated steel (the scanned container photo is too dark for this style).
type Paint = "rust" | "brick" | "grey" | "blue" | "red" | "sand" | "teal";
const PAINT_MAT: Record<Paint, MaterialId> = { rust: "paintRed", brick: "roofTile", grey: "ribbed", blue: "paintBlue", red: "paintRed", sand: "plaster", teal: "ribbed" };

/** Per-half lists (mirrored for Team B) and the centre lists. */
const half: BoxDef[] = [];
const halfCyl: CylinderDef[] = [];
const halfDecals: DecalDef[] = [];
const halfScans: ScanDef[] = [];
const hadd = (...b: BoxDef[]) => half.push(...b);

interface Target {
  boxes: BoxDef[];
  scans: ScanDef[];
}
const HALF: Target = { boxes: half, scans: halfScans };
const CENTRE: Target = { boxes, scans };

/** 20 ft container (6.1 x 2.6 x 2.5), long axis along X at yaw 0; `long` = 40 ft. Door end with locking rods, corner posts. */
const container = (tg: Target, x: number, z: number, yaw: number, paint: Paint, long = false, baseY = 0, L0 = 6.1) => {
  const L = long ? L0 * 2 : L0;
  tg.boxes.push(box([x, baseY + 1.3, z], [L, 2.6, 2.5], PAINT_MAT[paint], { yaw }));
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  const at = (lx: number, ly: number, lz: number): V3 => [x + lx * c + lz * s, baseY + ly, z - lx * s + lz * c];
  const sign = rnd() < 0.5 ? 1 : -1; // which end carries the doors
  for (const lz of [-0.5, 0.5]) tg.boxes.push(dress(at(sign * (L / 2 + 0.05), 1.3, lz), [0.05, 2.2, 0.05], "metalDark", false, yaw));
  tg.boxes.push(dress(at(sign * (L / 2 + 0.02), 1.3, 0), [0.05, 2.26, 2.24], "trim", false, yaw)); // door panel outline
  tg.boxes.push(dress(at(sign * (L / 2 + 0.035), 1.3, 0), [0.04, 2.2, 2.18], PAINT_MAT[paint], false, yaw));
  for (const lz of [-1.2, 1.2]) tg.boxes.push(dress(at(sign * L / 2, 1.31, lz), [0.14, 2.62, 0.14], "metalDark", false, yaw)); // corner posts (door end), proud of every face
};

/** Scanned wooden crate with a hidden box collider. */
const crate = (tg: Target, x: number, z: number, yaw: number, k = 1, y = 0) => {
  const long = Math.abs(Math.round(x * 3.7 + z * 1.3)) % 2 === 1;
  const size: V3 = long ? [1.15 * k, 1.2 * k, 1.5 * k] : [1.2 * k, 1.25 * k, 1.15 * k];
  tg.scans.push({ model: long ? SCAN.crateLong : SCAN.crate, pos: [x, y, z], size, yaw });
  tg.boxes.push(hull([x, y + size[1] / 2, z], [size[0] * 0.97, size[1], size[2] * 0.97], yaw));
};

/** Scanned drums (hidden cylinder colliders). */
const drums = (tg: Target & { cyls: CylinderDef[] }, list: [number, number, "blue" | "red"][]) => {
  for (const [x, z, kind] of list) {
    tg.scans.push({ model: kind === "blue" ? SCAN.drumBlue : SCAN.drumRed, pos: [x, 0, z], size: [0.6, 0.9, 0.6], yaw: (x * 7.3 + z * 3.1) % 6.28 });
    tg.cyls.push({ ...drum(x, z, "drumBlue"), hidden: true });
  }
};
const HALFD = { ...HALF, cyls: halfCyl };
const CENTRED = { ...CENTRE, cyls: cylinders };

/** Wooden pallet (visual 1.2 x 1.0 x 0.14) with optional cardboard boxes on it. */
const pallet = (tg: Target, x: number, z: number, yaw = 0, stack = 0, boxH = 0.8) => {
  tg.boxes.push(box([x, 0.075, z], [1.2, 0.15, 1.0], "pallet", { yaw }));
  let h = 0.15;
  for (let i = 0; i < stack; i++) {
    tg.boxes.push(box([x, h + boxH / 2, z], [1.1, boxH, 0.92], "woodCrate", { yaw: yaw + (i % 2 ? 0.05 : -0.03) }));
    tg.boxes.push(dress([x, h + boxH / 2, z], [1.12, 0.06, 0.2], "pallet", false, yaw));
    h += boxH;
  }
};

// ── Ground, perimeter, backdrop ───────────────────────────────────────────
add(box([0, -0.5, 0], [260, 1, 260], "paving", { shadow: false }));
{
  const wx = 2 * EX + 8,
    wz = 2 * EZ + 8;
  add(hull([0, WALL_H / 2, -EZ - 1], [wx, WALL_H, 2]), hull([0, WALL_H / 2, EZ + 1], [wx, WALL_H, 2]));
  add(hull([-EX - 1, WALL_H / 2, 0], [2, WALL_H, wz]), hull([EX + 1, WALL_H / 2, 0], [2, WALL_H, wz]));
}

// North: a long hangar front (ribbed, blue base and eave bands, sliding-door recesses, sign band).
{
  const len = 2 * EX + 6;
  add(dress([0, 5.0, -EZ - 1.2], [len, 10, 2.4], "ribbed", true));
  add(dress([0, 0.55, -EZ + 0.02], [len, 1.1, 0.16], "paintBlue", true));
  add(dress([0, 9.6, -EZ - 0.02], [len, 1.1, 0.4], "paintBlue", true));
  add(dress([0, 10.3, -EZ - 0.02], [len + 0.4, 0.3, 0.7], "stucco", true));
  for (const x of [-32, -12, 12, 32]) {
    add(dress([x, 2.9, -EZ + 0.04], [8.4, 5.8, 0.1], "concreteDark"));
    for (const s of [-1, 1]) add(dress([x + s * 4.3, 2.9, -EZ + 0.1], [0.3, 6, 0.3], "paintBlue", true));
    add(dress([x, 6.0, -EZ + 0.1], [9.0, 0.34, 0.34], "paintBlue", true));
    add(dress([x, 5.1, -EZ + 0.07], [7.6, 0.18, 0.1], "stucco"));
  }
  for (const x of [-22, 0, 22]) add(dress([x, 7.9, -EZ + 0.05], [6.0, 1.3, 0.14], "paintBlue")); // sign bands
  decals.push(wallDecal([-22, 7.9, -EZ + 0.13], [5.2, 2.6], 0, "stencilA"), wallDecal([22, 7.9, -EZ + 0.13], [5.2, 2.6], 0, "stencilB"));
}
// South: container wall, three high (box containers share one draw per colour).
{
  const cols: MaterialId[] = ["paintRed", "ribbed", "roofTile", "ribbed", "paintBlue", "paintRed", "ribbed", "roofTile", "paintRed", "ribbed", "paintBlue", "ribbed", "roofTile", "ribbed"];
  // Boxes are 0.6 m wider than their 11 m spacing so no gap shows, and every other column sits 3 cm deeper so the
  // overlapping front faces are never coplanar (they z-fought as a diagonal hatch).
  const step = (2 * EX + 4) / 8;
  for (let tier = 0; tier < 3; tier++)
    for (let i = 0; i < 8; i++) {
      const x = -EX - 2 + (i + 0.5) * step;
      add(dress([x, tier * 2.6 + 1.3, EZ + 1.25 + (i % 2) * 0.03], [step + 0.6, 2.6, 2.5], cols[(i * 3 + tier * 5) % cols.length], true));
    }
  add(dress([0, 7.95, EZ + 1.25], [2 * EX + 6, 0.3, 2.6], "paintBlue"));
}
// West / east: customs wall behind each team yard (ribbed, blue band) and storage tanks beyond.
for (const s of [-1, 1]) {
  add(dress([s * (EX + 1.2), 3.2, 0], [2.4, 6.4, 2 * EZ + 4], "ribbed", true));
  add(dress([s * (EX - 0.02), 5.6, 0], [0.4, 1.2, 2 * EZ + 4], s < 0 ? "padBlue" : "padRed", true));
  add(dress([s * (EX - 0.02), 0.5, 0], [0.4, 1.0, 2 * EZ + 4], "paintBlue", true));
  for (const z of [-10, 10]) {
    cylinders.push(cyl([s * (EX + 7), 0, z], [s * (EX + 7), 9, z], 4.2, "stucco", { collide: false, shadow: true }), cyl([s * (EX + 7), 9, z], [s * (EX + 7), 9.5, z], 4.0, "paintBlue", { collide: false, shadow: false }));
  }
}

// ── Road (north) ──────────────────────────────────────────────────────────
const YELLOW = 0xe3b323;
const WHITE = 0xf1eee8;
{
  add(dress([0, 0.02, -26], [2 * EX, 0.04, 8], "asphalt")); // z -30 .. -22
  add(dress([0, 0.07, -22.1], [2 * EX, 0.14, 0.24], "stucco", true)); // kerb
  for (let x = -38; x <= 38; x += 6) decals.push(decal(x, -26, [0.2, 3], "line", Math.PI / 2, 0.04, WHITE));
  decals.push(decal(0, -29.6, [0.16, 2 * EX], "line", Math.PI / 2, 0.04, YELLOW), decal(0, -22.5, [0.16, 2 * EX], "line", Math.PI / 2, 0.04, YELLOW));
  decals.push(decal(-26, -26, [0.7, 6.5], "tyre", Math.PI / 2, 0.04), decal(15, -24.5, [0.7, 6.5], "tyre", Math.PI / 2 + 0.05, 0.04));
}

// ── Central stack (not mirrored): three 40 ft containers abreast + machinery unit, pallets and boxes ──
{
  container(CENTRE, 0, -2.5, 0, "rust", true);
  container(CENTRE, 0, 0, 0, "brick", true);
  container(CENTRE, 0, 2.5, 0, "grey", true);
  // Machinery unit on top: frame, casing, louvres, fan, and a few boxes.
  // (Dressing only: nothing here collides, the roof of the stack is out of reach, see the pallets below.)
  add(dress([-1.6, 3.1, 0.5], [4.6, 1.0, 2.4], "stucco", true)); // y 2.6 .. 3.6, sits on the container roof
  add(dress([-1.6, 3.75, 0.5], [4.8, 0.3, 2.6], "ribbed", true)); // 3.6 .. 3.9
  add(dress([-2.7, 3.3, -0.72], [2.0, 0.5, 0.06], "paintBlue"));
  add(dress([-0.5, 3.3, -0.72], [2.0, 0.5, 0.06], "paintBlue"));
  cylinders.push(cyl([-1.6, 3.9, 0.5], [-1.6, 4.0, 0.5], 0.8, "metalDark", { collide: false, shadow: false }));
  add(dress([3.6, 3.05, -2.0], [1.7, 0.9, 1.5], "ribbed", true), dress([3.6, 3.6, -2.0], [1.3, 0.2, 1.1], "stucco", true));
  add(dress([-4.8, 2.9, -2.5], [0.7, 0.6, 0.6], "woodCrate", true), dress([-4.3, 2.825, -2.1], [0.6, 0.45, 0.55], "woodCrate", true));
  // Pallets and boxes at the foot of both long sides. Low (top 0.75 m): two boxes (1.75 m) made a stair to the 2.6 m
  // roof of the stack, and even 0.95 m reaches it (jump apex 1.31 m + the capsule's 0.34 m foot clings to the roof
  // edge, which re-arms the jump). The roof overlooks both spawn yards.
  for (const s of [-1, 1]) {
    pallet(CENTRE, s * 2.4, 4.7, -s * 0.1, 1, 0.6);
    pallet(CENTRE, s * 3.8, 4.55, s * 0.2, 1, 0.6);
    pallet(CENTRE, s * 2.0, -4.7, s * 0.12, 1, 0.6);
    pallet(CENTRE, s * 3.5, -4.6, -s * 0.1, 1, 0.6);
  }
  // Two more 40 ft containers on the axis, in front of the warehouse aisles, so nothing sees through the buildings.
  container(CENTRE, 0, -15, Math.PI / 2, "grey");
  container(CENTRE, 0, 15, Math.PI / 2, "rust");
  container(CENTRE, 0, 15, Math.PI / 2, "grey", false, 2.6);
  // Painted bays with chevrons south of the stack, yellow boundary around the whole block.
  for (const bx of [-3.4, 0, 3.4]) {
    const lw = 0.14;
    decals.push(decal(bx, 5.5, [lw, 3.2], "line", Math.PI / 2, 0.03, WHITE), decal(bx, 9.3, [lw, 3.2], "line", Math.PI / 2, 0.03, WHITE));
    decals.push(decal(bx - 1.6, 7.4, [lw, 3.8], "line", 0, 0.03, WHITE), decal(bx + 1.6, 7.4, [lw, 3.8], "line", 0, 0.03, WHITE));
  }
  decals.push(decal(-3.4, 7.4, [0.9, 1.5], "arrow", 0, 0.03, WHITE), decal(3.4, 7.4, [0.9, 1.5], "arrow", Math.PI, 0.03, WHITE));
  decals.push(decal(0, -6.4, [0.16, 15.4], "line", Math.PI / 2, 0.03, YELLOW), decal(-7.7, 0, [0.16, 12.8], "line", 0, 0.03, YELLOW), decal(7.7, 0, [0.16, 12.8], "line", 0, 0.03, YELLOW));
  // Drain strips along both long sides.
  decals.push(decal(0, -4.9, [11.4, 1.2], "drain", 0), decal(0, 4.9, [11.4, 1.2], "drain", 0));
}

// ── West half ────────────────────────────────────────────────────────────
// Warehouse (north): hollow, 3 doorways on the plaza side, 2 on the road side, E-W through aisle, light well.
{
  const x0 = BX0,
    x1 = BX1,
    z0 = -21.25,
    z1 = -11.25;
  shell(half, x0, x1, z0, z1, WH_H, "ribbed", { n: [-22.5], s: [-27.5, -17.5], w: [-15], e: [-15] });
  topBand(half, x0, x1, z0, z1, WH_H, 0.9, "paintBlue");
  topBand(half, x0, x1, z0, z1, 0.9, 0.9, "paintBlue");
  // Ceiling slabs either side of the roof light over the aisle.
  hadd(box([(x0 + x1) / 2, WH_H + 0.2, (z0 - T / 2 + -16.5) / 2], [x1 - x0 + T + 0.4, 0.4, -16.5 - (z0 - T / 2)], "ribbed"));
  hadd(box([(x0 + x1) / 2, WH_H + 0.2, (-13.5 + z1 + T / 2) / 2], [x1 - x0 + T + 0.4, 0.4, z1 + T / 2 + 13.5], "ribbed"));
  hadd(dress([(x0 + x1) / 2, WH_H + 0.62, z0 - T / 2 + 0.15], [x1 - x0 + T + 0.5, 0.5, 0.3], "paintBlue", true));
  hadd(dress([(x0 + x1) / 2, WH_H + 0.62, z1 + T / 2 - 0.15], [x1 - x0 + T + 0.5, 0.5, 0.3], "paintBlue", true));
  hadd(dress([x0 - T / 2 + 0.15, WH_H + 0.62, (z0 + z1) / 2], [0.3, 0.5, z1 - z0 + T], "paintBlue", true));
  hadd(dress([x1 + T / 2 - 0.15, WH_H + 0.62, (z0 + z1) / 2], [0.3, 0.5, z1 - z0 + T], "paintBlue", true));
  // Roll-up door row on the road face, fans on the yard-side face.
  for (const [cx, w] of [[-29.0, 3.2], [-15.2, 3.2]] as const) rollerDoor(half, cx, z0 - T / 2, "-z", w, 3.4);
  fan(half, halfCyl, x0 - T / 2, 4.2, -19.2, "-x", 1.05);
  fan(half, halfCyl, x0 - T / 2, 4.2, -13.0, "-x", 1.05);
  // Plaza-face doors: big blue-framed sliding doors beside the doorways (dressing).
  // Interior: crates, pallets and a forklift-style cart.
  crate(HALF, -29.6, -19.6, 0.1);
  crate(HALF, -29.5, -18.0, -0.15, 0.85);
  crate(HALF, -29.6, -19.6, 0.1, 0.85, 1.2); // stacked on the long crate below (1.2 m high)
  // Loading cart, 1.5 m off the north wall (0.6 m left a slot where bots climbed onto the cart edge and hopped in place).
  hadd(block(-21.0, -19.0, [5.0, 1.25, 1.1], "woodCrate"));
  hadd(block(-21.0, -19.0, [5.1, 0.12, 1.2], "woodFrame", 1.25));
  pallet(HALF, -16.2, -19.2, 0.2, 2);
  pallet(HALF, -29.4, -12.5, -0.1, 2);
  pallet(HALF, -25.7, -12.4, 0.3, 1);
  hadd(block(-19.5, -12.6, [2.6, 1.0, 1.1], "paintBlue"));
  hadd(dress([-19.5, 1.06, -12.6], [2.5, 0.12, 1.0], "trim")); // sits on the cart (top 1.0)
  drums(HALFD, [[-14.6, -19.7, "blue"], [-15.1, -19.1, "red"]]);
}

// Loading deck (south): low building with walk-through bays, a deck on top, parapet and an outside stair.
{
  const x0 = BX0,
    x1 = BX1,
    z0 = 11.25,
    z1 = 21.25;
  shell(half, x0, x1, z0, z1, LOW_H, "stucco", { n: [-27.5], s: [-27.5, -17.5], w: [15], e: [15] });
  for (const z of [z0 + 2.5, z1 - 2.5]) hadd(box([-22.5, LOW_H / 2, z], [0.8, LOW_H, 0.8], "stucco")); // columns (open hall)
  // Deck slab (collider), paving skin, parapet with a gap at the stair landing.
  hadd(box([(x0 + x1) / 2, LOW_H + 0.2, (z0 + z1) / 2], [x1 - x0 + T, 0.4, z1 - z0 + T], "stucco"));
  hadd(dress([(x0 + x1) / 2, DECK + 0.012, (z0 + z1) / 2], [x1 - x0 + T - 0.1, 0.024, z1 - z0 + T - 0.1], "paving"));
  const P = 1.0,
    pt = 0.3;
  hadd(box([(x0 + x1) / 2, DECK + P / 2, z1 + T / 2 - pt / 2], [x1 - x0 + T, P, pt], "stucco")); // south
  hadd(box([x0 - T / 2 + pt / 2, DECK + P / 2, (z0 + z1) / 2], [pt, P, z1 - z0 + T], "stucco")); // west
  hadd(box([x1 + T / 2 - pt / 2, DECK + P / 2, (z0 + z1) / 2], [pt, P, z1 - z0 + T], "stucco")); // east
  hadd(box([(x0 - T / 2 + -25.2) / 2, DECK + P / 2, z0 - T / 2 + pt / 2], [-25.2 - (x0 - T / 2), P, pt], "stucco")); // north, west part
  hadd(box([(-23 + x1 + T / 2) / 2, DECK + P / 2, z0 - T / 2 + pt / 2], [x1 + T / 2 + 23, P, pt], "stucco")); // north, east part
  // Coping, blue base band and a roof edge line.
  for (const [cx, cz, sx, sz] of [
    [(x0 + x1) / 2, z1 + T / 2 - pt / 2, x1 - x0 + T + 0.2, pt + 0.2],
    [x0 - T / 2 + pt / 2, (z0 + z1) / 2, pt + 0.2, z1 - z0 + T + 0.2],
    [x1 + T / 2 - pt / 2, (z0 + z1) / 2, pt + 0.2, z1 - z0 + T + 0.2],
    [(x0 - T / 2 + -25.2) / 2, z0 - T / 2 + pt / 2, -25.2 - (x0 - T / 2), pt + 0.2],
    [(-23 + x1 + T / 2) / 2, z0 - T / 2 + pt / 2, x1 + T / 2 + 23, pt + 0.2],
  ] as const)
    hadd(dress([cx, DECK + P + 0.06, cz], [sx, 0.14, sz], "paintBlue", true));
  topBand(half, x0, x1, z0, z1, LOW_H, 0.6, "paintBlue");
  // Stair: 2.4 m ramp along the plaza face, flat landing pier at the top, solid underside.
  {
    const zc = 10.05,
      xLow = -12.5,
      xTop = -23.0;
    hadd(ramp([xLow, 0, zc], [xTop, DECK, zc], 2.4, "stucco", 0.5));
    hadd(box([-24.1, DECK / 2, zc], [2.2, DECK, 2.4], "stucco")); // landing pier (x -25.2..-23)
    const run = xLow - xTop,
      slope = DECK / run;
    for (let d = 1; d < run - 0.2; d += 1) {
      const d1 = Math.min(d + 1, run - 0.1);
      const h = slope * d - 0.6;
      if (h < 0.2) continue;
      hadd(box([xLow - (d + d1) / 2, h / 2, zc], [d1 - d, h, 2.3], "stucco"));
    }
    // Stepped side wall along the open plaza edge: nobody (and no bot link) climbs onto the ramp from the side,
    // the stair is entered at its low end.
    for (let d = 1; d < run; d += 1) {
      const d1 = Math.min(d + 1, run);
      const top = slope * d1 + 1.05;
      hadd(box([xLow - (d + d1) / 2, top / 2, zc - 1.325], [d1 - d, top, 0.25], "stucco"));
    }
    hadd(box([-24.1, (DECK + 1.05) / 2, zc - 1.325], [2.2, DECK + 1.05, 0.25], "stucco")); // wall along the landing
  }
  // Deck dressing and cover: AC units, exhaust fans, vent pipes, crates.
  const ac = (x: number, z: number, yaw = 0) => {
    hadd(box([x, DECK + 0.55, z], [1.7, 1.1, 1.0], "stucco", { yaw }));
    hadd(dress([x, DECK + 1.14, z], [1.8, 0.1, 1.1], "ribbed", true, yaw));
    hadd(dress([x, DECK + 0.55, z + 0.52], [1.2, 0.8, 0.05], "paintBlue", false, yaw));
    halfCyl.push(cyl([x, DECK + 1.2, z], [x, DECK + 1.28, z], 0.4, "metalDark", { collide: false, shadow: false }));
  };
  ac(-29.0, 14.0);
  ac(-29.0, 18.4, 0.1);
  hadd(block(-20.0, 15.0, [3.4, 1.2, 1.0], "ribbed", DECK));
  hadd(block(-25.6, 16.6, [1.6, 1.3, 1.6], "paintBlue", DECK));
  hadd(dress([-25.6, DECK + 1.36, 16.6], [1.7, 0.1, 1.7], "stucco", true));
  halfCyl.push(cyl([-16.6, DECK, 19.4], [-16.6, DECK + 1.5, 19.4], 0.3, "paintBlue"), cyl([-16.6, DECK + 1.5, 19.4], [-16.6, DECK + 1.62, 19.4], 0.4, "metalDark", { collide: false, shadow: false }));
  crate(HALF, -17.5, 12.9, 0.2, 1, DECK);
  crate(HALF, -17.5, 12.9, 0.05, 0.85, DECK + 1.25);
  // Interior: a loading cart and pallets.
  pallet(HALF, -29.3, 19.5, 0.1, 2);
  pallet(HALF, -26.3, 12.6, 0.2, 1);
  hadd(block(-19.0, 19.3, [2.2, 1.1, 1.2], "paintBlue"));
  pallet(HALF, -15.3, 12.6, 0.3, 2);
}

// ── Striped office (blue/white), sloped roof, big team letter ──
{
  const x0 = -17.5,
    x1 = -11.5,
    z0 = -8.5,
    z1 = -1.0;
  hadd(box([(x0 + x1) / 2, 1.7, (z0 + z1) / 2], [x1 - x0, 3.4, z1 - z0], "stucco"));
  // Blue stripes on the long faces, cap, plinth.
  for (const [z, s] of [[z0, -1], [z1, 1]] as const) {
    hadd(dress([(x0 + x1) / 2, 2.55, z + s * 0.04], [x1 - x0 + 0.1, 0.45, 0.1], "paintBlue", true));
    hadd(dress([(x0 + x1) / 2, 1.5, z + s * 0.04], [x1 - x0 + 0.1, 0.12, 0.1], "paintBlue", true));
    hadd(dress([(x0 + x1) / 2, 0.3, z + s * 0.05], [x1 - x0 + 0.2, 0.6, 0.1], "stucco", true));
  }
  for (const [x, s] of [[x0, -1], [x1, 1]] as const) {
    hadd(dress([x + s * 0.04, 2.55, (z0 + z1) / 2], [0.1, 0.45, z1 - z0 + 0.1], "paintBlue", true));
    hadd(dress([x + s * 0.05, 0.3, (z0 + z1) / 2], [0.1, 0.6, z1 - z0 + 0.2], "stucco", true));
  }
  // Sloped roof: a ribbed panel rising to the east, blue fascia.
  const th = Math.atan2(1.4, x1 - x0);
  hadd({ ...dress([(x0 + x1) / 2, 3.4 + 0.75, (z0 + z1) / 2], [Math.hypot(x1 - x0, 1.4) + 0.5, 0.18, z1 - z0 + 0.6], "ribbed", true), rot: [0, 0, Math.sin(-th / 2), Math.cos(-th / 2)] });
  hadd(dress([x1 + 0.1, 4.2, (z0 + z1) / 2], [0.3, 1.5, z1 - z0 + 0.6], "paintBlue", true));
  hadd(box([(x0 + x1) / 2 + 1.2, 4.5, (z0 + z1) / 2], [3.2, 1.8, z1 - z0 - 0.4], "stucco", { collide: false })); // fills under the slope
  // Wall AC units and a window on the plaza face.
  hadd(dress([x0 + 1.2, 1.6, z1 + 0.25], [1.0, 0.7, 0.5], "ribbed", true), dress([x0 + 1.2, 1.6, z1 + 0.5], [0.8, 0.5, 0.05], "trim"));
  hadd(dress([x0 + 3.6, 1.9, z1 + 0.04], [1.4, 0.9, 0.06], "glass"));
  halfDecals.push(wallDecal([x0 + 3.0, 2.2, z0 - 0.03], [2.6, 1.3], Math.PI, "stencilA"));
}

// ── Carrier truck: boxy blue vehicle carrying a grey container (plaza, south of the lane) ──
const carrier = (tg: Target, x: number, z: number, yaw: number, paint: Paint) => {
  tg.boxes.push(box([x, 0.8, z], [6.0, 1.6, 2.7], "paintBlue", { yaw }));
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  for (const ox of [-2.1, 2.1])
    for (const oz of [-1.45, 1.45]) tg.boxes.push(dress([x + ox * c + oz * s, 0.45, z - ox * s + oz * c], [0.95, 0.9, 0.34], "rubber", false, yaw));
  tg.boxes.push(dress([x + 2.4 * c, 1.0, z - 2.4 * s], [0.9, 0.9, 2.2], "trim", false, yaw)); // cab window band
  tg.boxes.push(dress([x, 1.65, z], [5.8, 0.1, 2.6], "trim", false, yaw));
  container(tg, x - 0.1 * c, z + 0.1 * s, yaw, "grey", false, 1.6, 5.8);
};
carrier(HALF, -16.2, 4.4, 0.02, "grey");

// Plaza cover: containers that close the sight lines across the lane, barriers, pallets, markings.
{
  const barrier = (x: number, z: number, yaw: number, mat: MaterialId = "stucco") => {
    hadd(block(x, z, [2.4, 0.9, 0.6], mat, 0, { yaw }));
    hadd(dress([x, 0.92, z], [2.3, 0.06, 0.5], "paintBlue", false, yaw));
  };
  // Tall blockers either side of the central stack (20 ft containers along X).
  container(HALF, -7.5, -9.75, 0, "brick");
  container(HALF, -7.5, 9.75, 0, "rust");
  // 10 ft box beside the carrier, closing the lane south of it.
  container(HALF, -16.4, 7.4, 0, "teal", false, 0, 3.0);
  // Transformer cabinets (2 m tall: they also break the long north-south lines through the warehouse doors).
  for (const [x, z, yaw] of [[-26.5, 4.2, 0.04], [-26.5, -4.2, -0.04], [-11.0, -17.5, Math.PI / 2]] as const) {
    hadd(block(x, z, [2.4, 2.0, 1.3], "paintBlue", 0, { yaw }));
    hadd(dress([x, 2.08, z], [2.6, 0.16, 1.5], "stucco", true, yaw));
    hadd(dress([x, 1.0, z + 0.68], [1.8, 1.2, 0.05], "ribbed", false, yaw));
  }
  barrier(-21.0, -5.0, 0.1);
  pallet(HALF, -22.4, 6.4, -0.2, 2);
  pallet(HALF, -9.0, -2.6, 0.2, 1, 0.6); // >= 1.4 m clear of the office wall (x = -11.5): a closer pallet leaves a 0.7 m slot bots wedge in
  // Drain grates and manholes.
  halfDecals.push(decal(-23.5, 0.2, [5.0, 1.1], "drain", Math.PI / 2), decal(-8, -6.5, [0.8, 0.8], "manhole", 0.4), decal(-21, 7.5, [0.8, 0.8], "manhole", 0.1));
}

// Yard A: team-coloured bays with white outlines and chevrons, cover, container flanks.
{
  const bay = (cx: number, cz: number, w: number, d: number) => {
    const lw = 0.14;
    hadd(dress([cx, 0.012, cz], [w, 0.024, d], "padBlue"));
    halfDecals.push(decal(cx, cz - d / 2, [lw, w], "line", Math.PI / 2, 0.03, WHITE), decal(cx, cz + d / 2, [lw, w], "line", Math.PI / 2, 0.03, WHITE));
    halfDecals.push(decal(cx - w / 2, cz, [lw, d], "line", 0, 0.03, WHITE), decal(cx + w / 2, cz, [lw, d], "line", 0, 0.03, WHITE));
  };
  for (const z of [-5.2, 0, 5.2]) bay(-38.4, z, 4.4, 4.2);
  halfDecals.push(decal(-38.4, -5.2, [1.0, 1.7], "arrow", Math.PI / 2, 0.03, WHITE), decal(-38.4, 5.2, [1.0, 1.7], "arrow", Math.PI / 2, 0.03, WHITE), decal(-38.4, 0, [1.0, 1.7], "arrow", Math.PI / 2, 0.03, WHITE));
  // Yellow boundary of the yard.
  halfDecals.push(decal(-31.9, 0, [0.16, 18], "line", 0, 0.03, YELLOW), decal(-37, -9, [0.16, 10.2], "line", Math.PI / 2, 0.03, YELLOW), decal(-37, 9, [0.16, 10.2], "line", Math.PI / 2, 0.03, YELLOW));
  // Low cover (yard mouth): barriers with a blue stripe, crates.
  hadd(block(-31.0, -4.6, [0.6, 1.0, 3.6], "stucco"), dress([-31.0, 1.02, -4.6], [0.5, 0.06, 3.5], "paintBlue"));
  hadd(block(-31.0, 4.6, [0.6, 1.0, 3.6], "stucco"), dress([-31.0, 1.02, 4.6], [0.5, 0.06, 3.5], "paintBlue"));
  // Container flanks north and south of the yard.
  container(HALF, -37.0, -10.5, 0, "rust", true, 0, 5.0);
  container(HALF, -37.0, 10.5, 0, "rust", true, 0, 5.0);
  crate(HALF, -34.2, -8.2, 0.2);
  crate(HALF, -34.2, 8.2, -0.2);
  crate(HALF, -34.2, 8.2, 0.1, 0.85, 1.25);
  drums(HALFD, [[-32.9, -8.9, "blue"], [-32.4, -8.4, "red"], [-33.0, 8.9, "blue"]]);
}

// West pockets: a red container wall with warning signs and AC units (north-west), a grey one (south-west).
{
  container(HALF, -40.75, -17.9, Math.PI / 2, "red", true);
  container(HALF, -40.75, -17.9, Math.PI / 2, "rust", true, 2.6);
  container(HALF, -40.75, 17.9, Math.PI / 2, "grey", true);
  container(HALF, -40.75, 17.9, Math.PI / 2, "brick", true, 2.6);
  // Warning signs and wall AC units on the east face of the red wall.
  hadd(dress([-39.47, 1.7, -21.0], [0.05, 0.7, 1.5], "paintYellow"), dress([-39.47, 1.7, -14.5], [0.05, 0.7, 0.6], "paintYellow"));
  hadd(dress([-39.25, 1.0, -18.4], [0.55, 0.7, 0.95], "ribbed", true), dress([-39.0, 1.0, -18.4], [0.05, 0.5, 0.75], "trim"));
  hadd(dress([-39.25, 1.0, -16.9], [0.55, 0.7, 0.95], "ribbed", true), dress([-39.0, 1.0, -16.9], [0.05, 0.5, 0.75], "trim"));
  pallet(HALF, -37.2, -14.4, 0.2, 2);
  pallet(HALF, -36.0, -21.6, -0.1, 1);
  pallet(HALF, -36.4, 15.0, 0.3, 2);
  crate(HALF, -34.6, 18.6, -0.2);
  crate(HALF, -34.6, -17.2, 0.15);
  drums(HALFD, [[-35.1, -22.8, "red"], [-34.6, -23.3, "blue"], [-33.5, 22.0, "red"], [-33.0, 22.6, "blue"]]);
}

// South lane: tank + pipes in the middle; containers alternate between the north and the south half.
{
  halfCyl.push(cyl([-2.3, 1.6, 24.0], [-8.4, 1.6, 24.0], 0.28, "paintBlue", { collide: false }), cyl([-2.3, 2.3, 26.0], [-8.4, 2.3, 26.0], 0.2, "stucco", { collide: false })); // upper pipe runs into the tank wall
  for (const x of [-4.2, -7.0]) hadd(box([x, 0.8, 24.0], [0.3, 1.6, 0.3], "paintBlue", { collide: false }));
  for (const x of [-4.2, -7.0]) hadd(box([x, 1.15, 26.0], [0.26, 2.3, 0.26], "stucco", { collide: false })); // posts under the upper pipe
  halfCyl.push(cyl([-8.4, 0, 24.0], [-8.4, 1.6, 24.0], 0.28, "paintBlue"));
  container(HALF, -13.6, 24.0, 0, "rust");
  container(HALF, -13.6, 24.0, 0, "brick", false, 2.6);
  container(HALF, -22.4, 27.8, 0.02, "blue");
  container(HALF, -29.4, 24.0, -0.02, "grey");
  pallet(HALF, -18.0, 25.9, 0.2, 2);
  pallet(HALF, -7.4, 22.3, -0.1, 2);
  pallet(HALF, -22.0, 22.3, 0.1, 2);
  pallet(HALF, -35.5, 22.6, 0.1, 2);
  drums(HALFD, [[-9.6, 28.6, "blue"], [-9.1, 29.0, "red"], [-18.6, 22.7, "blue"]]);
  halfDecals.push(decal(-26, 26.4, [0.16, 10], "line", Math.PI / 2, 0.03, YELLOW), decal(-17, 22.3, [3.0, 3.0], "crack", 0.8), decal(-28, -4, [3.2, 3.2], "crack", 2.0));
  // Electrical cabinet against the container wall: the 1 m strip behind the south-lane containers ran the whole
  // 84 m of the arena at eye height; this cuts it in three (the cabinet fills the strip, 27.6 .. 30.0).
  hadd(block(-6.0, 28.8, [1.3, 2.0, 2.4], "paintBlue"));
  hadd(dress([-6.0, 2.08, 28.8], [1.5, 0.16, 2.6], "stucco", true), dress([-6.7, 1.0, 28.8], [0.05, 1.2, 1.8], "ribbed"));
}

// Road: containers and trucks alternate between the north and south halves so no line runs the full length;
// the gate booth (south half, on the axis) is built after the mirror.
{
  carrier(HALF, -29.5, -28.0, 0, "grey");
  container(HALF, -8.8, -28.3, 0.02, "blue");
  container(HALF, -19.0, -25.2, 0.02, "red");
  pallet(HALF, -14.0, -27.4, 0.2, 2);
  for (const x of [-13.4, -27.2]) {
    pallet(HALF, x, -23.45, 0.05, 2);
    pallet(HALF, x + 0.1, -22.3, -0.08, 2);
  }
  for (const [x, z] of [[-4.5, -23.4], [-24.0, -28.6]] as const) {
    hadd(block(x, z, [0.7, 0.9, 2.4], "stucco"));
    hadd(dress([x, 0.92, z], [0.6, 0.06, 2.3], "paintYellow"));
  }
}

// Weeds in the joints: little green tufts along building feet.
for (const [x, z] of [
  [-31.6, -11.0], [-13.4, -21.6], [-14.0, 11.0], [-31.5, 21.6], [-20.1, -11.0], [-30.8, 8.5], [-42, 0], [-34.5, -9.2],
  [-12.4, 2.6], [-17.2, -5.8], [-30.5, -22.1], [-24.0, 21.6],
] as const)
  for (let i = 0; i < 3; i++) hadd(dress([x + range(-0.3, 0.3), 0.08, z + range(-0.3, 0.3)], [range(0.18, 0.34), range(0.14, 0.26), range(0.18, 0.3)], "grass"));

// Yellow safety lines along the building feet and the stair, extra wear.
halfDecals.push(
  decal(-22.5, -10.25, [0.16, 17.2], "line", Math.PI / 2, 0.03, YELLOW),
  decal(-22.5, 8.45, [0.16, 17.2], "line", Math.PI / 2, 0.03, YELLOW),
  decal(-32.2, -16, [0.16, 10.6], "line", 0, 0.03, YELLOW),
  decal(-32.2, 16, [0.16, 10.6], "line", 0, 0.03, YELLOW),
  decal(-14.0, -20.9, [3.2, 3.2], "crack", 2.2),
  decal(-27, 7.6, [3.2, 3.2], "crack", 0.4),
  decal(-6, -8, [3.0, 3.0], "crack", 0.9),
  decal(-15.5, 1.2, [0.7, 6], "tyre", 0.04),
  decal(-6.5, 14, [3.0, 3.0], "crack", 1.4),
  decal(-29, -7, [3.0, 3.0], "crack", 2.4),
);

// Ground wear.
halfDecals.push(
  decal(-12, 9, [3.0, 3.0], "crack", 0.6),
  decal(-35, -3, [3.0, 3.0], "crack", 1.1),
  decal(-24, -9, [3.0, 3.0], "crack", 0.3),
  decal(-13, -14.5, [3, 3], "crack", 0.5),
  decal(-36, 17, [3.0, 3.0], "crack", 2.1),
  decal(-33, 22, [3.0, 3.0], "crack", 1.4),
  decal(-18, 24.8, [3.0, 3.0], "crack", 0.2),
);

// Mirror the west half for Team B (red pads).
const forB = (b: BoxDef): BoxDef => {
  const swap: Partial<Record<MaterialId, MaterialId>> = { padBlue: "padRed", containerBlue: "containerRed" };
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
scans.push(...halfScans, ...halfScans.map((s) => ({ ...s, pos: [-s.pos[0], s.pos[1], s.pos[2]] as V3, yaw: -s.yaw })));

// Gate booth on the road axis (south half): stucco cabin, blue roof, striped barrier arms.
{
  add(box([0, 1.4, -25.0], [3.0, 2.8, 2.6], "stucco"));
  add(dress([0, 2.95, -25.0], [3.8, 0.24, 3.4], "paintBlue", true));
  add(dress([0, 1.7, -23.68], [2.0, 0.9, 0.06], "glass"));
  for (const s of [-1, 1]) {
    add(dress([s * 4.2, 1.0, -23.6], [5.6, 0.12, 0.12], "paintYellow"));
    add(dress([s * 6.8, 0.5, -23.6], [0.2, 1.0, 0.2], "trim"));
  }
}

// Centre south: storage tank with a ladder, a pipe rack, cap and hoop (not mirrored; it is on the axis).
cylinders.push(
  cyl([0, 0, 25], [0, 0.4, 25], 2.7, "stucco"),
  cyl([0, 0.4, 25], [0, 5.6, 25], 2.5, "stucco"),
  cyl([0, 5.6, 25], [0, 5.9, 25], 2.6, "paintBlue", { collide: false }),
  cyl([0, 5.9, 25], [0, 6.5, 25], 0.5, "metalDark", { collide: false }),
  cyl([0, 1.2, 25], [0, 1.32, 25], 2.56, "paintBlue", { collide: false }),
  cyl([0, 4.4, 25], [0, 4.52, 25], 2.56, "paintBlue", { collide: false }),
);
for (let y = 0.6; y <= 5.4; y += 0.32) add(dress([0, y, 22.46], [0.5, 0.035, 0.035], "railYellow"));
for (const s of [-1, 1]) add(dress([s * 0.24, 3.0, 22.46], [0.05, 5.0, 0.05], "railYellow"));

// ── Spawns ───────────────────────────────────────────────────────────────
const spawnPoints: [number, number, number][] = [
  // Team A yard (west) / Team B yard (east).
  [-40, 0, -6], [-40, 0, 6], [-37, 0, -2.6], [-37, 0, 2.6], [-34, 0, 0],
  [40, 0, 6], [40, 0, -6], [37, 0, 2.6], [37, 0, -2.6], [34, 0, 0],
  // Road, pockets, plaza and lanes (free-for-all and late respawns).
  [-35.5, 0, -19.5], [35.5, 0, -19.5], [-36.5, 0, 20.5], [36.5, 0, 20.5],
  [-3, 0, -8.5], [3, 0, -8.5], [-23, 0, -7.5], [23, 0, -7.5],
  [-3, 0, 20], [3, 0, 20],
];
const spawns: SpawnDef[] = spawnPoints.map(([x, y, z]) => ({ pos: { x, y, z }, yaw: Math.atan2(x, z) }));

const sun = { x: -0.42, y: 0.64, z: 0.64 };
const sl = Math.hypot(sun.x, sun.y, sun.z);

export const HARBOR: MapDef = {
  id: "harbor",
  name: "HARBOR",
  tagline: "Port plaza in daylight · Containers, bays and a loading deck",
  halfSize: 43.3,
  boxes,
  cylinders,
  decals,
  scans,
  theme: "industrial",
  redSide: "east",
  spawns,
  lamps: [],
  sunDir: { x: sun.x / sl, y: sun.y / sl, z: sun.z / sl },
  showcase: [
    { pos: { x: -36, y: 14, z: 24 }, look: { x: 0, y: 2, z: 0 } },
    { pos: { x: 34, y: 11, z: -18 }, look: { x: -4, y: 2, z: 4 } },
    { pos: { x: 0, y: 17, z: 25 }, look: { x: 0, y: 2, z: -3 } },
    { pos: { x: -38, y: 7, z: -10 }, look: { x: 4, y: 2, z: 4 } },
  ],
};
