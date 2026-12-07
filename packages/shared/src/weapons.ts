import { TICK_DT } from "./constants";

// Wire index = key order of WEAPONS (append new ids, never reorder).
export type WeaponId = "vanta" | "breaker" | "lance" | "hornet" | "mp40";
export type FireMode = "auto" | "burst" | "semi";

export interface WeaponDef {
  id: WeaponId;
  name: string;
  role: string;
  /** True when the default fire mode is full-auto (bots hold the trigger). */
  automatic: boolean;
  /** Selectable fire modes; the first is the default. */
  fireModes: FireMode[];
  /** Burst mode: rounds per trigger pull, seconds between them, pause after the burst. */
  burst: { count: number; interval: number; delay: number };
  /** Seconds between shots. Whole ticks (n × TICK_DT) so the cadence is perfectly even. */
  fireInterval: number;
  damage: number;
  headMultiplier: number;
  pellets: number;
  falloffStart: number;
  falloffEnd: number;
  minDamageScale: number;
  range: number;
  magSize: number;
  /** Full reload (seconds). For shell-fed weapons: the typical empty-to-full time (animation/UI hint). */
  reloadTime: number;
  /**
   * Tube-fed weapons load one shell at a time (whole ticks): `start` lifts the
   * gun, then one shell every `perShell`; `end` brings it back up after the
   * last shell. Pulling the trigger with a shell loaded stops the reload and
   * fires `interrupt` seconds later.
   */
  shellReload?: { start: number; perShell: number; end: number; interrupt: number };
  /**
   * Fixed pellet layout in units of the spread-cone radius ([x, y], |p| ≤ 1),
   * one entry per pellet. The whole pattern is rotated per shot with a small
   * jitter, so spread is consistent instead of random clumps and gaps.
   */
  pelletPattern?: readonly (readonly [number, number])[];
  drawTime: number;
  adsTime: number;
  /** Camera FOV multiplier at full ADS. */
  adsFovScale: number;
  scoped: boolean;
  moveSpeedScale: number;
  /** Cone half-angles in radians. */
  spread: {
    hip: number;
    ads: number;
    move: number;
    air: number;
    perShot: number;
    max: number;
    /** Bloom recovery, radians per second. */
    recovery: number;
    /** Base-cone multiplier for the first round after a pause (tapping is accurate). */
    firstShot: number;
  };
  recoil: {
    /** Upward view kick per shot (radians). */
    pitch: number;
    /** Horizontal kick scale (radians); the direction follows `pattern`. */
    yaw: number;
    /** Exponential recovery rate (1/s). */
    recovery: number;
    max: number;
    /**
     * Learnable spray: horizontal kick per consecutive round, × `yaw`
     * (cycles). Only a small random part is added on top.
     */
    pattern: number[];
    /** Recovery while still firing, as a fraction of `recovery` (caps the climb). */
    sustain: number;
  };
  /** Normalised 0..1 values for the loadout UI. */
  stats: { damage: number; rate: number; range: number; control: number; mobility: number };
}

const deg = Math.PI / 180;
/** Duration of `n` simulation ticks. */
const ticks = (n: number) => n * TICK_DT;
/** `n` points evenly spaced on a ring of radius `r` (cone units), starting at `phase` radians. */
const ring = (n: number, r: number, phase = 0): [number, number][] =>
  Array.from({ length: n }, (_, i) => {
    const a = phase + (i / n) * Math.PI * 2;
    return [Math.cos(a) * r, Math.sin(a) * r];
  });

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  vanta: {
    id: "vanta",
    name: "Vanta AR-9",
    role: "Assault rifle",
    automatic: true,
    fireModes: ["auto", "burst", "semi"],
    burst: { count: 3, interval: ticks(4), delay: ticks(15) },
    fireInterval: ticks(6), // 600 rpm (DEADSHOT AR ~574)
    damage: 25, // body 25 (4 shots), head 50 (2 shots)
    headMultiplier: 2,
    pellets: 1,
    falloffStart: 28,
    falloffEnd: 60,
    minDamageScale: 1, // keeps its damage at range
    range: 220,
    magSize: 30,
    reloadTime: 1.7, // DEADSHOT assault rifle: 30 rounds, 1.7 s
    drawTime: 0.3,
    adsTime: 0.12,
    adsFovScale: 0.78,
    scoped: false,
    moveSpeedScale: 0.96,
    spread: { hip: 0.55 * deg, ads: 0.03 * deg, move: 0.15 * deg, air: 2.2 * deg, perShot: 0.1 * deg, max: 1.6 * deg, recovery: 18 * deg, firstShot: 0.15 },
    recoil: {
      pitch: 0.208 * deg,
      yaw: 0.104 * deg,
      recovery: 7,
      max: 5 * deg,
      pattern: [0, 0.1, 0.3, 0.55, 0.7, 0.55, 0.2, -0.25, -0.6, -0.8, -0.65, -0.25, 0.2, 0.55, 0.75, 0.5, 0.1, -0.35, -0.65, -0.45],
      sustain: 0.42,
    },
    stats: { damage: 0.8, rate: 0.85, range: 0.7, control: 0.74, mobility: 0.7 },
  },
  breaker: {
    id: "breaker",
    name: "Breaker DB-2",
    role: "Double-barrel shotgun",
    automatic: false,
    fireModes: ["semi"],
    burst: { count: 1, interval: ticks(14), delay: ticks(14) },
    fireInterval: ticks(42), // ~86 rpm (DEADSHOT double-barrel)
    // 10 x 7 = 70 point blank: a shell takes most of a player's health but never kills alone; both
    // barrels (0.23 s apart) kill up close, a poke beyond ~10 m. Two shells, then break open and reload both.
    damage: 10, // DEADSHOT shotgun: 13 pellets x 10 body / 24 head, less with range
    headMultiplier: 2.4,
    pellets: 13,
    falloffStart: 2.5,
    falloffEnd: 16,
    minDamageScale: 0.12,
    range: 60,
    magSize: 2,
    reloadTime: 1.6, // DEADSHOT: shotgun 2 shells, 1.6 s
    // Centre slug, a tight inner cross and a wider outer ring of five.
    pelletPattern: [[0, 0], ...ring(6, 0.8), ...ring(6, 1.57, Math.PI / 6)], // 13 pellets: a cluster about 1.6x the crosshair (measured on DEADSHOT's shotgun)
    drawTime: 0.35,
    adsTime: 0.13,
    adsFovScale: 0.88,
    scoped: false,
    moveSpeedScale: 0.98,
    spread: { hip: 2.8 * deg, ads: 2.1 * deg, move: 0.4 * deg, air: 0.9 * deg, perShot: 0, max: 3.8 * deg, recovery: 20 * deg, firstShot: 1 },
    recoil: { pitch: 2.21 * deg, yaw: 0.455 * deg, recovery: 6, max: 8 * deg, pattern: [0.4, -0.3, 0.25, -0.35], sustain: 1 },
    stats: { damage: 0.7, rate: 0.35, range: 0.22, control: 0.45, mobility: 0.8 },
  },
  lance: {
    id: "lance",
    name: "Lance SR-3",
    role: "Sniper rifle",
    automatic: false,
    fireModes: ["semi"],
    burst: { count: 1, interval: ticks(54), delay: ticks(54) },
    fireInterval: ticks(55), // ~65 rpm (DEADSHOT sniper)
    damage: 80, // DEADSHOT sniper: 80 body, 100 head
    headMultiplier: 1.25,
    pellets: 1,
    falloffStart: 200,
    falloffEnd: 300,
    minDamageScale: 1,
    range: 300,
    magSize: 3,
    reloadTime: 2.03, // DEADSHOT sniper rifle: 3 rounds, 2.03 s
    drawTime: 0.4,
    adsTime: 0.18,
    adsFovScale: 0.28,
    scoped: true,
    moveSpeedScale: 0.92,
    spread: { hip: 2.2 * deg, ads: 0, move: 0.9 * deg, air: 5 * deg, perShot: 0, max: 7 * deg, recovery: 30 * deg, firstShot: 1 },
    recoil: { pitch: 1.69 * deg, yaw: 0.195 * deg, recovery: 5, max: 6 * deg, pattern: [0.3, -0.2], sustain: 1 },
    stats: { damage: 1, rate: 0.16, range: 1, control: 0.62, mobility: 0.5 },
  },
  hornet: {
    id: "hornet",
    name: "Hornet SM-6",
    role: "Submachine gun",
    automatic: true,
    fireModes: ["auto", "semi"],
    burst: { count: 3, interval: ticks(3), delay: ticks(10) },
    fireInterval: ticks(5), // 720 rpm (DEADSHOT SMG)
    // 20 per round: five body shots (0.27 s) where the AR needs three; softer at range.
    damage: 20, // body 20 (5 shots), head 40 (3 shots), less with range
    headMultiplier: 2,
    pellets: 1,
    falloffStart: 10,
    falloffEnd: 32,
    minDamageScale: 0.5,
    range: 150,
    magSize: 40,
    reloadTime: 1.5, // DEADSHOT SMG: 40 rounds, 1.5 s
    drawTime: 0.22,
    adsTime: 0.09,
    adsFovScale: 0.86,
    scoped: false,
    moveSpeedScale: 1,
    spread: { hip: 1.1 * deg, ads: 0.2 * deg, move: 0.3 * deg, air: 2.5 * deg, perShot: 0.12 * deg, max: 2.4 * deg, recovery: 16 * deg, firstShot: 0.3 },
    recoil: {
      pitch: 0.143 * deg,
      yaw: 0.13 * deg,
      recovery: 9,
      max: 4 * deg,
      pattern: [0, 0.2, 0.45, 0.6, 0.45, 0.1, -0.35, -0.6, -0.7, -0.45, -0.1, 0.3, 0.55, 0.4, 0, -0.4],
      sustain: 0.5,
    },
    stats: { damage: 0.5, rate: 1, range: 0.4, control: 0.7, mobility: 0.95 },
  },
  mp40: {
    id: "mp40",
    name: "MP40",
    role: "Submachine gun",
    automatic: true,
    fireModes: ["auto", "semi"],
    burst: { count: 3, interval: ticks(5), delay: ticks(12) },
    fireInterval: ticks(7), // ~514 rpm: slower than the Hornet, much harder-hitting
    // 26 per round: four body shots (0.35 s) against the Hornet's five (0.27 s);
    // the heavier round keeps its damage further out and two head shots plus one body kill.
    damage: 26,
    headMultiplier: 2, // head 52 (2 shots)
    pellets: 1,
    falloffStart: 14,
    falloffEnd: 40,
    minDamageScale: 0.6,
    range: 170,
    magSize: 40,
    reloadTime: 1.9,
    drawTime: 0.25,
    adsTime: 0.11,
    adsFovScale: 0.85,
    scoped: false,
    moveSpeedScale: 0.99,
    spread: { hip: 0.9 * deg, ads: 0.12 * deg, move: 0.25 * deg, air: 2.4 * deg, perShot: 0.14 * deg, max: 2.0 * deg, recovery: 15 * deg, firstShot: 0.3 },
    recoil: {
      pitch: 0.195 * deg,
      yaw: 0.117 * deg,
      recovery: 8,
      max: 4.5 * deg,
      pattern: [0, 0.15, 0.4, 0.55, 0.4, 0.05, -0.3, -0.55, -0.6, -0.35, 0, 0.35, 0.5, 0.3],
      sustain: 0.5,
    },
    stats: { damage: 0.62, rate: 0.62, range: 0.52, control: 0.78, mobility: 0.95 },
  },
};

/** Every gun a player can pick, in the order the picker lists them (a player carries one). */
export const LOADOUT_WEAPONS: WeaponId[] = ["hornet", "mp40", "vanta", "breaker", "lance"];

export interface Loadout {
  weapon: WeaponId;
}

export const DEFAULT_LOADOUT: Loadout = { weapon: "vanta" };

export const isValidLoadout = (l: Loadout | null | undefined): boolean => !!l && LOADOUT_WEAPONS.includes(l.weapon);

/** Damage multiplier for distance `d`. */
export const falloffScale = (w: WeaponDef, d: number): number => {
  if (d <= w.falloffStart) return 1;
  if (d >= w.falloffEnd) return w.minDamageScale;
  const t = (d - w.falloffStart) / (w.falloffEnd - w.falloffStart);
  return 1 + (w.minDamageScale - 1) * t;
};
