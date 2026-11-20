import { HITBOX, MOVE, TICK_DT } from "../constants";
import { clamp, hash01, rayVerticalCapsule, raySphere, type Vec3 } from "../math";
import type { WeaponDef } from "../weapons";
import type { PhysicsWorld } from "./PhysicsWorld";
import type { SimPlayer } from "./SimPlayer";

/** Minimal hitbox pose needed for hit tests (current or rewound). */
export interface HitboxPose {
  x: number;
  y: number;
  z: number;
  crouch: number;
  alive: boolean;
  /** Horizontal velocity: a running operator leans, so the head hitbox drops and moves forward. */
  vx?: number;
  vz?: number;
}

/**
 * Running pose (measured on the rigged operator's run/sprint clips): the head centre sits
 * ~7.5 cm lower and ~12 cm further along the movement direction than when standing still
 * (head centre standing 1.60 m = the visible head; forward lean is 21 cm running forward, 5-7 cm strafing/back).
 * Full effect from 4 m/s; none while crouched (the crouch heights already cover it).
 */
export const RUN_HEAD_DROP = 0.04;
export const RUN_HEAD_FORWARD = 0.12;
const RUN_FULL_SPEED = 4;

/** Ring buffer of hitbox poses per tick, used for lag compensation. */
export class LagHistory {
  private readonly frames: { tick: number; poses: Map<string, HitboxPose> }[];
  constructor(private readonly size: number) {
    this.frames = Array.from({ length: size }, () => ({ tick: -1, poses: new Map() }));
  }
  record(tick: number, players: Iterable<SimPlayer>) {
    const f = this.frames[tick % this.size];
    f.tick = tick;
    f.poses.clear();
    for (const p of players) {
      f.poses.set(p.id, { x: p.pos.x, y: p.pos.y, z: p.pos.z, crouch: p.crouch, alive: p.alive, vx: p.vel.x, vz: p.vel.z });
    }
  }
  get(tick: number, id: string): HitboxPose | undefined {
    const f = this.frames[((tick % this.size) + this.size) % this.size];
    return f.tick === tick ? f.poses.get(id) : undefined;
  }
}

export interface ShotTrace {
  t: number;
  point: Vec3;
  normal: Vec3;
  victim: SimPlayer | null;
  headshot: boolean;
  hit: boolean;
}

const headC = { x: 0, y: 0, z: 0 };

/** Hit test a ray against one hitbox pose. Returns t and region or null. */
export const hitTestPose = (
  pose: HitboxPose,
  o: Vec3,
  d: Vec3,
  maxT: number,
): { t: number; head: boolean } | null => {
  // Cheap reject: distance from the ray to the player's centre line.
  const cy = pose.y + 0.9;
  const tx = pose.x - o.x,
    ty = cy - o.y,
    tz = pose.z - o.z;
  const along = tx * d.x + ty * d.y + tz * d.z;
  if (along < -1.5 || along > maxT + 1.5) return null;
  const px = tx - d.x * along,
    py = ty - d.y * along,
    pz = tz - d.z * along;
  if (px * px + py * py + pz * pz > 2.0 * 2.0) return null;

  const c = pose.crouch;
  const vx = pose.vx ?? 0,
    vz = pose.vz ?? 0;
  const sp = Math.hypot(vx, vz);
  const run = Math.min(1, sp / RUN_FULL_SPEED) * (1 - c);
  headC.x = pose.x + (sp > 1e-3 ? (vx / sp) * RUN_HEAD_FORWARD * run : 0);
  headC.y = pose.y + HITBOX.headOffsetStand + (HITBOX.headOffsetCrouch - HITBOX.headOffsetStand) * c - RUN_HEAD_DROP * run;
  headC.z = pose.z + (sp > 1e-3 ? (vz / sp) * RUN_HEAD_FORWARD * run : 0);
  const ht = raySphere(o, d, headC, HITBOX.headRadius, maxT);
  const top = HITBOX.bodyTopStand + (HITBOX.bodyTopCrouch - HITBOX.bodyTopStand) * c;
  const bt = rayVerticalCapsule(o, d, pose.x, pose.z, pose.y + HITBOX.bodyBottom, pose.y + top, HITBOX.bodyRadius, maxT);
  if (ht < 0 && bt < 0) return null;
  if (ht >= 0 && (bt < 0 || ht <= bt + 0.08)) return { t: ht, head: true };
  return { t: bt, head: false };
};

/** Trace one bullet: map occlusion first, then every candidate hitbox. */
export const traceShot = (
  phys: PhysicsWorld,
  shooter: SimPlayer,
  targets: Iterable<SimPlayer>,
  poseOf: (p: SimPlayer) => HitboxPose,
  origin: Vec3,
  dir: Vec3,
  range: number,
): ShotTrace => {
  const mapHit = phys.castRay(origin, dir, range);
  let bestT = mapHit ? mapHit.toi : range;
  let victim: SimPlayer | null = null;
  let head = false;
  for (const p of targets) {
    if (p === shooter || !p.alive) continue;
    const pose = poseOf(p);
    if (!pose.alive) continue;
    const r = hitTestPose(pose, origin, dir, bestT);
    if (r && r.t < bestT) {
      bestT = r.t;
      victim = p;
      head = r.head;
    }
  }
  const point = { x: origin.x + dir.x * bestT, y: origin.y + dir.y * bestT, z: origin.z + dir.z * bestT };
  const normal = victim
    ? { x: -dir.x, y: -dir.y, z: -dir.z }
    : mapHit
      ? mapHit.normal
      : { x: -dir.x, y: -dir.y, z: -dir.z };
  return { t: bestT, point, normal, victim, headshot: head, hit: victim !== null || mapHit !== null };
};

/**
 * Airborne time before `spread.air` applies. `grounded` flickers for a tick or two on steps,
 * ramps and lips; `airTime` (already replicated in the self state) rides those out, so a player
 * is only "in the air" for accuracy after ~4.5 ticks off the ground (a jump sets it past this at once).
 */
export const AIR_SPREAD_DELAY = TICK_DT * 4.5;

/** Total cone half-angle for the player's current weapon state. */
export const currentSpread = (p: SimPlayer, w: WeaponDef): number => {
  // The first round after a pause uses a tighter base cone (tap-firing is accurate).
  let s = (w.spread.hip + (w.spread.ads - w.spread.hip) * p.ads) * (p.sprayIndex === 0 ? w.spread.firstShot : 1);
  const speed = Math.hypot(p.vel.x, p.vel.z);
  const moveFrac = clamp(speed / MOVE.walkSpeed, 0, 1.4);
  s += w.spread.move * moveFrac * (1 - 0.6 * p.ads);
  if (!p.grounded && p.airTime > AIR_SPREAD_DELAY) s += w.spread.air;
  if (p.grounded && p.crouch > 0.5 && !p.sliding) s *= 0.8;
  s += p.bloom * (1 - 0.5 * p.ads);
  return Math.min(s, w.spread.max + w.spread.air);
};

/** Per-pellet jitter on a fixed pattern (cone units): enough to avoid a rigid stamp, small enough to stay reliable. */
const PATTERN_JITTER = 0.1;

/**
 * Deterministic pellet direction inside the cone. Uses (seed, shotIndex,
 * pellet) hashing so the same shot reproduces on any host. With a
 * `pattern` (cone-radius units, see `WeaponDef.pelletPattern`) the pellet
 * takes its fixed slot, the whole pattern rotated per shot plus a small jitter.
 */
export const pelletDirection = (
  yaw: number,
  pitch: number,
  spread: number,
  seed: number,
  shotIndex: number,
  pellet: number,
  out: Vec3,
  pattern?: readonly (readonly [number, number])[],
): Vec3 => {
  const sy = Math.sin(yaw),
    cy = Math.cos(yaw),
    sp = Math.sin(pitch),
    cp = Math.cos(pitch);
  // forward, right, up basis
  const fx = -sy * cp,
    fy = sp,
    fz = -cy * cp;
  const rx = cy,
    rz = -sy;
  const ux = sy * sp,
    uy = cp,
    uz = cy * sp;
  const cone = Math.tan(spread);
  let ox: number, oy: number;
  const slot = pattern ? pattern[pellet % pattern.length] : undefined;
  if (slot) {
    const rot = hash01(seed, shotIndex, 1009) * Math.PI * 2;
    const c = Math.cos(rot),
      s = Math.sin(rot);
    const jx = (hash01(seed, shotIndex, pellet * 2) - 0.5) * 2 * PATTERN_JITTER;
    const jy = (hash01(seed, shotIndex, pellet * 2 + 1) - 0.5) * 2 * PATTERN_JITTER;
    ox = (slot[0] * c - slot[1] * s + jx) * cone;
    oy = (slot[0] * s + slot[1] * c + jy) * cone;
  } else {
    const a = hash01(seed, shotIndex, pellet * 2) * Math.PI * 2;
    const r = cone * Math.sqrt(hash01(seed, shotIndex, pellet * 2 + 1));
    ox = Math.cos(a) * r;
    oy = Math.sin(a) * r;
  }
  out.x = fx + rx * ox + ux * oy;
  out.y = fy + uy * oy;
  out.z = fz + rz * ox + uz * oy;
  const l = Math.hypot(out.x, out.y, out.z);
  out.x /= l;
  out.y /= l;
  out.z /= l;
  return out;
};

