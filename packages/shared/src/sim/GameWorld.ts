import { isTeamMode, killsScore, MODES, type MatchMode } from "../modes";
import { Objectives } from "./Objectives";
import { LAG_HISTORY_SECONDS, MAX_REWIND_TICKS, PENDING_COLOR, PLAYER, TICK_DT, TICK_RATE, TEAM_COLORS, teamIndex } from "../constants";
import { getMap } from "../maps";
import type { MapDef } from "../maps/types";
import { distance, Rng, vec3, type Vec3 } from "../math";
import {
  Btn,
  type GameEvent,
  type ImpactInfo,
  type InputCommand,
  type MatchPhase,
  type MatchSettings,
  type PlayerSnapshot,
  type WorldSnapshot,
} from "../protocol";
import { DEFAULT_RULE_INDEX, encodeRules, NORMAL_RULES, resolveRules, type Rules } from "../rules";
import { falloffScale, isValidLoadout, LOADOUT_WEAPONS, WEAPONS, type Loadout, type FireMode, type WeaponId } from "../weapons";
import { currentSpread, LagHistory, pelletDirection, traceShot, type HitboxPose } from "./Combat";
import { simulateMovement, syncCollider } from "./Movement";
import { PhysicsWorld } from "./PhysicsWorld";
import { SimPlayer } from "./SimPlayer";

/**
 * Reload progress for views (HUD bar, viewmodel), -1 when not reloading.
 * Shell-fed weapons report the tube filling: (shells loaded + current
 * shell's progress) / magSize, so `frac(reload × magSize)` is the phase of
 * the shell going in now (0 during the initial lift).
 */
export const reloadProgress = (p: SimPlayer): number => {
  if (p.reloadTimer < 0) return -1;
  const w = p.weapon;
  const sr = w.shellReload;
  if (!sr) return Math.min(1, Math.max(0, 1 - p.reloadTimer / w.reloadTime));
  const phase = Math.min(1, Math.max(0, 1 - p.reloadTimer / sr.perShell));
  return Math.min(1, (p.gun.ammo + Math.min(phase, 0.999)) / w.magSize);
};

export interface AddPlayerOptions {
  id: string;
  name: string;
  isBot: boolean;
  loadout: Loadout;
  color: number;
  /**
   * Join without spawning (a live match joined from a room card / arena code):
   * the player waits on the team-pick screen until deploy(). Team modes show
   * them in PENDING_COLOR; free-for-all keeps `color`.
   */
  pending?: boolean;
}

/** Where pending players are parked: far below every map, out of sight and out of the way. */
const PARK_Y = -100;

const SCORE_KILL = 100;
const SCORE_HEADSHOT_BONUS = 25;
const SCORE_ASSIST = 50;
const ASSIST_MIN_DAMAGE = 35;
const ASSIST_WINDOW = 10;
/**
 * How long (s) a semi/burst trigger pull is held while the weapon is not yet
 * ready. Whole ticks. Without it, a click a few ms early in a pump cycle was
 * silently dropped, so spam-clicking a shotgun fired only every other cycle.
 */
const TRIGGER_BUFFER = 12 * TICK_DT;

/**
 * Authoritative match simulation. Host-agnostic: the browser runs it for
 * single-player and the Colyseus room runs the very same class online.
 */
export class GameWorld {
  readonly map: MapDef;
  readonly physics: PhysicsWorld;
  readonly players = new Map<string, SimPlayer>();
  readonly history = new LagHistory(LAG_HISTORY_SECONDS * TICK_RATE);
  tick = 0;
  time = 0;
  phase: MatchPhase = "live";
  timeLeft: number;
  winnerId: string | null = null;
  /** Team kill totals [red, blue] (team modes). */
  teamKills: [number, number] = [0, 0];
  /** Tags, control points and flags of the current mode. */
  readonly objectives: Objectives;
  private events: GameEvent[] = [];
  /**
   * Damage from shots fired this tick, applied only once every shooter has fired (see `step`):
   * simultaneous trades are decided by the shots, not by who is first in the player map.
   * Null outside `step` (client prediction applies nothing to other players anyway).
   */
  private deferred: { attacker: SimPlayer; victim: SimPlayer; amount: number; head: boolean }[] | null = null;
  private readonly rng: Rng;
  private seedCounter = 1;
  private readonly eyeTmp = vec3();
  private readonly dirTmp = vec3();

  readonly settings: MatchSettings;

  constructor(settings: MatchSettings, seed = 1) {
    this.settings = { ...settings };
    this.map = getMap(settings.mapId);
    this.physics = new PhysicsWorld(this.map);
    this.rng = new Rng(seed);
    this.objectives = new Objectives({
      players: this.players,
      map: this.map,
      mode: () => this.settings.mode,
      teamOf: (p) => this.teamOf(p),
      groundAt: (x, z) => this.physics.groundBelow({ x, y: 1.5, z }, 3),
      emit: (e) => this.emit(e),
      score: (team, amount, player) => this.objectiveScore(team, amount, player),
    });
    // A world that starts live (offline, quick play) has its objectives from the first tick.
    this.objectives.reset();
    this.timeLeft = settings.timeLimit;
  }

  // ── Roster ──────────────────────────────────────────────────────────
  addPlayer(o: AddPlayerOptions): SimPlayer {
    if (this.players.has(o.id)) throw new Error(`Duplicate player id ${o.id}`);
    const loadout = isValidLoadout(o.loadout) ? o.loadout : { weapon: "vanta" as const };
    const collider = this.physics.createPlayerCollider();
    // Team modes: join the smaller team unless the caller already chose a team colour.
    // Pending players belong to no team until they deploy.
    let color = o.color;
    if (isTeamMode(this.settings.mode)) {
      if (o.pending) color = PENDING_COLOR;
      else if (teamIndex(color) < 0) color = TEAM_COLORS[this.smallerTeam()];
    }
    const p = new SimPlayer(o.id, o.name, color, o.isBot, loadout, collider, this.seedCounter++ * 7919);
    this.players.set(p.id, p);
    if (o.pending) this.park(p);
    else this.spawn(p);
    return p;
  }

  /**
   * Team (0 red, 1 blue) with fewer players in the match; ties go to red.
   * Pending players and `except` are not counted.
   */
  smallerTeam(except?: SimPlayer): 0 | 1 {
    let red = 0;
    let blue = 0;
    for (const q of this.players.values()) {
      if (q === except || q.pending) continue;
      const t = teamIndex(q.color);
      if (t === 0) red++;
      else if (t === 1) blue++;
    }
    return red <= blue ? 0 : 1;
  }

  /** Players in the match (everyone but pending players). */
  activeCount(): number {
    let n = 0;
    for (const p of this.players.values()) if (!p.pending) n++;
    return n;
  }

  /**
   * A pending player enters the match: team modes put them on `team` (anything
   * but 0 | 1 → the smaller team), free-for-all keeps their identity colour.
   * They spawn on their own side with the usual spawn protection and a spawn
   * event. Returns false (and does nothing) unless the player is pending.
   */
  deploy(id: string, team?: number): boolean {
    const p = this.players.get(id);
    if (!p || !p.pending) return false;
    if (isTeamMode(this.settings.mode)) p.color = TEAM_COLORS[team === 0 || team === 1 ? team : this.smallerTeam(p)];
    p.pending = false;
    this.spawn(p, true);
    return true;
  }

  /** Take a player out of the match (pending): not alive, no respawn, parked below the map. */
  private park(p: SimPlayer) {
    p.pending = true;
    p.alive = false;
    p.respawnTimer = 0;
    p.health = this.rules.maxHealth;
    p.protectedFor = 0;
    p.pos.x = 0;
    p.pos.y = PARK_Y;
    p.pos.z = 0;
    p.vel.x = p.vel.y = p.vel.z = 0;
    p.crouch = 0;
    p.sliding = false;
    p.sprinting = false;
    p.grounded = false;
    p.ads = 0;
    p.reloadTimer = -1;
    p.fireBuffer = 0;
    p.burstLeft = 0;
    p.damageLog.clear();
    syncCollider(p);
  }

  /** Team index (0 red, 1 blue) in team modes, -1 otherwise. */
  teamOf(p: SimPlayer): number {
    return isTeamMode(this.settings.mode) ? teamIndex(p.color) : -1;
  }

  sameTeam(a: SimPlayer, b: SimPlayer): boolean {
    const t = this.teamOf(a);
    return a !== b && t >= 0 && t === this.teamOf(b);
  }

  removePlayer(id: string) {
    const p = this.players.get(id);
    if (!p) return;
    this.physics.removeCollider(p.collider);
    this.players.delete(id);
  }

  // ── Tick ────────────────────────────────────────────────────────────
  /**
   * Advance one fixed tick. Every command simulates exactly one tick of its
   * player (the usercmd model), which is what lets clients predict exactly:
   *  - no command for a player → that player is held this tick (timers run);
   *  - an array of commands → several ticks for that player (server catch-up).
   */
  step(inputs: ReadonlyMap<string, InputCommand | readonly InputCommand[]>): GameEvent[] {
    this.tick++;
    this.time += TICK_DT;
    const dt = TICK_DT;

    if (this.phase === "live" && this.settings.timeLimit > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - dt);
      if (this.timeLeft <= 0) this.endMatch(this.leader());
    }

    // Shots fired this tick resolve against the same world state; damage lands at the end.
    this.deferred = [];

    // 1) Movement for everyone (extra catch-up commands also fire weapons in order).
    const active = new Map<SimPlayer, { cmd: InputCommand; pressed: number }>();
    for (const p of this.players.values()) {
      const raw = inputs.get(p.id);
      const cmds: readonly InputCommand[] = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw as InputCommand];
      if (!p.alive) {
        const last = cmds[cmds.length - 1];
        if (last) {
          p.yaw = last.yaw;
          p.pitch = last.pitch;
          p.lastInput = last;
          p.lastInputSeq = last.seq;
          p.prevButtons = last.buttons;
        }
        // Pending (picking a team): commands are acknowledged, nothing else happens.
        if (p.pending) continue;
        p.respawnTimer -= dt;
        // Live matches and the pre-match lobby respawn; the results screen holds the dead.
        if (p.respawnTimer <= 0 && this.phase !== "ended") this.spawn(p);
        continue;
      }
      for (let i = 0; i < cmds.length; i++) {
        const cmd = cmds[i];
        const pressed = cmd.buttons & ~p.prevButtons;
        p.lastInput = cmd;
        p.lastInputSeq = cmd.seq;
        this.movePlayer(p, cmd, pressed, dt);
        if (i < cmds.length - 1) {
          this.updateWeapons(p, cmd, pressed, dt);
          p.prevButtons = cmd.buttons;
        } else {
          active.set(p, { cmd, pressed });
        }
      }
      if (p.pos.y < -20) this.kill(p, null, p.gun.id, false);
    }

    // 2) Record hitboxes for lag compensation.
    this.history.record(this.tick, this.players.values());

    // 3) Weapons & combat.
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const a = active.get(p);
      if (a) {
        this.updateWeapons(p, a.cmd, a.pressed, dt);
        p.prevButtons = a.cmd.buttons;
      }
      this.updateVitals(p, dt);
    }

    // 4) Apply the damage of every shot fired this tick (both sides of a trade can die).
    const hits = this.deferred;
    this.deferred = null;
    for (const h of hits) this.applyDamage(h.attacker, h.victim, h.amount, h.head);
    // 5) Tags, points and flags.
    if (this.phase === "live") this.objectives.update(dt, this.time);
    const out = this.events;
    this.events = [];
    return out;
  }

  private emit(e: GameEvent) {
    this.events.push(e);
  }

  /** The private-match rules in force (damage, speed, health...): option indices, see rules.ts. */
  ruleIndex: number[] = [...DEFAULT_RULE_INDEX];
  rules: Rules = NORMAL_RULES;

  setRules(index: readonly number[]) {
    this.ruleIndex = [...index];
    this.rules = resolveRules(index);
    // Everybody starts the next life with the new health; people already alive keep theirs (up to the new maximum).
    for (const p of this.players.values()) p.health = Math.min(p.health, this.rules.maxHealth);
  }

  private movePlayer(p: SimPlayer, cmd: InputCommand, pressed: number, dt: number) {
    simulateMovement(p, cmd, pressed, dt, this.physics, (e, v) => {
      if (e === "land") this.emit({ type: "land", player: p.id, speed: v ?? 0 });
      else this.emit({ type: e, player: p.id });
    }, this.rules);
  }

  /**
   * Client-side prediction: advance a single player by one tick with exactly
   * the server's movement + weapon rules, without touching match time.
   * Events (shots, reloads, jumps) are returned when `emit` is true and
   * discarded during reconciliation replays.
   */
  predictTick(id: string, cmd: InputCommand, emit: boolean): GameEvent[] {
    const p = this.players.get(id);
    if (!p || !p.alive) return [];
    const start = this.events.length;
    const pressed = cmd.buttons & ~p.prevButtons;
    p.lastInput = cmd;
    p.lastInputSeq = cmd.seq;
    this.movePlayer(p, cmd, pressed, TICK_DT);
    this.updateWeapons(p, cmd, pressed, TICK_DT);
    p.protectedFor = Math.max(0, p.protectedFor - TICK_DT);
    p.prevButtons = cmd.buttons;
    const out = this.events.splice(start);
    return emit ? out : [];
  }

  /**
   * Begin a fresh match in place (online intermission → next round). Pending
   * players stay pending (still on the team-pick screen) with their stats reset.
   */
  restartMatch() {
    this.phase = "live";
    this.winnerId = null;
    this.teamKills = [0, 0];
    this.timeLeft = this.settings.timeLimit;
    for (const p of this.players.values()) {
      p.kills = p.deaths = p.assists = p.score = p.streak = p.points = 0;
      p.shotsFired = p.shotsHit = p.headshots = 0;
    }
    for (const p of this.players.values()) if (!p.pending) this.spawn(p, true);
    this.objectives.reset();
    this.emit({ type: "match", phase: "live", winnerId: null });
  }

  /**
   * Leave the pre-match lobby: scores and stats reset, everyone respawns on
   * their team's side, the clock starts and a "match" live event goes out.
   */
  startMatch() {
    this.restartMatch();
  }

  /**
   * Pre-match lobby (phase "waiting"): nobody can fire or take damage and the
   * clock is frozen at the full time limit. Everyone respawns on their team's
   * side. Scores and stats of the last match stay visible until startMatch().
   * Pending players join the lobby like any member: team modes deal them onto
   * the smaller team one by one (they can switch with setTeam as usual).
   */
  enterWaiting() {
    this.phase = "waiting";
    this.winnerId = null;
    this.timeLeft = this.settings.timeLimit;
    this.objectives.clear();
    for (const p of this.players.values()) {
      if (!p.pending) continue;
      if (isTeamMode(this.settings.mode)) p.color = TEAM_COLORS[this.smallerTeam(p)];
      p.pending = false;
    }
    for (const p of this.players.values()) this.spawn(p, true);
    this.emit({ type: "match", phase: "waiting", winnerId: null });
  }

  /**
   * Team modes: move a player to team 0 (red) or 1 (blue). In the lobby they
   * respawn on their new side at once. Returns false when nothing changed.
   */
  setTeam(id: string, team: number): boolean {
    const p = this.players.get(id);
    if (!p || p.pending || !isTeamMode(this.settings.mode) || (team !== 0 && team !== 1)) return false;
    if (teamIndex(p.color) === team) return false;
    p.color = TEAM_COLORS[team];
    if (this.phase === "waiting") this.spawn(p, true);
    return true;
  }

  /**
   * Switch between "tdm" and "ffa" (lobby). Team mode deals everyone onto
   * alternating teams in roster order (red first); free-for-all hands out
   * `ffaColors` in roster order. Pending players (none while waiting) stay
   * pending: neutral in team mode, an identity colour in free-for-all.
   */
  setMode(mode: MatchMode, ffaColors: readonly number[]) {
    if (mode === this.settings.mode) return;
    const wasTeam = isTeamMode(this.settings.mode);
    this.settings.mode = mode;
    this.objectives.clear();
    // Two team modes (or two free-for-all modes) keep everyone where they are.
    if (wasTeam === isTeamMode(mode)) return;
    let i = 0;
    const n = [0, 0];
    for (const p of this.players.values()) {
      if (p.pending && isTeamMode(mode)) {
        p.color = PENDING_COLOR;
      } else if (isTeamMode(mode)) {
        const t = n[0] <= n[1] ? 0 : 1;
        p.color = TEAM_COLORS[t];
        n[t]++;
      } else {
        p.color = ffaColors.length ? ffaColors[i++ % ffaColors.length] : p.color;
      }
    }
    if (this.phase === "waiting") for (const p of this.players.values()) if (!p.pending) this.spawn(p, true);
  }

  /** Kill/time limits (lobby). Outside a live match the clock shows the new limit. */
  setLimits(killLimit: number, timeLimit: number) {
    this.settings.killLimit = killLimit;
    this.settings.timeLimit = timeLimit;
    if (this.phase !== "live") this.timeLeft = timeLimit;
  }

  // ── Weapons ─────────────────────────────────────────────────────────
  private updateWeapons(p: SimPlayer, cmd: InputCommand, pressed: number, dt: number) {
    // Keys 1-5 / the wheel: take the wanted gun out (any time you are alive).
    if (cmd.weapon !== undefined && p.alive && !p.pending) {
      const want = LOADOUT_WEAPONS[cmd.weapon];
      if (want && want !== p.gun.id) p.switchWeapon(want);
    }
    const w = p.weapon;
    const rt = p.gun;
    const shell = w.shellReload;
    p.cooldown = Math.max(-dt, p.cooldown - dt);
    p.drawTimer = Math.max(0, p.drawTimer - dt);
    p.sinceShot = Math.min(10, p.sinceShot + dt);
    p.fireBuffer = Math.max(0, p.fireBuffer - dt);
    // A short pause resets the spray: the next round is a "first shot" again.
    if (p.sinceShot > Math.max(0.3, w.fireInterval * 2.2) && p.burstLeft === 0) p.sprayIndex = 0;

    // Fire mode selector.
    if (pressed & Btn.FireMode && w.fireModes.length > 1 && p.burstLeft === 0) {
      rt.mode = (rt.mode + 1) % w.fireModes.length;
      this.emit({ type: "firemode", player: p.id, weapon: w.id, mode: w.fireModes[rt.mode] });
    }

    const mode = w.fireModes[rt.mode] ?? w.fireModes[0];
    const pulled = (pressed & Btn.Fire) !== 0;
    // Semi/burst: remember a pull made a moment before the gun is ready.
    if (pulled && mode !== "auto") p.fireBuffer = TRIGGER_BUFFER;

    // Reload progress.
    if (p.reloadTimer >= 0) {
      p.reloadTimer -= dt;
      if (shell) {
        // One shell per step (whole ticks; the epsilon keeps float error from adding a tick).
        if (p.reloadTimer <= 1e-6) {
          rt.ammo = Math.min(w.magSize, rt.ammo + 1);
          this.emit({ type: "shell", player: p.id, weapon: w.id, ammo: rt.ammo });
          if (rt.ammo < w.magSize) p.reloadTimer += shell.perShell * this.rules.reloadSpeed;
          else {
            p.reloadTimer = -1;
            p.cooldown = Math.max(p.cooldown, shell.end);
            this.emit({ type: "reloadend", player: p.id, weapon: w.id, interrupted: false });
          }
        }
      } else if (p.reloadTimer <= 0) {
        rt.ammo = w.magSize;
        p.reloadTimer = -1;
      }
    }
    const startReload = () => {
      if (p.reloadTimer >= 0 || rt.ammo >= w.magSize || p.drawTimer > 0) return;
      p.burstLeft = 0;
      if (shell) {
        p.reloadTimer = (shell.start + shell.perShell) * this.rules.reloadSpeed;
        this.emit({ type: "reload", player: p.id, weapon: w.id, shells: w.magSize - rt.ammo });
      } else {
        p.reloadTimer = w.reloadTime * this.rules.reloadSpeed;
        this.emit({ type: "reload", player: p.id, weapon: w.id });
      }
    };
    if (pressed & Btn.Reload) startReload();

    // Shell-by-shell: the trigger cuts the reload short (the shot follows once the gun is back up).
    if (shell && p.reloadTimer >= 0 && rt.ammo > 0 && p.fireBuffer > 0 && this.phase === "live") {
      p.reloadTimer = -1;
      p.cooldown = Math.max(p.cooldown, shell.interrupt);
      // Hold the pull until the gun is ready, including a pump cycle still running
      // (reload pressed right after a shot): otherwise the reload is cut and the shot lost.
      p.fireBuffer = Math.max(p.fireBuffer, p.cooldown + dt);
      this.emit({ type: "reloadend", player: p.id, weapon: w.id, interrupted: true });
    }

    // Aim down sights.
    const wantAds = (cmd.buttons & Btn.Ads) !== 0 && !p.sprinting && p.reloadTimer < 0 && !p.sliding;
    const adsRate = dt / w.adsTime;
    p.ads = wantAds ? Math.min(1, p.ads + adsRate) : Math.max(0, p.ads - adsRate * 1.4);

    // Fire.
    const canFire = this.phase === "live" && !p.sprinting && p.drawTimer <= 0 && p.reloadTimer < 0;
    if (!canFire) p.burstLeft = 0;
    // A fresh pull, or one buffered during the last few ticks of the cycle.
    const trigger = pulled || p.fireBuffer > 0;
    // Cooldowns are whole ticks; the epsilon keeps float error from adding a tick.
    const ready = p.cooldown <= 1e-6;
    if (mode === "burst" && trigger && p.burstLeft === 0 && canFire && ready && rt.ammo > 0) p.burstLeft = w.burst.count;
    const wantsFire = mode === "auto" ? (cmd.buttons & Btn.Fire) !== 0 : mode === "burst" ? p.burstLeft > 0 || trigger : trigger;
    if (wantsFire && canFire && ready) {
      p.fireBuffer = 0;
      if (rt.ammo <= 0) {
        p.burstLeft = 0;
        if (pulled) this.emit({ type: "dryfire", player: p.id });
        startReload();
      } else {
        this.fire(p, cmd, mode);
        if (rt.ammo === 0) {
          p.burstLeft = 0;
          startReload();
        }
      }
    }

    // Recovery: full when idle, partial while still firing (caps the climb so a
    // long spray settles into a controllable band instead of running away).
    p.bloom = Math.max(0, p.bloom - w.spread.recovery * dt);
    const spraying = p.sinceShot < w.fireInterval * 1.5 + dt || p.burstLeft > 0;
    const k = Math.exp(-w.recoil.recovery * (spraying ? w.recoil.sustain : 1) * dt);
    p.recoilPitch *= k;
    p.recoilYaw *= k;
  }

  private fire(p: SimPlayer, cmd: InputCommand, mode: FireMode) {
    const w = p.weapon;
    const rt = p.gun;
    let interval = w.fireInterval;
    if (mode === "burst" && p.burstLeft > 0) {
      p.burstLeft--;
      interval = p.burstLeft > 0 ? w.burst.interval : w.burst.delay;
    }
    // Fire-rate rule: shorter gaps, still whole ticks.
    if (this.rules.fireRate !== 1) interval = Math.max(TICK_DT, Math.round((interval * TICK_RATE) / this.rules.fireRate) / TICK_RATE);
    // Intervals are whole ticks: no sub-tick carry (it made the first gap of a spray a tick short).
    p.cooldown = Math.max(p.cooldown, 0) + interval;
    if (!this.rules.infiniteAmmo) rt.ammo--;
    p.protectedFor = 0;
    p.shotsFired++;

    const origin = p.eye(this.eyeTmp);
    const spread = currentSpread(p, w, this.rules.jumpAccuracy);
    const aimYaw = p.yaw + p.recoilYaw;
    const aimPitch = p.pitch + p.recoilPitch;
    const rewind = this.rewindTickFor(cmd);
    const poseOf = (t: SimPlayer): HitboxPose =>
      (rewind !== null ? this.historyPose(rewind, t.id) : undefined) ?? {
        x: t.pos.x,
        y: t.pos.y,
        z: t.pos.z,
        crouch: t.crouch,
        alive: t.alive,
        vx: t.vel.x,
        vz: t.vel.z,
        slide: t.sliding ? 1 : 0,
      };

    const impacts: ImpactInfo[] = [];
    const damage = new Map<SimPlayer, { amount: number; head: boolean }>();
    for (let i = 0; i < w.pellets; i++) {
      const dir = pelletDirection(aimYaw, aimPitch, spread, p.seed, p.shotIndex, i, this.dirTmp, w.pelletPattern);
      const tr = traceShot(this.physics, p, this.players.values(), poseOf, origin, dir, w.range);
      impacts.push({ point: tr.point, normal: tr.normal, playerId: tr.victim?.id ?? null, headshot: tr.headshot, hit: tr.hit });
      if (tr.victim) {
        const amount = w.damage * (tr.headshot ? w.headMultiplier : 1) * falloffScale(w, tr.t);
        const d = damage.get(tr.victim) ?? { amount: 0, head: false };
        d.amount += amount;
        d.head ||= tr.headshot;
        damage.set(tr.victim, d);
      }
    }
    p.shotIndex++;

    // Recoil: a fixed, learnable pattern per weapon with only a small random
    // part, softened while aiming down sights or crouched. Deterministic, so
    // server and client prediction agree exactly.
    const jitter = Math.sin(p.shotIndex * 12.9898 + p.seed) * 43758.5453;
    const j = jitter - Math.floor(jitter);
    const control = (1 - 0.25 * p.ads) * (p.grounded && p.crouch > 0.5 && !p.sliding ? 0.85 : 1);
    const pat = w.recoil.pattern;
    const side = pat.length ? pat[p.sprayIndex % pat.length] : 0;
    p.recoilPitch = Math.min(w.recoil.max, p.recoilPitch + w.recoil.pitch * (0.95 + 0.1 * j) * control);
    p.recoilYaw += (side + (j - 0.5) * 0.3) * w.recoil.yaw * control;
    p.recoilYaw = Math.max(-w.recoil.max * 0.5, Math.min(w.recoil.max * 0.5, p.recoilYaw));
    p.bloom = Math.min(w.spread.max, p.bloom + w.spread.perShot * (1 - 0.4 * p.ads));
    p.sprayIndex++;
    p.sinceShot = 0;

    this.emit({ type: "shot", shooter: p.id, weapon: w.id, origin: { ...origin }, impacts });

    if (damage.size > 0) {
      p.shotsHit++;
      let anyHead = false;
      for (const [victim, d] of damage) {
        anyHead ||= d.head;
        if (this.deferred) this.deferred.push({ attacker: p, victim, amount: d.amount, head: d.head });
        else this.applyDamage(p, victim, d.amount, d.head);
      }
      if (anyHead) p.headshots++;
    }
  }

  private rewindTickFor(cmd: InputCommand): number | null {
    if (cmd.viewTick === undefined || !Number.isFinite(cmd.viewTick)) return null;
    const back = this.tick - cmd.viewTick;
    if (back <= 0) return null;
    return this.tick - Math.min(back, MAX_REWIND_TICKS);
  }

  /** Hitbox pose at a (possibly fractional) past tick, interpolated between recorded ticks. */
  private historyPose(tick: number, id: string): HitboxPose | undefined {
    const t0 = Math.floor(tick);
    const a = this.history.get(t0, id);
    const f = tick - t0;
    if (!a || f < 1e-3) return a;
    const b = this.history.get(t0 + 1, id);
    if (!b || !b.alive || !a.alive) return a;
    // Don't blend across teleports (respawns).
    if (Math.abs(b.x - a.x) + Math.abs(b.z - a.z) > 3) return f < 0.5 ? a : b;
    const lerpV = (u: number | undefined, v: number | undefined) => (u ?? 0) + ((v ?? 0) - (u ?? 0)) * f;
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f, crouch: a.crouch + (b.crouch - a.crouch) * f, alive: true, vx: lerpV(a.vx, b.vx), vz: lerpV(a.vz, b.vz), slide: lerpV(a.slide, b.slide) };
  }

  // ── Damage, death, spawning ─────────────────────────────────────────
  applyDamage(attacker: SimPlayer, victim: SimPlayer, raw: number, headshot: boolean) {
    if (!victim.alive || victim.protectedFor > 0 || this.phase !== "live") return;
    if (this.sameTeam(attacker, victim)) return; // no friendly fire
    if (this.rules.headshotsOnly && !headshot) return;
    const amount = Math.max(1, Math.round(raw * this.rules.damage));
    victim.health -= amount;
    victim.lastDamageAt = this.time;
    if (attacker !== victim) {
      const log = victim.damageLog.get(attacker.id) ?? { dmg: 0, time: 0 };
      log.dmg += amount;
      log.time = this.time;
      victim.damageLog.set(attacker.id, log);
    }
    this.emit({
      type: "damage",
      attacker: attacker.id,
      victim: victim.id,
      amount,
      headshot,
      health: Math.max(0, victim.health),
      from: attacker.eye(),
    });
    if (victim.health <= 0) this.kill(victim, attacker, attacker.gun.id, headshot);
  }

  private kill(victim: SimPlayer, killer: SimPlayer | null, weapon: WeaponId, headshot: boolean) {
    victim.alive = false;
    victim.health = 0;
    // Lobby falls (the only way to die while waiting) don't count.
    if (this.phase === "live") victim.deaths++;
    victim.streak = 0;
    victim.respawnTimer = PLAYER.respawnTime * this.rules.respawn;
    victim.vel.x = victim.vel.y = victim.vel.z = 0;
    victim.sliding = false;
    victim.sprinting = false;
    victim.ads = 0;
    victim.reloadTimer = -1;
    victim.fireBuffer = 0;

    if (killer && killer !== victim) {
      if (this.rules.healOnKill > 0 && killer.alive) killer.health = Math.min(this.rules.maxHealth, killer.health + this.rules.maxHealth * this.rules.healOnKill);
      killer.kills++;
      killer.streak++;
      const team = this.teamOf(killer);
      if (team >= 0 && killsScore(this.settings.mode)) this.teamKills[team]++;
      killer.score += SCORE_KILL + (headshot ? SCORE_HEADSHOT_BONUS : 0);
    }
    for (const [aid, rec] of victim.damageLog) {
      if (killer && aid === killer.id) continue;
      const a = this.players.get(aid);
      if (a && rec.dmg >= ASSIST_MIN_DAMAGE && this.time - rec.time <= ASSIST_WINDOW) {
        a.assists++;
        a.score += SCORE_ASSIST;
        this.emit({ type: "assist", player: a.id, victim: victim.id });
      }
    }
    victim.damageLog.clear();
    this.emit({
      type: "kill",
      killer: killer?.id ?? victim.id,
      victim: victim.id,
      weapon,
      headshot,
      streak: killer && killer !== victim ? killer.streak : 0,
    });
    // Tags drop, flags fall (also for a fall out of the arena).
    if (this.phase === "live") this.objectives.onDeath(victim, this.time);
    if (killer && killer !== victim && killsScore(this.settings.mode)) {
      const team = this.teamOf(killer);
      if (team >= 0 ? this.teamKills[team] >= this.settings.killLimit : killer.kills >= this.settings.killLimit) this.endMatch(team >= 0 ? this.leader() : killer);
    }
  }

  /** Score from an objective: a team's total (team modes) and the player's own points; ends the match at the limit. */
  private objectiveScore(team: number, amount: number, player: SimPlayer | null) {
    if (this.phase !== "live") return;
    if (team === 0 || team === 1) this.teamKills[team] += amount;
    if (player) {
      player.points += amount;
      player.score += amount * 5;
    }
    const info = MODES[this.settings.mode];
    const limit = info.limit(this.settings.killLimit);
    if (info.team) {
      if (Math.max(this.teamKills[0], this.teamKills[1]) >= limit) this.endMatch(this.leader());
    } else if (player && player.points >= limit) this.endMatch(player);
  }

  /** A useful place for a bot to head for in objective modes (null: just roam). */
  objectiveGoalFor(p: SimPlayer): Vec3 | null {
    return this.objectives.goalFor(p);
  }

  /** `home`: team modes pick only spawns on the team's own side (lobby, match start). */
  private spawn(p: SimPlayer, home = false) {
    p.held = {};
    p.gun.ammo = WEAPONS[p.gun.id].magSize;
    const s = this.pickSpawn(p, home || this.phase === "waiting");
    p.pos = { ...s.pos };
    p.vel = vec3();
    p.yaw = s.yaw;
    p.pitch = 0;
    p.crouch = 0;
    p.sliding = false;
    p.sprinting = false;
    p.grounded = true;
    p.airTime = 0;
    p.alive = true;
    p.health = this.rules.maxHealth;
    p.protectedFor = PLAYER.spawnProtection;
    p.drawTimer = p.weapon.drawTime * 0.6;
    p.reloadTimer = -1;
    p.cooldown = 0;
    p.fireBuffer = 0;
    p.burstLeft = 0;
    p.ads = 0;
    p.bloom = 0;
    p.recoilPitch = p.recoilYaw = 0;
    p.lastDamageAt = -999;
    p.damageLog.clear();
    syncCollider(p);
    this.emit({ type: "spawn", player: p.id, pos: { ...p.pos }, yaw: p.yaw });
  }

  /** Prefer spawns far from (and out of sight of) living enemies. */
  private pickSpawn(p: SimPlayer, homeOnly = false) {
    const enemies = [...this.players.values()].filter((o) => o !== p && o.alive && !this.sameTeam(o, p));
    const team = this.teamOf(p);
    // Red holds the west half (or the east when the map says so), blue the other.
    const redWest = this.map.redSide !== "east";
    const isHome = (x: number) => team >= 0 && ((team === 0) === redWest ? x < -2 : x > 2);
    const strict = homeOnly && team >= 0 && this.map.spawns.some((s) => isHome(s.pos.x));
    let best = this.map.spawns[0];
    let bestScore = -Infinity;
    const eye = vec3();
    for (const s of this.map.spawns) {
      if (strict && !isHome(s.pos.x)) continue;
      let minD = 60;
      let seen = false;
      eye.x = s.pos.x;
      eye.y = s.pos.y + PLAYER.standEye;
      eye.z = s.pos.z;
      for (const e of enemies) {
        const d = distance(s.pos, e.pos);
        minD = Math.min(minD, d);
        if (!seen && d < 45 && this.physics.lineClear(e.eye(), eye)) seen = true;
      }
      const home = isHome(s.pos.x) ? 14 : 0;
      // Don't stack on a living player (several spawn in the same tick at match start).
      let crowded = false;
      for (const o of this.players.values()) {
        if (o !== p && o.alive && Math.abs(o.pos.x - s.pos.x) + Math.abs(o.pos.z - s.pos.z) < 1.5) {
          crowded = true;
          break;
        }
      }
      const score = minD - (seen ? 25 : 0) - (crowded ? 30 : 0) + home + this.rng.next() * 8;
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    return best;
  }

  private updateVitals(p: SimPlayer, dt: number) {
    p.protectedFor = Math.max(0, p.protectedFor - dt);
    if (this.rules.regen > 0 && p.health < this.rules.maxHealth && this.time - p.lastDamageAt > PLAYER.regenDelay) {
      p.health = Math.min(this.rules.maxHealth, p.health + PLAYER.regenPerSecond * this.rules.regen * dt);
    }
  }

  // ── Match ───────────────────────────────────────────────────────────
  leader(): SimPlayer | null {
    let best: SimPlayer | null = null;
    // Team modes: the top scorer of the leading team.
    const lead = isTeamMode(this.settings.mode) ? (this.teamKills[0] >= this.teamKills[1] ? 0 : 1) : -1;
    const byKills = MODES[this.settings.mode].kind === "kills";
    const rank = (p: SimPlayer) => (byKills ? p.kills : p.points * 1000 + p.kills);
    for (const p of this.players.values()) {
      if (p.pending || (lead >= 0 && this.teamOf(p) !== lead)) continue;
      if (!best || rank(p) > rank(best) || (rank(p) === rank(best) && p.score > best.score)) best = p;
    }
    return best;
  }

  private endMatch(winner: SimPlayer | null) {
    if (this.phase === "ended") return;
    this.phase = "ended";
    this.winnerId = winner?.id ?? null;
    this.emit({ type: "match", phase: "ended", winnerId: this.winnerId });
  }

  // ── Views ───────────────────────────────────────────────────────────
  snapshotPlayer(p: SimPlayer): PlayerSnapshot {
    const w = p.weapon;
    return {
      id: p.id,
      name: p.name,
      color: p.color,
      isBot: p.isBot,
      pos: { ...p.pos },
      vel: { ...p.vel },
      yaw: p.yaw,
      pitch: p.pitch,
      crouch: p.crouch,
      grounded: p.grounded,
      sliding: p.sliding,
      sprinting: p.sprinting,
      alive: p.alive,
      pending: p.pending,
      health: p.health,
      respawnIn: p.alive ? 0 : Math.max(0, p.respawnTimer),
      protectedFor: p.protectedFor,
      weapon: w.id,
      loadout: { ...p.loadout },
      ammo: p.gun.ammo,
      fireMode: w.fireModes[p.gun.mode] ?? w.fireModes[0],
      reload: reloadProgress(p),
      draw: w.drawTime > 0 ? 1 - p.drawTimer / w.drawTime : 1,
      ads: p.ads,
      spread: currentSpread(p, w, this.rules.jumpAccuracy),
      recoilPitch: p.recoilPitch,
      recoilYaw: p.recoilYaw,
      kills: p.kills,
      deaths: p.deaths,
      assists: p.assists,
      score: p.score,
      points: p.points,
      streak: p.streak,
      shotsFired: p.shotsFired,
      shotsHit: p.shotsHit,
      headshots: p.headshots,
      lastInputSeq: p.lastInputSeq,
    };
  }

  snapshot(): WorldSnapshot {
    return {
      tick: this.tick,
      time: this.time,
      phase: this.phase,
      timeLeft: this.timeLeft,
      killLimit: MODES[this.settings.mode].limit(this.settings.killLimit),
      winnerId: this.winnerId,
      mode: this.settings.mode,
      teamScores: [this.teamKills[0], this.teamKills[1]],
      players: [...this.players.values()].map((p) => this.snapshotPlayer(p)),
      objectives: this.objectives.snapshot(),
      rules: encodeRules(this.ruleIndex),
      maxHealth: this.rules.maxHealth,
    };
  }

  /** Eye position helper for hosts (e.g. bots, spectators). */
  eyeOf(id: string): Vec3 | null {
    const p = this.players.get(id);
    return p ? p.eye() : null;
  }

  dispose() {
    this.physics.dispose();
    this.players.clear();
  }
}
