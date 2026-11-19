import { TICK_DT } from "./constants";

export type WeaponId = "vanta" | "breaker" | "lance" | "sting" | "ravager";
export type WeaponSlot = 0 | 1; // 0 = primary, 1 = secondary
export type FireMode = "auto" | "burst" | "semi";

export interface WeaponDef {
  id: WeaponId;
  name: string;
  role: string;
  slot: WeaponSlot;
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
    slot: 0,
    automatic: true,
    fireModes: ["auto", "burst", "semi"],
    burst: { count: 3, interval: ticks(4), delay: ticks(15) },
    fireInterval: ticks(6), // 600 rpm
    damage: 40,
    headMultiplier: 1.8,
    pellets: 1,
    falloffStart: 28,
    falloffEnd: 60,
    minDamageScale: 0.7,
    range: 220,
    magSize: 40,
    reloadTime: 2.05,
    drawTime: 0.42,
    adsTime: 0.18,
    adsFovScale: 0.78,
    scoped: false,
    moveSpeedScale: 0.96,
    spread: { hip: 0.55 * deg, ads: 0.03 * deg, move: 0.15 * deg, air: 2.2 * deg, perShot: 0.1 * deg, max: 1.6 * deg, recovery: 18 * deg, firstShot: 0.15 },
    recoil: {
      pitch: 0.32 * deg,
      yaw: 0.16 * deg,
      recovery: 7,
      max: 5 * deg,
      pattern: [0, 0.1, 0.3, 0.55, 0.7, 0.55, 0.2, -0.25, -0.6, -0.8, -0.65, -0.25, 0.2, 0.55, 0.75, 0.5, 0.1, -0.35, -0.65, -0.45],
      sustain: 0.42,
    },
    stats: { damage: 0.8, rate: 0.85, range: 0.7, control: 0.74, mobility: 0.7 },
  },
  breaker: {
    id: "breaker",
    name: "Breaker S-12",
    role: "Pump shotgun",
    slot: 0,
    automatic: false,
    fireModes: ["semi"],
    burst: { count: 1, interval: ticks(45), delay: ticks(45) },
    fireInterval: ticks(45), // pump cycle, 80 rpm
    // 9 × 12 = 108 point blank: a one-shot kill only when every pellet lands
    // (≈ 4 m), two shots out to ~9 m, a poke beyond that.
    damage: 12,
    headMultiplier: 1.25,
    pellets: 9,
    falloffStart: 3.5,
    falloffEnd: 16,
    minDamageScale: 0.12,
    range: 60,
    magSize: 8,
    reloadTime: ticks(21) + 7 * ticks(27) + ticks(18),
    shellReload: { start: ticks(21), perShell: ticks(27), end: ticks(18), interrupt: ticks(12) },
    // Centre slug, a tight inner cross and a wider outer square.
    pelletPattern: [[0, 0], ...ring(4, 0.42), ...ring(4, 0.9, Math.PI / 4)],
    drawTime: 0.5,
    adsTime: 0.2,
    adsFovScale: 0.88,
    scoped: false,
    moveSpeedScale: 0.98,
    spread: { hip: 4.6 * deg, ads: 3.5 * deg, move: 0.6 * deg, air: 1.2 * deg, perShot: 0, max: 6 * deg, recovery: 20 * deg, firstShot: 1 },
    recoil: { pitch: 3.0 * deg, yaw: 0.6 * deg, recovery: 6, max: 8 * deg, pattern: [0.4, -0.3, 0.25, -0.35], sustain: 1 },
    stats: { damage: 0.82, rate: 0.22, range: 0.22, control: 0.5, mobility: 0.8 },
  },
  lance: {
    id: "lance",
    name: "Lance MR-2",
    role: "Marksman rifle",
    slot: 0,
    automatic: false,
    fireModes: ["semi"],
    burst: { count: 1, interval: ticks(63), delay: ticks(63) },
    fireInterval: ticks(63),
    damage: 100,
    headMultiplier: 2.5,
    pellets: 1,
    falloffStart: 200,
    falloffEnd: 300,
    minDamageScale: 1,
    range: 300,
    magSize: 8,
    reloadTime: 2.7,
    drawTime: 0.6,
    adsTime: 0.26,
    adsFovScale: 0.32,
    scoped: true,
    moveSpeedScale: 0.9,
    spread: { hip: 2.6 * deg, ads: 0, move: 0.9 * deg, air: 5 * deg, perShot: 0, max: 7 * deg, recovery: 30 * deg, firstShot: 1 },
    recoil: { pitch: 2.6 * deg, yaw: 0.3 * deg, recovery: 5, max: 6 * deg, pattern: [0.3, -0.2], sustain: 1 },
    stats: { damage: 1, rate: 0.12, range: 1, control: 0.55, mobility: 0.45 },
  },
  sting: {
    id: "sting",
    name: "Sting P-4",
    role: "Sidearm",
    slot: 1,
    automatic: false,
    fireModes: ["semi", "burst"],
    burst: { count: 3, interval: ticks(4), delay: ticks(15) },
    fireInterval: ticks(9),
    damage: 32,
    headMultiplier: 2,
    pellets: 1,
    falloffStart: 16,
    falloffEnd: 40,
    minDamageScale: 0.6,
    range: 150,
    magSize: 17,
    reloadTime: 1.35,
    drawTime: 0.28,
    adsTime: 0.14,
    adsFovScale: 0.85,
    scoped: false,
    moveSpeedScale: 1,
    spread: { hip: 0.5 * deg, ads: 0.06 * deg, move: 0.15 * deg, air: 2.0 * deg, perShot: 0.24 * deg, max: 1.8 * deg, recovery: 18 * deg, firstShot: 0.3 },
    recoil: { pitch: 0.95 * deg, yaw: 0.4 * deg, recovery: 9, max: 6 * deg, pattern: [0, 0.35, -0.25, 0.45, -0.4, 0.2], sustain: 0.6 },
    stats: { damage: 0.66, rate: 0.6, range: 0.5, control: 0.8, mobility: 1 },
  },
  ravager: {
    id: "ravager",
    name: "Ravager A-8",
    role: "Combat shotgun",
    slot: 0,
    automatic: false,
    fireModes: ["semi"],
    burst: { count: 1, interval: ticks(15), delay: ticks(15) },
    fireInterval: ticks(15), // semi-auto, box-fed
    // 8 × 8 = 64 per shot: two shots up close, but each one hits far softer than the Breaker.
    damage: 10,
    headMultiplier: 1.25,
    pellets: 8,
    falloffStart: 4,
    falloffEnd: 14,
    minDamageScale: 0.15,
    range: 50,
    magSize: 12,
    reloadTime: 2.6,
    pelletPattern: [...ring(3, 0.38, Math.PI / 2), ...ring(5, 0.86, -Math.PI / 2)],
    drawTime: 0.5,
    adsTime: 0.2,
    adsFovScale: 0.88,
    scoped: false,
    moveSpeedScale: 0.97,
    spread: { hip: 4.0 * deg, ads: 3.0 * deg, move: 0.5 * deg, air: 1.2 * deg, perShot: 0.25 * deg, max: 5.2 * deg, recovery: 16 * deg, firstShot: 1 },
    recoil: { pitch: 2.0 * deg, yaw: 0.45 * deg, recovery: 7, max: 7 * deg, pattern: [0.3, -0.4, 0.35, -0.25], sustain: 0.8 },
    stats: { damage: 0.72, rate: 0.45, range: 0.18, control: 0.58, mobility: 0.78 },
  },
};

export const PRIMARY_WEAPONS: WeaponId[] = ["vanta", "breaker", "ravager", "lance"];
export const SECONDARY_WEAPONS: WeaponId[] = ["sting"];

export interface Loadout {
  primary: WeaponId;
  secondary: WeaponId;
}

export const DEFAULT_LOADOUT: Loadout = { primary: "vanta", secondary: "sting" };

export const isValidLoadout = (l: Loadout): boolean =>
  PRIMARY_WEAPONS.includes(l.primary) && SECONDARY_WEAPONS.includes(l.secondary);

/** Damage multiplier for distance `d`. */
export const falloffScale = (w: WeaponDef, d: number): number => {
  if (d <= w.falloffStart) return 1;
  if (d >= w.falloffEnd) return w.minDamageScale;
  const t = (d - w.falloffStart) / (w.falloffEnd - w.falloffStart);
  return 1 + (w.minDamageScale - 1) * t;
};
