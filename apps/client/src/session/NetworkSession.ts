import type { Room } from "@colyseus/sdk";
import {
  applySelf,
  DEFAULT_MATCH,
  GameWorld,
  hitTestPose,
  lerp,
  lerpAngle,
  Msg,
  NET,
  NET_FLAG,
  Q,
  TICK_RATE,
  WEAPON_INDEX,
  WEAPONS,
  unpackSelf,
  type EventBatch,
  type GameEvent,
  type InputCommand,
  decodeRules,
  type LobbySettings,
  type Loadout,
  type MatchMode,
  type ObjectiveSnapshot,
  isMode,
  type MatchPhase,
  type MatchSettings,
  type PlayerSnapshot,
  type SelfState,
  type SimPlayer,
  type WeaponId,
  type WorldSnapshot,
} from "@halogen/shared";
import type { NetStats, Session } from "./Session";

/** Decoded public state of one player at one server tick. */
interface Remote {
  name: string;
  color: number;
  isBot: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  crouch: number;
  flags: number;
  health: number;
  weapon: WeaponId;
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  points: number;
  acc: number;
  ping: number;
}

interface Frame {
  tick: number;
  players: Map<string, Remote>;
}

interface Meta {
  phase: MatchPhase;
  timeLeft: number;
  nextMatchIn: number;
  killLimit: number;
  winnerId: string;
  roomName: string;
  mode: MatchMode;
  teamScores: [number, number];
  hostId: string;
  objectives: ObjectiveSnapshot[];
  rules: string;
  maxHealth: number;
  /** Lobby rooms only (undefined in quick-play rooms). */
  lobby: LobbySettings | undefined;
}

// Loosely-typed view of the schema-decoded room state (decoded by reflection).
interface NetPlayerState {
  name: string;
  color: number;
  isBot: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  crouch: number;
  flags: number;
  health: number;
  weapon: number;
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  points?: number;
  acc: number;
  ping: number;
}
interface NetObjectiveState {
  kind: number;
  x: number;
  y: number;
  z: number;
  team: number;
  progress: number;
  held: boolean;
  carrier: string;
  label: string;
}
interface ArenaStateView {
  mapId: string;
  roomName: string;
  tick: number;
  phase: string;
  timeLeft: number;
  nextMatchIn: number;
  killLimit: number;
  scoreLimit?: number;
  winnerId: string;
  mode?: string;
  scoreA?: number;
  scoreB?: number;
  timeLimit?: number;
  lobby?: boolean;
  hostId?: string;
  rules?: string;
  maxHealth?: number;
  botFill?: number;
  botDifficulty?: string;
  players: { forEach(cb: (p: NetPlayerState, id: string) => void): void };
  objectives?: { forEach(cb: (o: NetObjectiveState, id: string) => void): void };
}

const MAX_FRAMES = 60;
const MAX_PENDING = 180;

/**
 * Online session over Colyseus.
 *
 * - Local player: predicted every tick by a one-player GameWorld running the
 *   exact server rules; reconciled against the authoritative Msg.Self state
 *   (apply acked state → replay unacked inputs), with the visual error
 *   smoothed out over a few frames.
 * - Remote players: interpolated `interpTicks` behind a smoothed estimate of
 *   the server clock; that render tick is sent with every input so the
 *   server rewinds hitboxes to exactly what this client saw.
 * - Remote events (shots, kills, spawns) are replayed at their server tick so
 *   effects line up with the interpolated avatars; local feedback (damage,
 *   hit markers) is applied immediately.
 */
export class NetworkSession implements Session {
  readonly canPause = false;
  readonly online = true;
  readonly localId: string;
  readonly settings: MatchSettings;
  readonly title: string;
  onConnection?: (state: "unstable" | "restored" | "lost", detail?: string) => void;

  private readonly pred: GameWorld;
  private readonly me: SimPlayer;
  private pending: InputCommand[] = [];
  private frames: Frame[] = [];
  private scheduled: { t: number; e: GameEvent }[] = [];
  private immediate: GameEvent[] = [];
  private latestSelf: SelfState | null = null;
  private meta: Meta;
  private clockBase = -1;
  private clockAt = 0;
  private interpExtra = 0;
  private visual = { x: 0, y: 0, z: 0 };
  private ticksSinceSend = 0;
  private closed = false;
  private stats = { corrections: 0, underruns: 0, bytes: 0 };
  private statsOut: NetStats = { ping: 0, corrections: 0, interpMs: 0, underruns: 0, pending: 0, kbps: 0 };
  private statsAt = performance.now();

  /** Join handshake: wait for the first full state before building the session. */
  static async attach(room: Room, loadout: Loadout): Promise<NetworkSession> {
    // Buffer anything the server sends before the first state arrives (e.g. our spawn event).
    const early = { events: [] as EventBatch[], self: null as number[] | null };
    const unbind = [
      room.onMessage(Msg.Event, (b: EventBatch[]) => early.events.push(...b)),
      room.onMessage(Msg.Self, (a: number[]) => (early.self = a)),
      room.onMessage(Msg.Ping, (t: number) => room.send(Msg.Pong, t)),
    ];
    // Also wait until the state lists us: the server mirrors a new player into the schema at
    // the next patch, so the join's full state never has the local player yet. Without it the
    // first snapshots know neither our team nor PlayerSnapshot.pending (a pickTeam joiner of a
    // live match would flash "Click to deploy" before the team pick). Costs ≤ one patch.
    const listsMe = (s: ArenaStateView) => {
      let found = false;
      s.players?.forEach((_p, id) => {
        if (id === room.sessionId) found = true;
      });
      return found;
    };
    const state = await new Promise<ArenaStateView>((resolve, reject) => {
      const s = room.state as unknown as ArenaStateView | undefined;
      if (s && s.mapId && listsMe(s)) {
        resolve(s);
        return;
      }
      const onState = (st: unknown) => {
        const v = st as ArenaStateView;
        if (!v || !v.mapId || !listsMe(v)) return;
        clearTimeout(timer);
        room.onStateChange.remove(onState);
        resolve(v);
      };
      const timer = setTimeout(() => {
        room.onStateChange.remove(onState);
        reject(new Error("Timed out waiting for match state"));
      }, 8000);
      room.onStateChange(onState);
    });
    for (const u of unbind) if (typeof u === "function") u();
    return new NetworkSession(room, state, loadout, early);
  }

  private constructor(
    private readonly room: Room,
    state: ArenaStateView,
    loadout: Loadout,
    early: { events: EventBatch[]; self: number[] | null },
  ) {
    this.localId = room.sessionId;
    this.settings = { ...DEFAULT_MATCH, mapId: state.mapId, killLimit: state.killLimit, botCount: 0 };
    this.title = state.roomName || "Online arena";
    this.meta = this.readMeta(state);
    // Prediction world: the local player only, same map & rules as the server.
    this.pred = new GameWorld({ ...this.settings, mode: "ffa", timeLimit: 0, killLimit: 1e9 }, 1);
    this.me = this.pred.addPlayer({ id: this.localId, name: "you", isBot: false, loadout, color: 0xffffff });
    this.me.alive = false; // until the server tells us where we are

    this.capture(state);
    this.receiveEvents(early.events);
    if (early.self) this.latestSelf = unpackSelf(early.self);
    room.onStateChange((s: unknown) => this.capture(s as ArenaStateView));
    room.onMessage(Msg.Self, (a: number[]) => {
      const s = unpackSelf(a);
      if (s && (!this.latestSelf || s.tick >= this.latestSelf.tick)) this.latestSelf = s;
    });
    room.onMessage(Msg.Event, (batches: EventBatch[]) => this.receiveEvents(batches));
    room.onMessage(Msg.Ping, (t: number) => room.send(Msg.Pong, t));
    room.onDrop(() => this.onConnection?.("unstable"));
    room.onReconnect(() => {
      this.attachByteCounter();
      this.onConnection?.("restored");
    });
    room.onLeave((code: number, reason?: string) => {
      if (this.closed) return;
      this.closed = true;
      this.onConnection?.("lost", reason || `Disconnected (code ${code})`);
    });
    room.onError((code: number, message?: string) => console.warn("[net] room error", code, message));
    this.attachByteCounter();
  }

  get map() {
    return this.pred.map;
  }
  get physics() {
    return this.pred.physics;
  }

  private attachByteCounter() {
    const ws = (this.room.connection?.transport as unknown as { ws?: { addEventListener?: (t: string, cb: (e: { data: unknown }) => void) => void } })?.ws;
    ws?.addEventListener?.("message", (e) => {
      const d = e.data as ArrayBuffer | string | { byteLength?: number; length?: number };
      this.stats.bytes += typeof d === "string" ? d.length : ((d as ArrayBuffer).byteLength ?? 0);
    });
  }

  // ── Incoming state ──────────────────────────────────────────────────
  private readMeta(s: ArenaStateView): Meta {
    const mode: MatchMode = isMode(s.mode) ? s.mode : "tdm";
    const objectives: ObjectiveSnapshot[] = [];
    s.objectives?.forEach((o, id) => {
      objectives.push({ id: Number(id), kind: o.kind === 0 ? "tag" : o.kind === 1 ? "point" : "flag", x: o.x / Q.pos, y: o.y / Q.pos, z: o.z / Q.pos, team: o.team, progress: o.progress / 255, held: o.held, carrier: o.carrier, label: o.label });
    });
    // Reuse the previous lobby object while nothing changed (snapshot() hands it out every frame).
    let lobby: LobbySettings | undefined;
    if (s.lobby) {
      const prev = this.meta?.lobby;
      const botDifficulty = s.botDifficulty === "easy" || s.botDifficulty === "hard" ? s.botDifficulty : "normal";
      const botFill = s.botFill ?? 0;
      const timeLimit = s.timeLimit ?? 0;
      lobby =
        prev && prev.mode === mode && prev.botFill === botFill && prev.botDifficulty === botDifficulty && prev.killLimit === s.killLimit && prev.timeLimit === timeLimit
          ? prev
          : { mode, botFill, botDifficulty, killLimit: s.killLimit, timeLimit };
    }
    return {
      phase: s.phase === "ended" ? "ended" : s.phase === "waiting" ? "waiting" : "live",
      timeLeft: s.timeLeft,
      nextMatchIn: s.nextMatchIn,
      killLimit: s.scoreLimit || s.killLimit,
      winnerId: s.winnerId,
      roomName: s.roomName,
      mode,
      teamScores: [s.scoreA ?? 0, s.scoreB ?? 0],
      hostId: s.hostId ?? "",
      objectives,
      rules: s.rules ?? "",
      maxHealth: s.maxHealth || 100,
      lobby,
    };
  }

  private capture(s: ArenaStateView) {
    const players = new Map<string, Remote>();
    s.players.forEach((p, id) => {
      players.set(id, {
        name: p.name,
        color: p.color,
        isBot: p.isBot,
        x: p.x / Q.pos,
        y: p.y / Q.pos,
        z: p.z / Q.pos,
        vx: p.vx / Q.vel,
        vy: p.vy / Q.vel,
        vz: p.vz / Q.vel,
        yaw: p.yaw / Q.ang,
        pitch: p.pitch / Q.ang,
        crouch: p.crouch / 255,
        flags: p.flags,
        health: p.health,
        weapon: WEAPON_INDEX[p.weapon] ?? "vanta",
        kills: p.kills,
        deaths: p.deaths,
        assists: p.assists,
        score: p.score,
        points: p.points ?? 0,
        acc: p.acc,
        ping: p.ping,
      });
    });
    const last = this.frames[this.frames.length - 1];
    if (last && s.tick <= last.tick) {
      last.players = players; // same tick re-sent: refresh
    } else {
      this.frames.push({ tick: s.tick, players });
      if (this.frames.length > MAX_FRAMES) this.frames.shift();
    }
    this.meta = this.readMeta(s);
    if (this.meta.rules !== this.rulesApplied) {
      this.rulesApplied = this.meta.rules;
      // The prediction world plays by the same rules as the server (speed, gravity, jump, slide...).
      this.pred.setRules(decodeRules(this.meta.rules));
    }
    this.syncClock(s.tick);
  }

  /** Smoothed estimate of the newest server tick, advancing at 60 Hz locally. */
  private syncClock(serverTick: number) {
    const now = performance.now();
    if (this.clockBase < 0) {
      this.clockBase = serverTick;
      this.clockAt = now;
      return;
    }
    const err = serverTick - this.serverTickNow(now);
    if (Math.abs(err) > 20) {
      this.clockBase = serverTick;
      this.clockAt = now;
    } else {
      this.clockBase += err * 0.08;
    }
  }

  private serverTickNow(now = performance.now()) {
    return this.clockBase + ((now - this.clockAt) * TICK_RATE) / 1000;
  }

  private renderTick() {
    return this.serverTickNow() - NET.interpTicks - this.interpExtra;
  }

  private receiveEvents(batches: EventBatch[]) {
    if (!Array.isArray(batches)) return;
    const me = this.localId;
    for (const b of batches) {
      for (const e of b.e) {
        const remoteVisual =
          (e.type === "shot" && e.shooter !== me) ||
          (e.type === "land" && e.player !== me) ||
          (e.type === "spawn" && e.player !== me) ||
          (e.type === "kill" && e.killer !== me && e.victim !== me);
        if (remoteVisual) this.scheduled.push({ t: b.t, e });
        else this.immediate.push(e);
      }
    }
  }

  // ── Tick ────────────────────────────────────────────────────────────
  tick(cmd: InputCommand): GameEvent[] {
    const out: GameEvent[] = [];
    if (this.closed) return out;
    const rt = this.renderTick();
    cmd.viewTick = Math.round(rt * 100) / 100;
    // Server phase before the replay: no shots predicted in the lobby ("waiting") or on the
    // results screen. The Self message and the patch that flips the phase are sent together.
    this.pred.phase = this.meta.phase;
    this.reconcile();

    this.pending.push(cmd);
    if (this.pending.length > MAX_PENDING) this.pending.shift();
    if (this.me.alive) {
      for (const e of this.pred.predictTick(this.localId, cmd, true)) {
        if (e.type === "shot") this.cosmeticHits(e, rt);
        out.push(e);
      }
    }

    if (++this.ticksSinceSend >= NET.sendEveryTicks) {
      this.ticksSinceSend = 0;
      this.room.send(Msg.Input, { cmds: this.pending.slice(-NET.redundancy) });
    }

    // Visual error decays ~12/s.
    const k = 0.82;
    this.visual.x *= k;
    this.visual.y *= k;
    this.visual.z *= k;

    // Remote events whose time has come (aligned with interpolation).
    if (this.scheduled.length) {
      const keep: { t: number; e: GameEvent }[] = [];
      for (const s of this.scheduled) {
        if (s.t <= rt + 0.5) out.push(s.e);
        else keep.push(s);
      }
      this.scheduled = keep;
      // Never let a stalled clock hold events forever.
      if (this.scheduled.length > 200) out.push(...this.scheduled.splice(0).map((s) => s.e));
    }
    if (this.immediate.length) {
      out.push(...this.immediate);
      this.immediate = [];
    }
    this.updateStats();
    return out;
  }

  /** Apply the newest authoritative self-state and replay unacknowledged inputs. */
  private reconcile() {
    const s = this.latestSelf;
    if (!s) return;
    this.latestSelf = null;
    const wasAlive = this.me.alive;
    const bx = this.me.pos.x,
      by = this.me.pos.y,
      bz = this.me.pos.z;
    applySelf(this.me, s);
    this.pending = this.pending.filter((c) => c.seq > s.ack);
    if (!s.alive) {
      this.visual.x = this.visual.y = this.visual.z = 0;
      return;
    }
    for (const c of this.pending) this.pred.predictTick(this.localId, c, false);
    if (wasAlive) {
      const dx = bx - this.me.pos.x,
        dy = by - this.me.pos.y,
        dz = bz - this.me.pos.z;
      const err = Math.hypot(dx, dy, dz);
      if (err > 0.05) this.stats.corrections++;
      if (err < 2.5) {
        this.visual.x += dx;
        this.visual.y += dy;
        this.visual.z += dz;
      } else {
        this.visual.x = this.visual.y = this.visual.z = 0;
      }
    } else {
      this.visual.x = this.visual.y = this.visual.z = 0;
    }
  }

  /** Predicted shots stop at (and spark on) remote players we can see. */
  private cosmeticHits(e: Extract<GameEvent, { type: "shot" }>, rt: number) {
    const remotes = [...this.sampleAll(rt)].filter(([id, r]) => id !== this.localId && r.flags & NET_FLAG.alive);
    for (const imp of e.impacts) {
      const dx = imp.point.x - e.origin.x,
        dy = imp.point.y - e.origin.y,
        dz = imp.point.z - e.origin.z;
      const len = Math.hypot(dx, dy, dz) || 1;
      const dir = { x: dx / len, y: dy / len, z: dz / len };
      let best = len;
      let hitId: string | null = null;
      let head = false;
      for (const [id, r] of remotes) {
        // With the target's velocity: the server's run head drop / lean applies to moving targets.
        const h = hitTestPose({ x: r.x, y: r.y, z: r.z, crouch: r.crouch, alive: true, vx: r.vx, vz: r.vz, slide: r.flags & NET_FLAG.sliding ? 1 : 0 }, e.origin, dir, best);
        if (h && h.t < best) {
          best = h.t;
          hitId = id;
          head = h.head;
        }
      }
      if (hitId) {
        imp.point = { x: e.origin.x + dir.x * best, y: e.origin.y + dir.y * best, z: e.origin.z + dir.z * best };
        imp.normal = { x: -dir.x, y: -dir.y, z: -dir.z };
        imp.playerId = hitId;
        imp.headshot = head;
        imp.hit = true;
      }
    }
  }

  // ── Interpolation ───────────────────────────────────────────────────
  private sampleAll(rt: number): Map<string, Remote> {
    const f = this.frames;
    const out = new Map<string, Remote>();
    if (f.length === 0) return out;
    const newest = f[f.length - 1];
    if (rt >= newest.tick) {
      // Ran past the newest state: extrapolate briefly along velocity instead of freezing.
      const ahead = rt - newest.tick;
      this.underrunTick(ahead);
      if (ahead < 0.25) return newest.players;
      const s = Math.min(ahead, 6) / TICK_RATE;
      for (const [id, p] of newest.players) {
        if (!(p.flags & NET_FLAG.alive)) out.set(id, p);
        else out.set(id, { ...p, x: p.x + p.vx * s, z: p.z + p.vz * s, y: p.flags & NET_FLAG.grounded ? p.y : p.y + p.vy * s });
      }
      return out;
    }
    if (f.length === 1 || rt <= f[0].tick) return f[0].players;
    let i = f.length - 2;
    while (i > 0 && f[i].tick > rt) i--;
    const a = f[i],
      b = f[i + 1];
    if (rt <= a.tick) return a.players;
    const span = Math.max(1, b.tick - a.tick);
    const t = (rt - a.tick) / span;
    const dt = span / TICK_RATE;
    // Cubic Hermite through both positions and velocities: smooth curves, no corner snapping.
    const t2 = t * t,
      t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1,
      h10 = (t3 - 2 * t2 + t) * dt,
      h01 = -2 * t3 + 3 * t2,
      h11 = (t3 - t2) * dt;
    for (const [id, pb] of b.players) {
      const pa = a.players.get(id);
      if (!pa) {
        out.set(id, pb);
        continue;
      }
      const teleport = Math.abs(pa.x - pb.x) + Math.abs(pa.z - pb.z) > 3 || (pa.flags & NET_FLAG.alive) !== (pb.flags & NET_FLAG.alive);
      if (teleport) {
        out.set(id, t < 0.999 ? pa : pb);
        continue;
      }
      // Fall back to linear where velocity disagrees with displacement (collisions, landings).
      const disp = Math.hypot(pb.x - pa.x, pb.z - pa.z);
      const vAvg = (Math.hypot(pa.vx, pa.vz) + Math.hypot(pb.vx, pb.vz)) * 0.5 * dt;
      const smooth = Math.abs(disp - vAvg) < 0.25 + disp * 0.5;
      out.set(id, {
        ...pb,
        x: smooth ? h00 * pa.x + h10 * pa.vx + h01 * pb.x + h11 * pb.vx : lerp(pa.x, pb.x, t),
        y: smooth && (pa.flags & NET_FLAG.grounded) === 0 ? h00 * pa.y + h10 * pa.vy + h01 * pb.y + h11 * pb.vy : lerp(pa.y, pb.y, t),
        z: smooth ? h00 * pa.z + h10 * pa.vz + h01 * pb.z + h11 * pb.vz : lerp(pa.z, pb.z, t),
        vx: lerp(pa.vx, pb.vx, t),
        vy: lerp(pa.vy, pb.vy, t),
        vz: lerp(pa.vz, pb.vz, t),
        yaw: lerpAngle(pa.yaw, pb.yaw, t),
        pitch: lerp(pa.pitch, pb.pitch, t),
        crouch: lerp(pa.crouch, pb.crouch, t),
      });
    }
    return out;
  }

  private lastUnderrun = 0;
  private underrunTick(behind: number) {
    if (behind > 1.5) {
      const now = performance.now();
      if (now - this.lastUnderrun > 200) {
        this.stats.underruns++;
        this.lastUnderrun = now;
        // Buffer ran dry → render a little further in the past (adaptive jitter buffer).
        this.interpExtra = Math.min(6, this.interpExtra + 1);
      }
    }
  }

  snapshot(): WorldSnapshot {
    const rt = this.renderTick();
    const remotes = this.sampleAll(rt);
    const newest = this.frames[this.frames.length - 1]?.players;
    const players: PlayerSnapshot[] = [];
    const mine = newest?.get(this.localId);
    const local = this.pred.snapshotPlayer(this.me);
    local.pos.x += this.visual.x;
    local.pos.y += this.visual.y;
    local.pos.z += this.visual.z;
    local.name = mine?.name ?? "You";
    local.color = mine?.color ?? 0xff6a2b;
    local.kills = mine?.kills ?? 0;
    local.deaths = mine?.deaths ?? 0;
    local.assists = mine?.assists ?? 0;
    local.score = mine?.score ?? 0;
    local.points = mine?.points ?? 0;
    local.ping = mine?.ping ?? 0;
    // Picking a team (joined a live match with pickTeam): the prediction world never
    // spawns us (the server's Self state says not alive), so nothing is predicted.
    local.pending = mine ? (mine.flags & NET_FLAG.pending) !== 0 : false;
    players.push(local);
    for (const [id, r] of remotes) {
      if (id === this.localId) continue;
      const latest = newest?.get(id) ?? r;
      players.push({
        id,
        name: r.name,
        color: r.color,
        isBot: r.isBot,
        pos: { x: r.x, y: r.y, z: r.z },
        vel: { x: r.vx, y: r.vy, z: r.vz },
        yaw: r.yaw,
        pitch: r.pitch,
        crouch: r.crouch,
        grounded: (r.flags & NET_FLAG.grounded) !== 0,
        sliding: (r.flags & NET_FLAG.sliding) !== 0,
        sprinting: (r.flags & NET_FLAG.sprinting) !== 0,
        alive: (r.flags & NET_FLAG.alive) !== 0,
        pending: (latest.flags & NET_FLAG.pending) !== 0,
        health: r.health,
        respawnIn: 0,
        protectedFor: r.flags & NET_FLAG.protected ? 1 : 0,
        weapon: r.weapon,
        loadout: { weapon: "vanta" },
        ammo: 0,
        fireMode: WEAPONS[r.weapon as WeaponId]?.fireModes[0] ?? "semi",
        reload: r.flags & NET_FLAG.reloading ? 0.5 : -1,
        draw: 1,
        ads: r.flags & NET_FLAG.ads ? 1 : 0,
        spread: 0,
        recoilPitch: 0,
        recoilYaw: 0,
        // Scores come from the newest frame, not the interpolated one.
        kills: latest.kills,
        deaths: latest.deaths,
        assists: latest.assists,
        score: latest.score,
        points: latest.points ?? 0,
        streak: 0,
        shotsFired: latest.acc > 0 ? 100 : 0,
        shotsHit: latest.acc,
        headshots: 0,
        lastInputSeq: 0,
        ping: r.isBot ? undefined : latest.ping,
      });
    }
    return {
      tick: Math.floor(this.serverTickNow()),
      time: this.serverTickNow() / TICK_RATE,
      phase: this.meta.phase,
      timeLeft: this.meta.timeLeft,
      killLimit: this.meta.killLimit,
      winnerId: this.meta.winnerId || null,
      mode: this.meta.mode,
      teamScores: this.meta.teamScores,
      players,
      nextMatchIn: this.meta.nextMatchIn,
      hostId: this.meta.hostId || undefined,
      objectives: this.meta.objectives,
      rules: this.meta.rules,
      maxHealth: this.meta.maxHealth,
      lobby: this.meta.lobby,
    };
  }

  private updateStats() {
    const now = performance.now();
    if (now - this.statsAt < 1000) return;
    const secs = (now - this.statsAt) / 1000;
    const mine = this.frames[this.frames.length - 1]?.players.get(this.localId);
    this.statsOut = {
      ping: mine?.ping ?? 0,
      corrections: this.stats.corrections,
      interpMs: Math.round(((NET.interpTicks + this.interpExtra) * 1000) / TICK_RATE),
      underruns: this.stats.underruns,
      pending: this.pending.length,
      kbps: Math.round((this.stats.bytes / 1024 / secs) * 10) / 10,
    };
    // Slowly give back extra interpolation delay when the link is clean.
    if (this.stats.underruns === 0 && this.interpExtra > 0) this.interpExtra = Math.max(0, this.interpExtra - 0.5);
    this.stats = { corrections: 0, underruns: 0, bytes: 0 };
    this.statsAt = now;
  }

  netStats(): NetStats {
    return this.statsOut;
  }

  /** Lobby: switch to team 0 (red) or 1 (blue). The server ignores it outside a team-mode lobby. */
  setTeam(team: 0 | 1) {
    if (!this.closed) this.room.send(Msg.Team, { team });
  }

  /** Group lobby: mark ourselves ready / not ready (the host's Start needs every member ready). */
  setReady(ready: boolean) {
    if (!this.closed) this.room.send(Msg.Ready, { ready });
  }

  /** Group lobby: has this player pressed Ready (public schema flag)? */
  isReady(id: string): boolean {
    const players = (this.room.state as unknown as { players?: { get(id: string): { ready?: boolean } | undefined } }).players;
    return !!players?.get(id)?.ready;
  }

  /** Lobby host: move another player to team 0 (red) or 1 (blue). Ignored unless we host a waiting team lobby. */
  assignTeam(player: string, team: 0 | 1) {
    if (!this.closed) this.room.send(Msg.AssignTeam, { player, team });
  }

  /**
   * Pending (joined a live match with pickTeam): enter on team 0 (red) or 1 (blue);
   * omitted → the smaller team. Ignored by the server unless this seat is pending.
   */
  deploy(team?: 0 | 1) {
    if (!this.closed) this.room.send(Msg.Deploy, team === 0 || team === 1 ? { team } : {});
  }

  /** Lobby host: start the match (ignored for anyone else). */
  startMatch() {
    if (!this.closed) this.room.send(Msg.Start);
  }

  /** Lobby host: change settings while waiting (partial; clamped server-side). */
  setLobbySettings(s: Partial<LobbySettings>) {
    if (!this.closed) this.room.send(Msg.LobbySettings, s);
  }

  /** True when this client is the lobby host. */
  get isHost() {
    return this.meta.hostId === this.localId;
  }

  /** Arena code (room id) for inviting friends. */
  get roomId() {
    return this.room.roomId;
  }

  private rulesApplied = "";
  private detached = false;

  /** Hand the joined room back (to the group lobby) without leaving it. */
  detach() {
    this.detached = true;
    return this.room;
  }

  dispose() {
    this.closed = true;
    if (!this.detached) void this.room.leave(true).catch(() => undefined);
    this.pred.dispose();
  }
}
