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
  reloadTime: number;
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
    damage: 22,
    headMultiplier: 1.8,
    pellets: 1,
    falloffStart: 28,
    falloffEnd: 60,
    minDamageScale: 0.7,
    range: 220,
    magSize: 30,
    reloadTime: 2.05,
    drawTime: 0.42,
    adsTime: 0.18,
    adsFovScale: 0.78,
    scoped: false,
    moveSpeedScale: 0.96,
    spread: { hip: 1.0 * deg, ads: 0.07 * deg, move: 0.8 * deg, air: 3.0 * deg, perShot: 0.18 * deg, max: 2.4 * deg, recovery: 12 * deg, firstShot: 0.35 },
    recoil: {
      pitch: 0.42 * deg,
      yaw: 0.22 * deg,
      recovery: 7,
      max: 5 * deg,
      pattern: [0, 0.1, 0.3, 0.55, 0.7, 0.55, 0.2, -0.25, -0.6, -0.8, -0.65, -0.25, 0.2, 0.55, 0.75, 0.5, 0.1, -0.35, -0.65, -0.45],
      sustain: 0.42,
    },
    stats: { damage: 0.48, rate: 0.85, range: 0.7, control: 0.68, mobility: 0.7 },
  },
  breaker: {
    id: "breaker",
    name: "Breaker S-12",
    role: "Pump shotgun",
    slot: 0,
    automatic: false,
    fireModes: ["semi"],
    burst: { count: 1, interval: ticks(50), delay: ticks(50) },
    fireInterval: ticks(50),
    damage: 13,
    headMultiplier: 1.5,
    pellets: 9,
    falloffStart: 7,
    falloffEnd: 22,
    minDamageScale: 0.2,
    range: 60,
    magSize: 6,
    reloadTime: 2.4,
    drawTime: 0.5,
    adsTime: 0.2,
    adsFovScale: 0.88,
    scoped: false,
    moveSpeedScale: 0.98,
    spread: { hip: 5.2 * deg, ads: 3.8 * deg, move: 0.6 * deg, air: 1.2 * deg, perShot: 0, max: 6.5 * deg, recovery: 20 * deg, firstShot: 1 },
    recoil: { pitch: 3.0 * deg, yaw: 0.6 * deg, recovery: 6, max: 8 * deg, pattern: [0.4, -0.3, 0.25, -0.35], sustain: 1 },
    stats: { damage: 0.95, rate: 0.2, range: 0.22, control: 0.45, mobility: 0.8 },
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
    damage: 82,
    headMultiplier: 2.5,
    pellets: 1,
    falloffStart: 200,
    falloffEnd: 300,
    minDamageScale: 1,
    range: 300,
    magSize: 5,
    reloadTime: 2.7,
    drawTime: 0.6,
    adsTime: 0.26,
    adsFovScale: 0.32,
    scoped: true,
    moveSpeedScale: 0.9,
    spread: { hip: 4.5 * deg, ads: 0, move: 2.5 * deg, air: 6 * deg, perShot: 0, max: 8 * deg, recovery: 30 * deg, firstShot: 1 },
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
    damage: 26,
    headMultiplier: 2,
    pellets: 1,
    falloffStart: 16,
    falloffEnd: 40,
    minDamageScale: 0.6,
    range: 150,
    magSize: 12,
    reloadTime: 1.35,
    drawTime: 0.28,
    adsTime: 0.14,
    adsFovScale: 0.85,
    scoped: false,
    moveSpeedScale: 1,
    spread: { hip: 0.85 * deg, ads: 0.12 * deg, move: 0.6 * deg, air: 2.5 * deg, perShot: 0.4 * deg, max: 2.6 * deg, recovery: 12 * deg, firstShot: 0.5 },
    recoil: { pitch: 0.95 * deg, yaw: 0.4 * deg, recovery: 9, max: 6 * deg, pattern: [0, 0.35, -0.25, 0.45, -0.4, 0.2], sustain: 0.6 },
    stats: { damage: 0.55, rate: 0.6, range: 0.5, control: 0.75, mobility: 1 },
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
    damage: 11,
    headMultiplier: 1.5,
    pellets: 8,
    falloffStart: 6,
    falloffEnd: 18,
    minDamageScale: 0.2,
    range: 50,
    magSize: 8,
    reloadTime: 2.6,
    drawTime: 0.5,
    adsTime: 0.2,
    adsFovScale: 0.88,
    scoped: false,
    moveSpeedScale: 0.97,
    spread: { hip: 4.4 * deg, ads: 3.2 * deg, move: 0.5 * deg, air: 1.2 * deg, perShot: 0.25 * deg, max: 5.6 * deg, recovery: 16 * deg, firstShot: 1 },
    recoil: { pitch: 2.0 * deg, yaw: 0.45 * deg, recovery: 7, max: 7 * deg, pattern: [0.3, -0.4, 0.35, -0.25], sustain: 0.8 },
    stats: { damage: 0.8, rate: 0.45, range: 0.18, control: 0.58, mobility: 0.78 },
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
