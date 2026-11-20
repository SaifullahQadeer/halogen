import { PLAYER, TICK_DT } from "../constants";
import { angleDelta, clamp, Rng, type Vec3 } from "../math";
import { Btn, type BotDifficulty, type GameEvent, type InputCommand } from "../protocol";
import { WEAPONS, type Loadout, type WeaponId } from "../weapons";
import type { GameWorld } from "./GameWorld";
import { NavGraph } from "./NavGraph";
import type { SimPlayer } from "./SimPlayer";

interface DifficultyProfile {
  reaction: [number, number];
  /** Exponential aim-tracking rate (1/s). */
  turnRate: number;
  /** Base aim error (radians) at acquisition. */
  aimError: number;
  settle: number;
  /** Fire when aim is within targetAngularRadius × this. */
  fireCone: number;
  burst: [number, number];
  pause: [number, number];
  headChance: number;
  jumpChance: number;
  viewRange: number;
  /** A strafe run lasts this many seconds (a person commits to a direction, they don't twitch). */
  run: [number, number];
  /** Between runs the bot stands still this long (counter-strafe: this is when it shoots). */
  stop: [number, number];
  /** Chance to keep strafing the same way after a stop (otherwise it reverses). */
  keep: number;
  /** Top strafe speed as a fraction of running speed. */
  strafeSpeed: number;
  /** Strafe speed above which a new burst will not start (it waits for the stop). */
  fireSpeed: number;
  /** Fraction of the strafe speed kept while a burst is running. */
  fireMove: number;
  /** Chance a roaming bot heads for where an enemy probably is, instead of a random spot. */
  hunt: number;
  /** Chance to run for cover when hurt or nearly out of ammo (and it can find some). */
  cover: number;
  /** Seconds it waits in cover (healing, reloading) before coming back. */
  hold: [number, number];
}

const PROFILES: Record<BotDifficulty, DifficultyProfile> = {
  easy: { reaction: [0.65, 1.0], turnRate: 3.6, aimError: 0.15, settle: 1.1, fireCone: 3.2, burst: [0.15, 0.3], pause: [0.55, 0.95], headChance: 0.03, jumpChance: 0, viewRange: 40, run: [0.7, 1.5], stop: [0.5, 1.0], keep: 0.3, strafeSpeed: 0.5, fireSpeed: 0.1, fireMove: 0, hunt: 0.1, cover: 0.25, hold: [2, 3] },
  normal: { reaction: [0.34, 0.52], turnRate: 7, aimError: 0.07, settle: 0.6, fireCone: 1.8, burst: [0.25, 0.55], pause: [0.22, 0.45], headChance: 0.25, jumpChance: 0.06, viewRange: 65, run: [0.5, 1.1], stop: [0.3, 0.7], keep: 0.4, strafeSpeed: 0.6, fireSpeed: 0.25, fireMove: 0.25, hunt: 0.4, cover: 0.65, hold: [3, 5] },
  hard: { reaction: [0.18, 0.3], turnRate: 13, aimError: 0.03, settle: 0.42, fireCone: 1.3, burst: [0.4, 0.8], pause: [0.1, 0.22], headChance: 0.5, jumpChance: 0.1, viewRange: 85, run: [0.4, 0.9], stop: [0.15, 0.4], keep: 0.45, strafeSpeed: 0.8, fireSpeed: 0.4, fireMove: 0.4, hunt: 0.6, cover: 0.9, hold: [3.5, 5.5] },
};

const PREFERRED_RANGE: Record<WeaponId, number> = { vanta: 17, breaker: 4, ravager: 5, lance: 32, sting: 12, hornet: 9, mp40: 11 };

export const BOT_NAMES = ["Rook", "Vesper", "Kestrel", "Mako", "Jinx", "Orbit", "Talon", "Nyx", "Brass", "Quill", "Cinder", "Sable"];
export const PLAYER_COLORS = [0xff6a2b, 0x2fd6c5, 0xffd23f, 0xa78bfa, 0xf472b6, 0x60a5fa, 0x84cc16, 0xf87171, 0x34d399, 0xfbbf24];

interface BotState {
  id: string;
  path: number[];
  pathIdx: number;
  goal: number;
  stuckTimer: number;
  lastPos: Vec3;
  targetId: string | null;
  reaction: number;
  errYaw: number;
  errPitch: number;
  errAge: number;
  aimHead: boolean;
  strafeDir: number;
  /** Combat rhythm: strafe run, then stand still (and shoot). */
  phase: "move" | "stop";
  phaseTimer: number;
  /** Smoothed strafe / approach amplitudes (a person accelerates and stops, they don't flick). */
  strafeAmp: number;
  approachAmp: number;
  /** Range keeping with hysteresis: 1 closing in, -1 backing off, 0 holding. */
  range: -1 | 0 | 1;
  /** Cover: run to a spot the enemy can't see, wait there (heal, reload), come back. */
  coverState: "none" | "run" | "hold";
  coverUntil: number;
  coverMin: number;
  coverAfter: number;
  /** Who hurt us last (they jump the queue for targeting for a few seconds). */
  attackerId: string | null;
  attackerUntil: number;
  investigate: Vec3 | null;
  investigateUntil: number;
  burstTimer: number;
  firing: boolean;
  firePulse: boolean;
  crouchTimer: number;
  jumpCooldown: number;
  yaw: number;
  pitch: number;
  seq: number;
  thinkPhase: number;
}

/**
 * Server-side bot controller. Produces ordinary InputCommands so bots obey
 * exactly the same movement and weapon rules as human players.
 */
export class BotManager {
  readonly nav: NavGraph;
  private readonly bots = new Map<string, BotState>();
  private readonly rng: Rng;
  private profile: DifficultyProfile;
  private counter = 0;

  constructor(
    private readonly world: GameWorld,
    difficulty: BotDifficulty,
    seed = 1337,
  ) {
    this.nav = new NavGraph(world.physics, world.map);
    this.rng = new Rng(seed);
    this.profile = PROFILES[difficulty];
  }

  get count() {
    return this.bots.size;
  }

  /** Change the skill of every bot (lobby settings). */
  setDifficulty(difficulty: BotDifficulty) {
    this.profile = PROFILES[difficulty];
  }

  addBot(color: number, name?: string): SimPlayer {
    const id = `bot-${++this.counter}`;
    const roll = this.rng.next();
    const primary: WeaponId = roll < 0.45 ? "vanta" : roll < 0.62 ? "breaker" : roll < 0.8 ? "ravager" : "lance";
    // Small gun: mostly the pistol, sometimes an SMG.
    const sr = this.rng.next();
    const loadout: Loadout = { primary, secondary: sr < 0.2 ? "hornet" : sr < 0.4 ? "mp40" : "sting" };
    const p = this.world.addPlayer({ id, name: name ?? BOT_NAMES[(this.counter - 1) % BOT_NAMES.length], isBot: true, loadout, color });
    this.bots.set(id, this.freshState(id, p));
    return p;
  }

  removeBot(id: string) {
    this.bots.delete(id);
    this.world.removePlayer(id);
  }

  ids() {
    return [...this.bots.keys()];
  }

  private freshState(id: string, p: SimPlayer): BotState {
    return {
      id,
      path: [],
      pathIdx: 0,
      goal: -1,
      stuckTimer: 0,
      lastPos: { ...p.pos },
      targetId: null,
      reaction: 0,
      errYaw: 0,
      errPitch: 0,
      errAge: 0,
      aimHead: false,
      strafeDir: 1,
      phase: "stop",
      phaseTimer: 0,
      strafeAmp: 0,
      approachAmp: 0,
      range: 0,
      coverState: "none",
      coverUntil: 0,
      coverMin: 0,
      coverAfter: 0,
      attackerId: null,
      attackerUntil: 0,
      investigate: null,
      investigateUntil: 0,
      burstTimer: 0,
      firing: false,
      firePulse: false,
      crouchTimer: 0,
      jumpCooldown: 0,
      yaw: p.yaw,
      pitch: 0,
      seq: 0,
      thinkPhase: this.bots.size % 6,
    };
  }

  /** React to world events (gunfire is audible, damage reveals the attacker). */
  observe(events: readonly GameEvent[]) {
    for (const e of events) {
      if (e.type === "shot") {
        const shooter = this.world.players.get(e.shooter);
        for (const b of this.bots.values()) {
          if (b.id === e.shooter || b.targetId) continue;
          const me = this.world.players.get(b.id);
          if (!me?.alive || (shooter && this.world.sameTeam(shooter, me))) continue;
          const d = Math.hypot(me.pos.x - e.origin.x, me.pos.z - e.origin.z);
          if (d < 38) {
            b.investigate = { x: e.origin.x, y: e.origin.y - PLAYER.standEye, z: e.origin.z };
            b.investigateUntil = this.world.time + 5;
          }
        }
      } else if (e.type === "damage") {
        const b = this.bots.get(e.victim);
        if (b) {
          b.attackerId = e.attacker;
          b.attackerUntil = this.world.time + 3;
        }
        if (b && !b.targetId) {
          b.investigate = { x: e.from.x, y: e.from.y - PLAYER.standEye, z: e.from.z };
          b.investigateUntil = this.world.time + 4;
          b.path = [];
        }
      } else if (e.type === "spawn") {
        const b = this.bots.get(e.player);
        const p = this.world.players.get(e.player);
        if (b && p) Object.assign(b, this.freshState(b.id, p), { seq: b.seq, thinkPhase: b.thinkPhase });
      }
    }
  }

  /** Produce this tick's commands for every bot. */
  think(): Map<string, InputCommand> {
    const out = new Map<string, InputCommand>();
    for (const b of this.bots.values()) {
      const me = this.world.players.get(b.id);
      if (!me) continue;
      out.set(b.id, this.thinkOne(b, me));
    }
    return out;
  }

  private thinkOne(b: BotState, me: SimPlayer): InputCommand {
    const dt = TICK_DT;
    const P = this.profile;
    const rng = this.rng;
    b.seq++;
    const cmd: InputCommand = { seq: b.seq, moveX: 0, moveZ: 0, yaw: b.yaw, pitch: b.pitch, buttons: 0, slot: me.slot };
    if (!me.alive || this.world.phase !== "live") return cmd;

    // ── Perception (staggered at 10 Hz) ──
    const eye = me.eye();
    if ((this.world.tick + b.thinkPhase) % 6 === 0) {
      let best: SimPlayer | null = null;
      let bestScore = Infinity;
      for (const o of this.world.players.values()) {
        if (o === me || !o.alive || this.world.sameTeam(o, me)) continue;
        const d = Math.hypot(o.pos.x - me.pos.x, o.pos.y - me.pos.y, o.pos.z - me.pos.z);
        if (d > P.viewRange) continue;
        const toYaw = Math.atan2(-(o.pos.x - me.pos.x), -(o.pos.z - me.pos.z));
        const inFov = Math.abs(angleDelta(b.yaw, toYaw)) < 1.05 || d < 7;
        const attacker = o.id === b.attackerId && this.world.time < b.attackerUntil;
        if (!inFov && o.id !== b.targetId && !attacker) continue;
        const target = { x: o.pos.x, y: o.pos.y + o.eyeHeight() - 0.15, z: o.pos.z };
        if (!this.world.physics.lineClear(eye, target)) continue;
        // Closest first, but hurt enemies and whoever just shot us come first (finish the fight, answer fire).
        const score = d * (o.id === b.targetId ? 0.6 : 1) * (0.7 + (0.3 * o.health) / PLAYER.maxHealth) * (attacker ? 0.7 : 1);
        if (score < bestScore) {
          bestScore = score;
          best = o;
        }
      }
      if (best && best.id !== b.targetId) {
        b.targetId = best.id;
        b.reaction = rng.range(P.reaction[0], P.reaction[1]);
        const dist = Math.hypot(best.pos.x - me.pos.x, best.pos.z - me.pos.z);
        const amp = P.aimError * (1 + dist / 35);
        b.errYaw = (rng.next() - 0.5) * 2 * amp;
        b.errPitch = (rng.next() - 0.5) * amp;
        b.errAge = 0;
        b.aimHead = rng.next() < P.headChance;
        // Recognition: people stop for a moment when they spot an enemy, then fight.
        b.phase = "stop";
        b.phaseTimer = b.reaction * 0.8;
        b.strafeDir = rng.next() < 0.5 ? -1 : 1;
      } else if (!best && b.targetId) {
        const lost = this.world.players.get(b.targetId);
        if (lost?.alive) {
          b.investigate = { ...lost.pos };
          b.investigateUntil = this.world.time + 4;
          b.path = [];
        }
        b.targetId = null;
      }
      this.considerCover(b, me);
    }

    const target = b.targetId ? this.world.players.get(b.targetId) : undefined;
    if (target && !target.alive) b.targetId = null;
    const engaged = !!(target && target.alive);

    // ── Cover: leave it when healed and reloaded, when time is up, or when the enemy walks up to us ──
    const now = this.world.time;
    if (b.coverState === "hold") {
      const prim = me.weapons[0];
      const ready = me.health >= 90 && prim.ammo >= WEAPONS[prim.id].magSize * 0.9;
      if (now > b.coverUntil || (now > b.coverMin && ready)) this.endCover(b, target);
    }
    if (b.coverState !== "none" && engaged && Math.hypot(target!.pos.x - me.pos.x, target!.pos.z - me.pos.z) < 9) this.endCover(b, undefined);
    const covering = b.coverState !== "none";
    const fight = engaged && !covering;

    // ── Weapon management ──
    const w = me.weapon;
    const ammo = me.weapons[me.slot].ammo;
    if (covering) {
      if (me.slot === 1) cmd.slot = 0;
      const prim = me.weapons[0];
      if (b.coverState === "hold" && prim.ammo < WEAPONS[prim.id].magSize * 0.95 && me.reloadTimer < 0 && me.slot === 0) cmd.buttons |= Btn.Reload;
    } else if (engaged) {
      const dist = Math.hypot(target!.pos.x - me.pos.x, target!.pos.z - me.pos.z);
      const primary = me.weapons[0];
      if (me.slot === 0 && ammo === 0 && dist < 22) cmd.slot = 1;
      // A sniper rifle is useless up close: swap to the sidearm, and swap back once there is room.
      else if (me.slot === 0 && w.id === "lance" && dist < 8) cmd.slot = 1;
      else if (me.slot === 1 && primary.ammo > 0 && dist > (primary.id === "lance" ? 12 : 16)) cmd.slot = 0;
    } else {
      if (me.slot === 1 && me.weapons[0].ammo > 0) cmd.slot = 0;
      if (ammo < WEAPONS[w.id].magSize * 0.5 && me.reloadTimer < 0) cmd.buttons |= Btn.Reload;
    }

    // ── Aim ──
    let desiredYaw = b.yaw;
    let desiredPitch = 0;
    let moveDirX = 0,
      moveDirZ = 0,
      sprint = false;
    if (covering) {
      const wp = b.coverState === "run" ? this.followPath(b, me) : null;
      if (b.coverState === "run" && !wp) {
        b.coverState = "hold";
        b.coverUntil = now + rng.range(P.hold[0], P.hold[1]);
        b.coverMin = now + 1.5;
      }
      if (wp) {
        desiredYaw = Math.atan2(-(wp.x - me.pos.x), -(wp.z - me.pos.z));
        desiredPitch = clamp((wp.y - me.pos.y) * 0.05, -0.2, 0.2);
        moveDirX = wp.x - me.pos.x;
        moveDirZ = wp.z - me.pos.z;
        sprint = true;
      } else if (target) {
        // Behind cover: watch the corner the enemy will come from, crouched.
        desiredYaw = Math.atan2(-(target.pos.x - me.pos.x), -(target.pos.z - me.pos.z));
        cmd.buttons |= Btn.Crouch;
      } else cmd.buttons |= Btn.Crouch;
    } else if (engaged) {
      const t = target!;
      const aimY = t.pos.y + (b.aimHead ? t.eyeHeight() - 0.05 : t.eyeHeight() * 0.62);
      const dx = t.pos.x - eye.x,
        dy = aimY - eye.y,
        dz = t.pos.z - eye.z;
      const horiz = Math.hypot(dx, dz);
      b.errAge += dt;
      const settle = clamp(1 - b.errAge / P.settle, 0.22, 1);
      desiredYaw = Math.atan2(-dx, -dz) + b.errYaw * settle;
      desiredPitch = Math.atan2(dy, horiz) + b.errPitch * settle;
      // Small continuous wander keeps bots imperfect.
      b.errYaw += (rng.next() - 0.5) * P.aimError * 0.08;
      b.errPitch += (rng.next() - 0.5) * P.aimError * 0.04;
      b.errYaw = clamp(b.errYaw, -P.aimError * 2, P.aimError * 2);
      b.errPitch = clamp(b.errPitch, -P.aimError, P.aimError);
    } else {
      const wp = this.nextWaypoint(b, me);
      if (wp) {
        desiredYaw = Math.atan2(-(wp.x - me.pos.x), -(wp.z - me.pos.z));
        desiredPitch = clamp((wp.y - me.pos.y) * 0.05, -0.2, 0.2);
        moveDirX = wp.x - me.pos.x;
        moveDirZ = wp.z - me.pos.z;
        sprint = b.path.length - b.pathIdx > 3 && me.reloadTimer < 0;
      }
    }
    const k = 1 - Math.exp(-P.turnRate * dt);
    b.yaw += angleDelta(b.yaw, desiredYaw) * k;
    b.pitch += (desiredPitch - b.pitch) * k;
    cmd.yaw = b.yaw;
    cmd.pitch = b.pitch;

    // ── Combat movement & trigger ──
    if (fight) {
      const t = target!;
      const dist = Math.hypot(t.pos.x - me.pos.x, t.pos.z - me.pos.z);
      b.reaction -= dt;
      // Rhythm: a committed strafe run, then a stop; after the stop keep going the same way or reverse.
      b.phaseTimer -= dt;
      if (b.phaseTimer <= 0) {
        if (b.phase === "move") {
          b.phase = "stop";
          b.phaseTimer = rng.range(P.stop[0], P.stop[1]);
        } else {
          b.phase = "move";
          if (rng.next() >= P.keep) b.strafeDir *= -1;
          b.phaseTimer = rng.range(P.run[0], P.run[1]);
        }
      }
      const toX = (t.pos.x - me.pos.x) / (dist || 1),
        toZ = (t.pos.z - me.pos.z) / (dist || 1);
      // Range keeping with hysteresis (no forward/back flicker at the band edge).
      const pref = PREFERRED_RANGE[w.id];
      if (b.range === 0) {
        if (dist > pref + 6) b.range = 1;
        else if (dist < pref - 4) b.range = -1;
      } else if (b.range === 1 && dist < pref + 2) b.range = 0;
      else if (b.range === -1 && dist > pref - 1) b.range = 0;
      const approachWant = (b.range === 1 ? 1 : b.range === -1 ? -0.7 : 0) * (b.firing ? 0.5 : 1);
      b.approachAmp += (approachWant - b.approachAmp) * (1 - Math.exp(-6 * dt));
      // Strafe amplitude eases up and down (a quick ramp, a quick brake): a stop is a real stop.
      const strafeWant = b.phase === "move" ? P.strafeSpeed * (b.firing ? P.fireMove : 1) : 0;
      b.strafeAmp += (strafeWant - b.strafeAmp) * (1 - Math.exp(-(strafeWant > b.strafeAmp ? 6 : 12) * dt));
      moveDirX = -toZ * b.strafeDir * b.strafeAmp + toX * b.approachAmp;
      moveDirZ = toX * b.strafeDir * b.strafeAmp + toZ * b.approachAmp;
      // Don't strafe off ledges / into walls: if blocked ahead, stop and turn around.
      const dl = Math.hypot(moveDirX, moveDirZ);
      if (dl > 0.05) {
        const probe = { x: me.pos.x + (moveDirX / dl) * 1.2, y: me.pos.y + 0.6, z: me.pos.z + (moveDirZ / dl) * 1.2 };
        if (this.world.physics.groundBelow(probe, 1.3) === null || !this.world.physics.lineClear({ x: me.pos.x, y: me.pos.y + 0.6, z: me.pos.z }, probe)) {
          b.strafeDir *= -1;
          b.strafeAmp = 0;
          b.phase = "stop";
          b.phaseTimer = rng.range(0.15, 0.35);
          moveDirX = toX * b.approachAmp;
          moveDirZ = toZ * b.approachAmp;
        }
      }

      // Scope / ADS at range.
      const wantAds = (w.scoped && dist > 10) || (w.id === "vanta" && dist > 22);
      if (wantAds) cmd.buttons |= Btn.Ads;
      if (w.scoped && dist > 10) {
        moveDirX *= 0.4;
        moveDirZ *= 0.4;
      }
      b.crouchTimer -= dt;
      if (b.crouchTimer <= 0) b.crouchTimer = rng.range(1, 3) * (rng.next() < 0.25 ? -1 : 1);
      if (b.crouchTimer < 0 && dist > 15) cmd.buttons |= Btn.Crouch;
      b.jumpCooldown -= dt;
      if (b.jumpCooldown <= 0) {
        b.jumpCooldown = rng.range(1.5, 3.5);
        if (rng.next() < P.jumpChance && dist < 25 && !b.firing) cmd.buttons |= Btn.Jump;
      }

      // Trigger discipline.
      const aimDirYaw = Math.atan2(-(t.pos.x - eye.x), -(t.pos.z - eye.z));
      const err = Math.abs(angleDelta(b.yaw, aimDirYaw));
      const angular = Math.atan2(0.45, Math.max(dist, 1));
      const onTarget = err < angular * P.fireCone;
      const scopedReady = !w.scoped || dist <= 10 || me.ads > 0.9;
      if (b.reaction <= 0 && onTarget && scopedReady && me.drawTimer <= 0) {
        b.burstTimer -= dt;
        if (b.burstTimer <= 0) {
          if (!b.firing && Math.hypot(b.strafeAmp, b.approachAmp) > P.fireSpeed) {
            b.burstTimer = 0.04; // still strafing: wait for the stop before opening fire
          } else {
            b.firing = !b.firing;
            b.burstTimer = b.firing ? rng.range(P.burst[0], P.burst[1]) * (dist > 30 ? 0.5 : 1) : rng.range(P.pause[0], P.pause[1]);
          }
        }
        if (b.firing) {
          if (w.automatic) cmd.buttons |= Btn.Fire;
          else {
            b.firePulse = !b.firePulse;
            if (b.firePulse && me.cooldown <= 0) cmd.buttons |= Btn.Fire;
          }
        }
      }
    } else {
      b.firing = false;
    }

    // ── Translate world-space intent into local move axes ──
    const ml = Math.hypot(moveDirX, moveDirZ);
    if (ml > 1e-3) {
      const wx = moveDirX / ml,
        wz = moveDirZ / ml;
      const sy = Math.sin(cmd.yaw),
        cy = Math.cos(cmd.yaw);
      // In a fight the intent length is the speed (strafe ramps, stops); on a path it is full speed.
      const mag = fight ? Math.min(1, ml) : 1;
      cmd.moveZ = (wx * -sy + wz * -cy) * mag;
      cmd.moveX = (wx * cy + wz * -sy) * mag;
      if (sprint && cmd.moveZ > 0.7) cmd.buttons |= Btn.Sprint;
    }

    // ── Stuck handling ──
    const moved = Math.hypot(me.pos.x - b.lastPos.x, me.pos.z - b.lastPos.z);
    if (ml > (fight ? 0.3 : 1e-3) && moved < 0.02) {
      b.stuckTimer += dt;
      if (b.stuckTimer > 0.6) cmd.buttons |= Btn.Jump;
      if (b.stuckTimer > 1.6) {
        b.path = [];
        b.stuckTimer = 0;
        b.strafeDir *= -1;
      }
    } else {
      b.stuckTimer = Math.max(0, b.stuckTimer - dt * 2);
    }
    b.lastPos = { ...me.pos };
    return cmd;
  }

  /** A nav node near the closest living enemy, blurred by ~10 m so bots search an area rather than home in. */
  private huntGoal(me: SimPlayer): number {
    let foe: SimPlayer | null = null;
    let best = Infinity;
    for (const o of this.world.players.values()) {
      if (o === me || !o.alive || this.world.sameTeam(o, me)) continue;
      const d = Math.hypot(o.pos.x - me.pos.x, o.pos.z - me.pos.z);
      if (d < best) {
        best = d;
        foe = o;
      }
    }
    if (!foe || best < 14) return -1;
    return this.nav.nearest({ x: foe.pos.x + (this.rng.next() - 0.5) * 20, y: foe.pos.y, z: foe.pos.z + (this.rng.next() - 0.5) * 20 });
  }

  /** Hurt or nearly dry in a fight: run to the closest spot the enemy can't see (health regenerates out of combat). */
  private considerCover(b: BotState, me: SimPlayer) {
    const now = this.world.time;
    if (b.coverState !== "none" || now < b.coverAfter || !b.targetId) return;
    const t = this.world.players.get(b.targetId);
    if (!t || !t.alive) return;
    const dist = Math.hypot(t.pos.x - me.pos.x, t.pos.z - me.pos.z);
    const prim = me.weapons[0];
    // Hit once and the enemy is not on top of us: break contact now; badly hurt: run whatever the range.
    const hurt = me.health < 42 || (me.health < 66 && dist > 10);
    const dry = me.slot === 0 && prim.ammo <= WEAPONS[prim.id].magSize * 0.15 && dist > 9;
    if (!hurt && !dry) return;
    b.coverAfter = now + 3; // don't re-roll every tick
    if (this.rng.next() >= this.profile.cover) return;
    const node = this.findCover(me, t);
    if (node < 0) return;
    const start = this.nav.nearest(me.pos, this.world.physics);
    b.path = this.nav.path(start, node);
    b.pathIdx = 0;
    if (b.path.length === 0) return;
    b.coverState = "run";
    b.coverUntil = now + 7;
    b.firing = false;
  }

  private endCover(b: BotState, target: SimPlayer | undefined) {
    b.coverState = "none";
    b.coverAfter = this.world.time + 8;
    b.path = [];
    b.pathIdx = 0;
    // Come back looking for the fight, not wandering off.
    if (target?.alive) {
      b.investigate = { ...target.pos };
      b.investigateUntil = this.world.time + 4;
    }
  }

  /** Nearest nav node (within 14 m) that the enemy's eye cannot see, and that is not closer to the enemy. */
  private findCover(me: SimPlayer, t: SimPlayer): number {
    const nav = this.nav;
    const cand: { i: number; d: number }[] = [];
    for (let i = 0; i < nav.nodes.length; i++) {
      const n = nav.nodes[i];
      const d = Math.hypot(n.x - me.pos.x, n.z - me.pos.z);
      if (d < 2.5 || d > 14 || Math.abs(n.y - me.pos.y) > 2.5) continue;
      if (Math.hypot(n.x - t.pos.x, n.z - t.pos.z) < Math.hypot(me.pos.x - t.pos.x, me.pos.z - t.pos.z) - 1) continue;
      cand.push({ i, d });
    }
    cand.sort((a, c) => a.d - c.d);
    const eye = t.eye();
    for (let k = 0; k < Math.min(24, cand.length); k++) {
      const n = nav.nodes[cand[k].i];
      if (!this.world.physics.lineClear(eye, { x: n.x, y: n.y + 1.1, z: n.z })) return cand[k].i;
    }
    return -1;
  }

  /** Next node of the current path without ever picking a new goal (-> null when it is done). */
  private followPath(b: BotState, me: SimPlayer): Vec3 | null {
    const nav = this.nav;
    if (b.pathIdx >= b.path.length) return null;
    let n = nav.nodes[b.path[b.pathIdx]];
    while (n && Math.hypot(n.x - me.pos.x, n.z - me.pos.z) < 1.1 && Math.abs(n.y - me.pos.y) < 1.4) {
      b.pathIdx++;
      if (b.pathIdx >= b.path.length) return null;
      n = nav.nodes[b.path[b.pathIdx]];
    }
    return n ?? null;
  }

  private nextWaypoint(b: BotState, me: SimPlayer): Vec3 | null {
    const nav = this.nav;
    if (nav.nodes.length === 0) return null;
    if (b.pathIdx >= b.path.length) {
      // Pick a new goal: investigate a sound, otherwise roam to a random far node.
      let goal: number;
      if (b.investigate && this.world.time < b.investigateUntil) {
        goal = nav.nearest(b.investigate);
        b.investigate = null;
      } else if (this.rng.next() < this.profile.hunt && (goal = this.huntGoal(me)) >= 0) {
        // Hunting: head for where the nearest enemy probably is (a rough guess, not their exact spot).
      } else {
        goal = this.rng.int(0, nav.nodes.length);
        for (let tries = 0; tries < 4; tries++) {
          const n = nav.nodes[goal];
          if (Math.hypot(n.x - me.pos.x, n.z - me.pos.z) > 18) break;
          goal = this.rng.int(0, nav.nodes.length);
        }
      }
      const start = nav.nearest(me.pos, this.world.physics);
      b.path = nav.path(start, goal);
      b.pathIdx = 0;
      b.goal = goal;
      if (b.path.length === 0) return null;
    } else if (b.investigate && this.world.time < b.investigateUntil) {
      b.path = [];
      return this.nextWaypoint(b, me);
    }
    let n = nav.nodes[b.path[b.pathIdx]];
    while (n && Math.hypot(n.x - me.pos.x, n.z - me.pos.z) < 1.1 && Math.abs(n.y - me.pos.y) < 1.4) {
      b.pathIdx++;
      if (b.pathIdx >= b.path.length) return null;
      n = nav.nodes[b.path[b.pathIdx]];
    }
    return n ?? null;
  }
}
