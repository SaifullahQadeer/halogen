import { syncCollider } from "./sim/Movement";
import type { SimPlayer } from "./sim/SimPlayer";
import { WEAPONS, type WeaponId } from "./weapons";

const WEAPON_IDS = Object.keys(WEAPONS) as WeaponId[];

/**
 * Authoritative state of one player, sent only to that player so it can
 * reconcile its client-side prediction. Packed as a flat number array
 * (≈44 numbers, msgpack-encoded ≈ 200 bytes) at the patch rate.
 */
export interface SelfState {
  ack: number;
  tick: number;
  alive: boolean;
  respawnTimer: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  crouch: number;
  grounded: boolean;
  sliding: boolean;
  slideTime: number;
  slideCooldown: number;
  sprinting: boolean;
  airTime: number;
  jumpBuffer: number;
  health: number;
  protectedFor: number;
  slot: 0 | 1;
  primary: WeaponId;
  secondary: WeaponId;
  ammo0: number;
  ammo1: number;
  cooldown: number;
  reloadTimer: number;
  drawTimer: number;
  ads: number;
  bloom: number;
  recoilPitch: number;
  recoilYaw: number;
  shotIndex: number;
  mode0: number;
  mode1: number;
  burstLeft: number;
  sprayIndex: number;
  sinceShot: number;
  prevButtons: number;
  seed: number;
  shotsFired: number;
  shotsHit: number;
  headshots: number;
  fireBuffer: number;
}

/**
 * Values are sent exactly (msgpack encodes non-integers as float64 either
 * way, so rounding would save nothing and would perturb client replays).
 */
const r4 = (v: number) => v;

export const packSelf = (p: SimPlayer, ack: number, tick: number): number[] => [
  ack,
  tick,
  p.alive ? 1 : 0,
  r4(p.respawnTimer),
  r4(p.pos.x),
  r4(p.pos.y),
  r4(p.pos.z),
  r4(p.vel.x),
  r4(p.vel.y),
  r4(p.vel.z),
  r4(p.crouch),
  p.grounded ? 1 : 0,
  p.sliding ? 1 : 0,
  r4(p.slideTime),
  r4(p.slideCooldown),
  p.sprinting ? 1 : 0,
  r4(p.airTime),
  r4(p.jumpBuffer),
  r4(p.health),
  r4(p.protectedFor),
  p.slot,
  WEAPON_IDS.indexOf(p.weapons[0].id),
  WEAPON_IDS.indexOf(p.weapons[1].id),
  p.weapons[0].ammo,
  p.weapons[1].ammo,
  r4(p.cooldown),
  r4(p.reloadTimer),
  r4(p.drawTimer),
  r4(p.ads),
  r4(p.bloom),
  r4(p.recoilPitch),
  r4(p.recoilYaw),
  p.shotIndex,
  p.weapons[0].mode,
  p.weapons[1].mode,
  p.burstLeft,
  p.sprayIndex,
  r4(p.sinceShot),
  p.prevButtons,
  p.seed,
  p.shotsFired,
  p.shotsHit,
  p.headshots,
  r4(p.fireBuffer),
];

export const unpackSelf = (a: number[]): SelfState | null => {
  if (!Array.isArray(a) || a.length < 44 || a.some((v) => typeof v !== "number" || !Number.isFinite(v))) return null;
  let i = 0;
  const n = () => a[i++];
  const b = () => a[i++] === 1;
  return {
    ack: n(),
    tick: n(),
    alive: b(),
    respawnTimer: n(),
    x: n(),
    y: n(),
    z: n(),
    vx: n(),
    vy: n(),
    vz: n(),
    crouch: n(),
    grounded: b(),
    sliding: b(),
    slideTime: n(),
    slideCooldown: n(),
    sprinting: b(),
    airTime: n(),
    jumpBuffer: n(),
    health: n(),
    protectedFor: n(),
    slot: n() === 1 ? 1 : 0,
    primary: WEAPON_IDS[n()] ?? "vanta",
    secondary: WEAPON_IDS[n()] ?? "sting",
    ammo0: n(),
    ammo1: n(),
    cooldown: n(),
    reloadTimer: n(),
    drawTimer: n(),
    ads: n(),
    bloom: n(),
    recoilPitch: n(),
    recoilYaw: n(),
    shotIndex: n(),
    mode0: n(),
    mode1: n(),
    burstLeft: n(),
    sprayIndex: n(),
    sinceShot: n(),
    prevButtons: n(),
    seed: n(),
    shotsFired: n(),
    shotsHit: n(),
    headshots: n(),
    fireBuffer: n(),
  };
};

/** Overwrite a (predicted) player with authoritative state. */
export const applySelf = (p: SimPlayer, s: SelfState) => {
  p.alive = s.alive;
  p.respawnTimer = s.respawnTimer;
  p.pos.x = s.x;
  p.pos.y = s.y;
  p.pos.z = s.z;
  p.vel.x = s.vx;
  p.vel.y = s.vy;
  p.vel.z = s.vz;
  p.crouch = s.crouch;
  p.grounded = s.grounded;
  p.sliding = s.sliding;
  p.slideTime = s.slideTime;
  p.slideCooldown = s.slideCooldown;
  p.sprinting = s.sprinting;
  p.airTime = s.airTime;
  p.jumpBuffer = s.jumpBuffer;
  p.health = s.health;
  p.protectedFor = s.protectedFor;
  if (p.weapons[0].id !== s.primary || p.weapons[1].id !== s.secondary) p.applyLoadout({ primary: s.primary, secondary: s.secondary });
  p.slot = s.slot;
  p.weapons[0].ammo = s.ammo0;
  p.weapons[1].ammo = s.ammo1;
  p.cooldown = s.cooldown;
  p.reloadTimer = s.reloadTimer;
  p.drawTimer = s.drawTimer;
  p.ads = s.ads;
  p.bloom = s.bloom;
  p.recoilPitch = s.recoilPitch;
  p.recoilYaw = s.recoilYaw;
  p.shotIndex = s.shotIndex;
  p.weapons[0].mode = s.mode0;
  p.weapons[1].mode = s.mode1;
  p.burstLeft = s.burstLeft;
  p.sprayIndex = s.sprayIndex;
  p.sinceShot = s.sinceShot;
  p.prevButtons = s.prevButtons;
  p.seed = s.seed;
  p.shotsFired = s.shotsFired;
  p.shotsHit = s.shotsHit;
  p.headshots = s.headshots;
  p.fireBuffer = s.fireBuffer;
  syncCollider(p);
};

/** int16 quantisation helpers for the public schema (cm / 1e-4 rad precision). */
export const Q = {
  pos: 100,
  vel: 100,
  ang: 10000,
  wrapAngle: (a: number) => Math.atan2(Math.sin(a), Math.cos(a)),
} as const;

export const WEAPON_INDEX = WEAPON_IDS;

/** Bit flags packed into NetPlayer.flags. */
export const NET_FLAG = {
  alive: 1,
  grounded: 2,
  sliding: 4,
  sprinting: 8,
  protected: 16,
  reloading: 32,
  ads: 64,
  /** In the room but not yet in the match (PlayerSnapshot.pending): picking a team. */
  pending: 128,
} as const;

/** Limits for player-created rooms (enforced server-side). */
export const ROOM_LIMITS = {
  minHumans: 2,
  maxHumans: 12,
  defaultHumans: 8,
  nameMax: 28,
} as const;
