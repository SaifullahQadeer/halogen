import type RAPIER from "@dimforge/rapier3d-compat";
import { PLAYER } from "../constants";
import { vec3, type Vec3 } from "../math";
import { emptyInput, type InputCommand } from "../protocol";
import { WEAPONS, type Loadout, type WeaponId } from "../weapons";

export interface WeaponRuntime {
  id: WeaponId;
  ammo: number;
  /** Index into the weapon's `fireModes`. */
  mode: number;
}

/** Mutable authoritative player state (never sent as-is over the wire). */
export class SimPlayer {
  // Identity (seed drives deterministic spread; synced to predicting clients)
  seed: number;
  // Kinematics
  pos: Vec3 = vec3();
  vel: Vec3 = vec3();
  yaw = 0;
  pitch = 0;
  grounded = false;
  crouch = 0;
  sliding = false;
  slideTime = 0;
  slideCooldown = 0;
  sprinting = false;
  airTime = 0;
  jumpBuffer = 0;
  // Life
  alive = false;
  /**
   * In the world but not in the match yet (joined a live match and is picking a
   * team): never spawned, not alive, no respawn countdown, not a target, and not
   * counted for team balance. GameWorld.deploy() brings them in.
   */
  pending = false;
  health: number = PLAYER.maxHealth;
  respawnTimer = 0;
  protectedFor = 0;
  lastDamageAt = -999;
  /** attackerId → { damage, time } for assist credit. */
  damageLog = new Map<string, { dmg: number; time: number }>();
  // Weapons
  loadout: Loadout;
  /** The one gun this player carries. */
  gun: WeaponRuntime;
  cooldown = 0;
  reloadTimer = -1;
  drawTimer = 0;
  ads = 0;
  bloom = 0;
  recoilPitch = 0;
  recoilYaw = 0;
  shotIndex = 0;
  /** Rounds left in the current burst (burst fire mode). */
  burstLeft = 0;
  /** Consecutive rounds in the current spray (drives the recoil pattern; resets on a pause). */
  sprayIndex = 0;
  /** Seconds since the last round. */
  sinceShot = 10;
  /**
   * Buffered trigger pull (seconds left): a semi/burst pull made just before
   * the weapon is ready (pump cycle, reload end) fires as soon as it is,
   * instead of being dropped.
   */
  fireBuffer = 0;
  // Input edge detection
  prevButtons = 0;
  lastInput: InputCommand = emptyInput();
  lastInputSeq = 0;
  // Score
  kills = 0;
  deaths = 0;
  assists = 0;
  score = 0;
  /** Objective points: confirmed tags, flag captures. */
  points = 0;
  streak = 0;
  shotsFired = 0;
  shotsHit = 0;
  headshots = 0;

  constructor(
    readonly id: string,
    public name: string,
    /** Identity colour; in team modes the team (TEAM_COLORS), changed by GameWorld.setTeam / setMode. */
    public color: number,
    readonly isBot: boolean,
    loadout: Loadout,
    public collider: RAPIER.Collider,
    seed: number,
  ) {
    this.seed = seed;
    this.loadout = { ...loadout };
    this.gun = { id: loadout.weapon, ammo: WEAPONS[loadout.weapon].magSize, mode: 0 };
  }

  get weapon() {
    return WEAPONS[this.gun.id];
  }

  eyeHeight(): number {
    return PLAYER.standEye + (PLAYER.crouchEye - PLAYER.standEye) * this.crouch;
  }

  eye(out: Vec3 = vec3()): Vec3 {
    out.x = this.pos.x;
    out.y = this.pos.y + this.eyeHeight();
    out.z = this.pos.z;
    return out;
  }

  /** Ammo and fire mode of the guns put away (so swapping back keeps the rounds left). */
  held: Partial<Record<WeaponId, { ammo: number; mode: number }>> = {};

  /** Take another gun out: the one in hand is put away with its rounds, the new one has to be drawn. */
  switchWeapon(id: WeaponId) {
    if (id === this.gun.id) return;
    this.held[this.gun.id] = { ammo: this.gun.ammo, mode: this.gun.mode };
    const kept = this.held[id];
    this.loadout = { weapon: id };
    this.gun = { id, ammo: kept?.ammo ?? WEAPONS[id].magSize, mode: kept?.mode ?? 0 };
    this.drawTimer = WEAPONS[id].drawTime;
    this.reloadTimer = -1;
    this.cooldown = 0;
    this.fireBuffer = 0;
    this.burstLeft = 0;
    this.sprayIndex = 0;
    this.ads = 0;
  }

  applyLoadout(l: Loadout) {
    this.loadout = { ...l };
    this.gun = { id: l.weapon, ammo: WEAPONS[l.weapon].magSize, mode: 0 };
  }
}
