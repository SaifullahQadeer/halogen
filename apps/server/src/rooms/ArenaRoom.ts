import { Room, type Client } from "@colyseus/core";
import {
  BotManager,
  Btn,
  DEFAULT_LOADOUT,
  DEFAULT_MATCH,
  GameWorld,
  decodeRules,
  encodeRules,
  isValidLoadout,
  LOADOUT_WEAPONS,
  MAPS,
  MAX_PLAYERS,
  botsToFill,
  isMode,
  isTeamMode,
  MODES,
  MAX_REWIND_TICKS,
  Msg,
  NET,
  NET_FLAG,
  PLAYER_COLORS,
  Q,
  ROOM_LIMITS,
  TICK_DT,
  WEAPON_INDEX,
  emptyInput,
  packSelf,
  type BotDifficulty,
  type CreateRoomOptions,
  type EventBatch,
  type GameEvent,
  type InputCommand,
  type JoinOptions,
  type LobbySettings,
  type MatchMode,
  type MatchSettings,
  type RoomMember,
  type RoomMeta,
} from "@halogen/shared";
import { getProfiles } from "../http/accounts";
import { ArenaState, NetObjective, NetPlayer } from "./schema";

/** Per-connection input buffer and bookkeeping. */
interface Seat {
  client: Client;
  queue: InputCommand[];
  lastSeq: number;
  /** After running dry, wait for a small cushion before consuming again (jitter buffer). */
  buffering: boolean;
  last: InputCommand;
  recvThisSecond: number;
  ping: number;
  /** Group lobby: pressed Ready (cleared when a match starts or the room returns to waiting). */
  ready: boolean;
  /** The signed-in or guest profile whose career this player's matches are added to. */
  profileId?: string;
}

const MAX_QUEUE = 10;
/** Commands kept queued before consumption resumes after running dry. */
const JITTER_CUSHION = 1;
const MAX_CMDS_PER_SEC = 100;
const NAME_RE = /[^\p{L}\p{N} _\-.]/gu;
/** Lobby metadata updates are batched over this window (joins/leaves arrive in bursts). */
const META_COALESCE_MS = 100;
/**
 * Event types only the acting player cares about — and that player already
 * predicted them locally, so the server never needs to send them.
 */
const PREDICTED_SELF_ONLY = new Set<GameEvent["type"]>(["reload", "shell", "reloadend", "dryfire", "jump", "slide", "firemode"]);
/** Edge-triggered buttons: if a command carrying one is dropped, the press moves to the next command. */
const EDGE_BUTTONS = Btn.Fire | Btn.Reload | Btn.FireMode | Btn.Slide;
const DIFFICULTIES = ["easy", "normal", "hard"] as const;
const validDifficulty = (v: unknown): v is BotDifficulty => DIFFICULTIES.includes(v as BotDifficulty);

/**
 * Authoritative online arena. Runs the same GameWorld as single-player at
 * 60 Hz. Bandwidth plan:
 *  - public schema (quantised, delta-encoded) patched at 20 Hz;
 *  - each human gets its own packed authoritative state at 20 Hz (prediction);
 *  - gameplay events batched every 2 ticks and filtered per recipient.
 */
export class ArenaRoom extends Room<{ state: InstanceType<typeof ArenaState>; metadata: RoomMeta }> {
  override patchRate = NET.patchMs;
  private world!: GameWorld;
  private bots!: BotManager;
  private seats = new Map<string, Seat>();
  /** A fixed bot count instead of the mode's automatic fill (tests only). */
  private botOverride: number | null = null;
  private acc = 0;
  private colorIdx = 0;
  private batches: EventBatch[] = [];
  private ticksSinceFlush = 0;
  private intermission = 0;
  private displayName = "Arena";
  /** Created with `lobby: true`: opens in (and returns to) the pre-match lobby. */
  private lobbyRoom = false;
  /** Session id of the host: the creator, then the next human by join order. */
  private hostId = "";
  private simMs = { total: 0, ticks: 0, max: 0, samples: [] as number[] };

  override onCreate(options: Partial<CreateRoomOptions> & Partial<JoinOptions> = {}) {
    const maxHumans = clampInt(options.maxHumans, ROOM_LIMITS.minHumans, ROOM_LIMITS.maxHumans, ROOM_LIMITS.defaultHumans);
    const settings: MatchSettings = {
      ...DEFAULT_MATCH,
      mode: isMode(options.mode) ? options.mode : "tdm",
      mapId: typeof options.mapId === "string" && MAPS[options.mapId] ? options.mapId : DEFAULT_MATCH.mapId,
      botCount: 0,
      botDifficulty: validDifficulty(options.botDifficulty) ? options.botDifficulty : "normal",
      killLimit: clampInt(options.killLimit, 5, 100, DEFAULT_MATCH.killLimit),
      timeLimit: clampInt(options.timeLimit, 0, 30 * 60, DEFAULT_MATCH.timeLimit),
    };
    const cleanName = typeof options.roomName === "string" ? options.roomName.replace(NAME_RE, "").trim().slice(0, ROOM_LIMITS.nameMax) : "";
    this.displayName = cleanName || `${typeof options.name === "string" ? options.name.replace(NAME_RE, "").slice(0, 16) : "Open"}'s arena`;
    this.maxClients = maxHumans;
    this.world = new GameWorld(settings, (Date.now() & 0xffff) + 1);
    this.bots = new BotManager(this.world, settings.botDifficulty, Date.now() & 0xffff);
    // Bots join by themselves up to the mode's size; `botFill` only pins a number (tests).
    this.botOverride = typeof options.botFill === "number" ? clampInt(options.botFill, 0, MAX_PLAYERS - 1, 0) : null;
    this.lobbyRoom = options.lobby === true;
    // Private group: joinable only by code / invite (hidden from quick play and the listing).
    if (options.private === true) void this.setPrivate(true);
    // Lobby rooms wait for the host's Start (no bots, frozen clock, no damage).
    if (this.lobbyRoom) this.world.enterWaiting();

    this.state = new ArenaState();
    this.state.mapId = settings.mapId;
    this.state.roomName = this.displayName;
    this.state.killLimit = settings.killLimit;
    this.state.mode = settings.mode;
    this.state.phase = this.world.phase;
    this.state.lobby = this.lobbyRoom;
    this.balanceBots();
    this.publishMeta();

    this.onMessage(Msg.Input, (client: Client, batch: unknown) => this.receiveInputs(client, batch));
    this.onMessage(Msg.Team, (client: Client, msg: unknown) => this.switchTeam(client, msg));
    this.onMessage(Msg.AssignTeam, (client: Client, msg: unknown) => this.assignTeam(client, msg));
    this.onMessage(Msg.Ready, (client: Client, msg: unknown) => {
      const seat = this.seats.get(client.sessionId);
      if (!seat || !this.waiting) return;
      seat.ready = (msg as { ready?: unknown } | null)?.ready === true;
    });
    this.onMessage(Msg.Start, (client: Client) => this.startFromLobby(client));
    this.onMessage(Msg.LobbySettings, (client: Client, msg: unknown) => this.changeLobbySettings(client, msg));
    this.onMessage(Msg.Deploy, (client: Client, msg: unknown) => this.deployPending(client, msg));
    this.onMessage(Msg.Pong, (client: Client, sent: unknown) => {
      const seat = this.seats.get(client.sessionId);
      if (seat && typeof sent === "number") {
        const rtt = Math.max(0, Math.min(5000, Date.now() - sent));
        seat.ping = seat.ping === 0 ? rtt : Math.round(seat.ping * 0.7 + rtt * 0.3);
      }
    });

    this.setSimulationInterval((deltaMs) => this.update(deltaMs), 1000 / 60);
    this.clock.setInterval(() => {
      const now = Date.now();
      for (const s of this.seats.values()) {
        s.recvThisSecond = 0;
        s.client.send(Msg.Ping, now);
      }
      // Safety net for listing changes made outside join/leave (coalesced, skipped when unchanged).
      this.publishMeta();
    }, 1000);
  }

  override onJoin(client: Client, options: Partial<JoinOptions> = {}) {
    // Joined from a room card / arena code while a match is running (or on its results
    // screen): land on the team-pick screen (pending) and enter with Msg.Deploy.
    // Quick play (no pickTeam) and the pre-match lobby drop straight in as before.
    const pending = options.pickTeam === true && (this.world.phase === "live" || this.world.phase === "ended");
    // Make room for the human by retiring a bot if the arena is full (pending players
    // take no slot until they deploy).
    if (!pending && this.world.activeCount() >= MAX_PLAYERS) {
      const botId = this.bots.ids()[0];
      if (botId) this.bots.removeBot(botId);
    }
    const name = this.uniqueName(typeof options.name === "string" ? options.name.replace(NAME_RE, "").trim().slice(0, 16) : "");
    const loadout = options.loadout && isValidLoadout(options.loadout) ? options.loadout : DEFAULT_LOADOUT;
    this.world.addPlayer({ id: client.sessionId, name, isBot: false, loadout, color: this.nextColor(), pending });
    const last = emptyInput(0);
    const profile = getProfiles().byTokenValue((options as { token?: unknown }).token);
    this.seats.set(client.sessionId, { client, queue: [], lastSeq: 0, buffering: true, last, recvThisSecond: 0, ping: 0, ready: false, profileId: profile?.id });
    if (!this.hostId) this.hostId = client.sessionId;
    this.queueEvent({ type: "joined", player: client.sessionId, name });
    this.balanceBots();
    this.publishMeta();
  }

  /** The match just ended: add it to the career of every player who has a profile. */
  private recordCareers() {
    const w = this.world;
    const winner = w.winnerId ? w.players.get(w.winnerId) : undefined;
    const team = isTeamMode(w.settings.mode);
    for (const [id, seat] of this.seats) {
      const p = w.players.get(id);
      if (!seat.profileId || !p || p.pending || p.isBot) continue;
      const won = !!winner && (team ? w.teamOf(p) === w.teamOf(winner) && w.teamOf(p) >= 0 : winner.id === id);
      getProfiles().record(seat.profileId, { wins: won ? 1 : 0, kills: p.kills, deaths: p.deaths, assists: p.assists, headshots: p.headshots, shots: p.shotsFired, hits: p.shotsHit, score: p.score });
    }
  }

  /** Unexpected disconnect: hold the seat for 10 s so the SDK can reconnect. */
  override async onDrop(client: Client) {
    try {
      await this.allowReconnection(client, 10);
    } catch {
      /* window expired — onLeave follows */
    }
  }

  override onReconnect(client: Client) {
    const seat = this.seats.get(client.sessionId);
    if (seat) {
      seat.client = client;
      seat.queue = [];
    }
  }

  override onLeave(client: Client) {
    const p = this.world.players.get(client.sessionId);
    if (p) this.queueEvent({ type: "left", player: p.id, name: p.name });
    this.world.removePlayer(client.sessionId);
    this.seats.delete(client.sessionId);
    this.state.players.delete(client.sessionId);
    // Host leaves: the next human by join order (seats keep insertion order) takes over.
    if (this.hostId === client.sessionId) this.hostId = this.seats.keys().next().value ?? "";
    this.balanceBots();
    this.publishMeta();
  }

  override onDispose() {
    this.world.dispose();
  }

  // ── Roster helpers ─────────────────────────────────────────────────
  private uniqueName(base: string) {
    const name = base || "Operator";
    const taken = new Set([...this.world.players.values()].map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; i < 100; i++) {
      const candidate = `${name.slice(0, 13)} ${i}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return `${name.slice(0, 10)} ${Date.now() % 1000}`;
  }

  private nextColor() {
    return PLAYER_COLORS[this.colorIdx++ % PLAYER_COLORS.length];
  }

  /** Humans in the match (pending players, still picking a team, don't count). */
  private activeHumans() {
    let n = 0;
    for (const id of this.seats.keys()) if (this.world.players.get(id)?.pending !== true) n++;
    return n;
  }

  /**
   * humans + bots = the mode's size (at most the arena capacity); none while the lobby waits.
   * `preferTeam`: when bots must leave, retire one from that team first (a human
   * who just deployed there takes the bot's place, so the teams stay balanced).
   */
  private balanceBots(lobbyStart = false, preferTeam = -1) {
    const fill = this.botOverride ?? botsToFill(this.world.settings.mode, this.activeHumans());
    const want = this.world.phase === "waiting" && !lobbyStart ? 0 : Math.max(0, Math.min(fill, MAX_PLAYERS - this.activeHumans()));
    while (this.bots.count < want) this.bots.addBot(this.nextColor());
    while (this.bots.count > want) {
      const ids = this.bots.ids();
      let pick = ids[0];
      if (preferTeam >= 0) {
        for (const id of ids) {
          const b = this.world.players.get(id);
          if (b && this.world.teamOf(b) === preferTeam) {
            pick = id;
            break;
          }
        }
      }
      this.bots.removeBot(pick);
    }
  }

  /**
   * Msg.Deploy { team?: 0 | 1 }: a pending player (joined a live match with
   * pickTeam) enters it. Only from a pending seat; anything else is ignored, so
   * repeats and spam are harmless (the first one un-pends the player).
   */
  private deployPending(client: Client, msg: unknown) {
    const id = client.sessionId;
    const p = this.world.players.get(id);
    if (!p || !p.pending || !this.seats.has(id)) return;
    const raw = msg && typeof msg === "object" ? (msg as { team?: unknown }).team : undefined;
    const team = raw === 0 || raw === 1 ? raw : undefined;
    if (!this.world.deploy(id, team)) return;
    this.balanceBots(false, this.world.teamOf(p));
    this.publishMeta();
  }

  private metaReady = false;
  private metaPending = false;
  private lastMetaJson = "";

  private buildMeta(): RoomMeta {
    const s = this.world.settings;
    const members: RoomMember[] = [];
    for (const id of this.seats.keys()) {
      const p = this.world.players.get(id);
      if (p) members.push({ name: p.name, color: p.color });
    }
    return {
      roomName: this.displayName,
      mode: s.mode,
      mapId: s.mapId,
      humans: this.seats.size,
      bots: this.bots.count,
      maxHumans: this.maxClients,
      killLimit: s.killLimit,
      timeLimit: s.timeLimit,
      botDifficulty: s.botDifficulty,
      phase: this.world.phase,
      members,
      ...(this.lobbyRoom ? { hostName: this.world.players.get(this.hostId)?.name ?? "" } : {}),
    };
  }

  // ── Pre-match lobby ────────────────────────────────────────────────
  private get waiting() {
    return this.lobbyRoom && this.world.phase === "waiting";
  }

  /** Msg.Team { team: 0 | 1 }: team modes, lobby only. */
  private switchTeam(client: Client, msg: unknown) {
    const team = (msg as { team?: unknown } | null)?.team;
    if (!this.waiting || !isTeamMode(this.world.settings.mode) || (team !== 0 && team !== 1)) return;
    if (!this.seats.has(client.sessionId)) return;
    if (this.world.setTeam(client.sessionId, team)) this.publishMeta();
  }

  /** Msg.AssignTeam { player, team }: the host moves any human to a side (team modes, lobby only). */
  private assignTeam(client: Client, msg: unknown) {
    const m = msg as { player?: unknown; team?: unknown } | null;
    if (!this.waiting || client.sessionId !== this.hostId || !isTeamMode(this.world.settings.mode)) return;
    if (typeof m?.player !== "string" || (m.team !== 0 && m.team !== 1) || !this.seats.has(m.player)) return;
    if (this.world.setTeam(m.player, m.team)) this.publishMeta();
  }

  /** Msg.Start: the host ends the lobby; bots fill in on the smaller teams. */
  private startFromLobby(client: Client) {
    if (!this.waiting || client.sessionId !== this.hostId) return;
    // Every member (not the host) must be ready.
    for (const [id, seat] of this.seats) {
      const p = this.world.players.get(id);
      if (id !== this.hostId && p && !p.isBot && !seat.ready) return;
    }
    for (const seat of this.seats.values()) seat.ready = false;
    this.intermission = 0;
    // Bots join the smaller team (GameWorld.addPlayer) one by one, so teams come out balanced.
    // They are added before startMatch so its home-side respawn places them on their own side
    // too (a bot added after it would take a mid-match spawn, possibly on the enemy's half).
    this.balanceBots(true);
    this.world.startMatch();
    this.publishMeta();
  }

  /** Waiting lobby: play on another map. The world is rebuilt and the humans seated again with their teams. */
  private changeMap(mapId: string) {
    const old = this.world;
    const humans = [...old.players.values()].filter((p) => !p.isBot);
    const settings: MatchSettings = { ...old.settings, mapId };
    const world = new GameWorld(settings, (Date.now() & 0xffff) + 1);
    world.enterWaiting();
    this.world = world;
    this.bots = new BotManager(world, settings.botDifficulty, Date.now() & 0xffff);
    for (const p of humans) world.addPlayer({ id: p.id, name: p.name, isBot: false, loadout: p.loadout, color: p.color });
    old.dispose();
    this.state.mapId = mapId;
  }

  /** Msg.LobbySettings (partial): host only, lobby only; clamped exactly like the create options. */
  private changeLobbySettings(client: Client, msg: unknown) {
    if (!this.waiting || client.sessionId !== this.hostId || !msg || typeof msg !== "object") return;
    const m = msg as Partial<Record<keyof LobbySettings, unknown>>;
    if (typeof m.mapId === "string" && MAPS[m.mapId] && m.mapId !== this.world.settings.mapId) this.changeMap(m.mapId);
    const s = this.world.settings;
    const mode: MatchMode = isMode(m.mode) ? m.mode : s.mode;
    const killLimit = clampInt(m.killLimit, 5, 100, s.killLimit);
    const timeLimit = clampInt(m.timeLimit, 0, 30 * 60, s.timeLimit);
    this.world.setLimits(killLimit, timeLimit);
    // Match rules (damage, speed, health...): host only, validated digit by digit.
    if (typeof m.rules === "string") this.world.setRules(decodeRules(m.rules));
    // Bots: a number pins the count (0 = humans only), a negative number goes back to filling the mode.
    if (typeof m.botFill === "number") this.botOverride = m.botFill < 0 ? null : clampInt(m.botFill, 0, MAX_PLAYERS - 1, 0);
    // ffa → tdm deals humans onto alternating teams; tdm → ffa hands out identity colours.
    if (mode !== s.mode) this.world.setMode(mode, this.ffaColors(this.world.players.size));
    this.publishMeta();
  }

  private ffaColors(n: number) {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(this.nextColor());
    return out;
  }

  /**
   * Lobby listing: set directly during onCreate, persisted via setMatchmaking
   * afterwards. Later calls are coalesced (a burst of joins publishes once,
   * META_COALESCE_MS later) and skipped when nothing changed.
   */
  private publishMeta() {
    if (!this.metaReady) {
      const meta = this.buildMeta();
      this.metadata = meta;
      this.lastMetaJson = JSON.stringify(meta);
      this.metaReady = true;
      return;
    }
    if (this.metaPending) return;
    this.metaPending = true;
    this.clock.setTimeout(() => {
      this.metaPending = false;
      const meta = this.buildMeta();
      const json = JSON.stringify(meta);
      if (json === this.lastMetaJson) return;
      this.lastMetaJson = json;
      void this.setMatchmaking({ metadata: meta }).catch(() => undefined);
    }, META_COALESCE_MS);
  }

  // ── Input ──────────────────────────────────────────────────────────
  /** Validate and buffer a batch (redundant copies are deduped by seq). */
  private receiveInputs(client: Client, batch: unknown) {
    const seat = this.seats.get(client.sessionId);
    const cmds = (batch as { cmds?: unknown })?.cmds;
    if (!seat || !Array.isArray(cmds)) return;
    for (const raw of cmds.slice(0, 8)) {
      const c = sanitize(raw, this.world.tick);
      if (!c || c.seq <= seat.lastSeq || c.seq > seat.lastSeq + 600) continue;
      if (++seat.recvThisSecond > MAX_CMDS_PER_SEC) break;
      seat.lastSeq = c.seq;
      seat.queue.push(c);
    }
    // Bound input latency: if the client got ahead, drop the oldest commands.
    // Keep a press (rising edge) made inside a dropped command so a click is never
    // lost. Only presses carry over: OR-ing a merely held Fire into a command where
    // it was already released would fire an extra automatic round the client never predicted.
    if (seat.queue.length > MAX_QUEUE) {
      let prev = seat.last.buttons;
      let carry = 0;
      while (seat.queue.length > MAX_QUEUE) {
        const dropped = seat.queue.shift()!;
        carry |= dropped.buttons & ~prev & EDGE_BUTTONS;
        prev = dropped.buttons;
      }
      seat.queue[0].buttons |= carry;
    }
  }

  // ── Simulation ─────────────────────────────────────────────────────
  private update(deltaMs: number) {
    this.acc += Math.min(deltaMs / 1000, 0.25);
    while (this.acc >= TICK_DT) {
      this.acc -= TICK_DT;
      const t0 = performance.now();
      this.stepOnce();
      const ms = performance.now() - t0;
      this.simMs.total += ms;
      this.simMs.ticks++;
      this.simMs.max = Math.max(this.simMs.max, ms);
      if (this.simMs.samples.length < 20000) this.simMs.samples.push(ms);
    }
  }

  private stepOnce() {
    const inputs = new Map<string, InputCommand | InputCommand[]>(this.bots.think());
    for (const [id, seat] of this.seats) {
      // Each client command simulates exactly one tick (no re-running stale input),
      // so the server stays in lock-step with the client's prediction.
      // A starved tick (nothing queued, or still refilling the cushion) holds the player exactly
      // as the last real command left them: no neutral or repeated input is injected, because
      // that would desync the client's prediction. Late commands are caught up in order below.
      if (seat.queue.length === 0) seat.buffering = true;
      if (seat.buffering && seat.queue.length < JITTER_CUSHION) continue;
      seat.buffering = false;
      // Catch up gently when the client got ahead (clock drift, burst delivery).
      const take = seat.queue.length > 4 ? 2 : 1;
      const cmds = seat.queue.splice(0, take);
      seat.last = cmds[cmds.length - 1];
      inputs.set(id, cmds.length === 1 ? cmds[0] : cmds);
    }
    const events = this.world.step(inputs);
    this.bots.observe(events);

    // Match lifecycle: intermission, then restart (quick play) or back to the lobby (lobby rooms).
    if (this.world.phase === "ended") {
      if (this.intermission <= 0) {
        this.intermission = NET.intermission;
        this.recordCareers();
        this.publishMeta();
      }
      this.intermission -= TICK_DT;
      if (this.intermission <= 0) {
        this.intermission = 0;
        if (this.lobbyRoom) {
          // Same teams, scores stay visible until the host starts again; bots leave first,
          // so pending joiners are dealt onto the smaller team among the humans.
          for (const id of this.bots.ids()) this.bots.removeBot(id);
          for (const seat of this.seats.values()) seat.ready = false;
          this.world.enterWaiting();
          this.balanceBots();
        } else this.world.restartMatch();
        this.publishMeta();
      }
    }

    if (events.length) this.batches.push({ t: this.world.tick, e: events.map(roundEvent) });
    if (this.pendingExtra.length) {
      this.batches.push({ t: this.world.tick, e: this.pendingExtra });
      this.pendingExtra = [];
    }
    if (++this.ticksSinceFlush >= NET.eventFlushTicks) this.flushEvents();
  }

  private pendingExtra: GameEvent[] = [];
  private queueEvent(e: GameEvent) {
    this.pendingExtra.push(e);
  }

  /** Send each client only the events it needs. */
  private flushEvents() {
    this.ticksSinceFlush = 0;
    if (this.batches.length === 0) return;
    for (const [id, seat] of this.seats) {
      const out: EventBatch[] = [];
      for (const b of this.batches) {
        const e = b.e.filter((ev) => relevant(ev, id));
        if (e.length) out.push({ t: b.t, e });
      }
      if (out.length) seat.client.send(Msg.Event, out);
    }
    this.batches = [];
  }

  /** Mirror simulation → schema and send owners their private state, at patch time only. */
  override onBeforePatch() {
    const s = this.state;
    const w = this.world;
    s.tick = w.tick;
    s.phase = w.phase;
    s.timeLeft = Math.round(w.timeLeft * 10) / 10;
    s.nextMatchIn = Math.max(0, Math.round(this.intermission * 10) / 10);
    s.killLimit = w.settings.killLimit;
    s.scoreLimit = MODES[w.settings.mode].limit(w.settings.killLimit);
    s.rules = encodeRules(w.ruleIndex);
    s.maxHealth = w.rules.maxHealth;
    s.winnerId = w.winnerId ?? "";
    s.scoreA = w.teamKills[0];
    s.scoreB = w.teamKills[1];
    s.mode = w.settings.mode;
    s.timeLimit = w.settings.timeLimit;
    s.hostId = this.hostId;
    if (this.lobbyRoom) {
      s.botFill = w.settings.botCount;
      s.botsOff = this.botOverride === 0;
      s.botDifficulty = w.settings.botDifficulty;
    }
    for (const p of w.players.values()) {
      let n = s.players.get(p.id);
      if (!n) {
        n = new NetPlayer();
        n.name = p.name;
        n.color = p.color;
        n.isBot = p.isBot;
        s.players.set(p.id, n);
      }
      n.color = p.color; // team switches (lobby) recolour; delta-encoded, so free when unchanged
      n.x = Math.round(p.pos.x * Q.pos);
      n.y = Math.round(p.pos.y * Q.pos);
      n.z = Math.round(p.pos.z * Q.pos);
      n.vx = Math.round(p.vel.x * Q.vel);
      n.vy = Math.round(p.vel.y * Q.vel);
      n.vz = Math.round(p.vel.z * Q.vel);
      n.yaw = Math.round(Q.wrapAngle(p.yaw + p.recoilYaw) * Q.ang);
      n.pitch = Math.round((p.pitch + p.recoilPitch) * Q.ang);
      n.crouch = Math.round(p.crouch * 255);
      n.flags =
        (p.alive ? NET_FLAG.alive : 0) |
        (p.grounded ? NET_FLAG.grounded : 0) |
        (p.sliding ? NET_FLAG.sliding : 0) |
        (p.sprinting ? NET_FLAG.sprinting : 0) |
        (p.protectedFor > 0 ? NET_FLAG.protected : 0) |
        (p.reloadTimer >= 0 ? NET_FLAG.reloading : 0) |
        (p.ads > 0.5 ? NET_FLAG.ads : 0) |
        (p.pending ? NET_FLAG.pending : 0);
      n.health = Math.max(0, Math.min(255, Math.ceil(p.health)));
      n.weapon = WEAPON_INDEX.indexOf(p.gun.id);
      n.kills = p.kills;
      n.deaths = p.deaths;
      n.assists = p.assists;
      n.score = p.score;
      n.points = p.points;
      n.acc = p.shotsFired > 0 ? Math.round((p.shotsHit / p.shotsFired) * 100) : 0;
      n.ping = this.seats.get(p.id)?.ping ?? 0;
      n.ready = this.waiting && (this.seats.get(p.id)?.ready ?? false);
    }
    for (const id of [...s.players.keys()]) if (!w.players.has(id)) s.players.delete(id);
    // Tags, control points and flags.
    const objectives = w.objectives.snapshot();
    const live = new Set<string>();
    for (const o of objectives) {
      const key = String(o.id);
      live.add(key);
      let n = s.objectives.get(key);
      if (!n) {
        n = new NetObjective();
        n.kind = o.kind === "tag" ? 0 : o.kind === "point" ? 1 : 2;
        n.label = o.label;
        s.objectives.set(key, n);
      }
      n.x = Math.round(o.x * Q.pos);
      n.y = Math.round(o.y * Q.pos);
      n.z = Math.round(o.z * Q.pos);
      n.team = o.team;
      n.progress = Math.round(Math.max(0, Math.min(1, o.progress)) * 255);
      n.held = o.held;
      n.carrier = o.carrier;
    }
    for (const key of [...s.objectives.keys()]) if (!live.has(key)) s.objectives.delete(key);
    for (const [id, seat] of this.seats) {
      const p = w.players.get(id);
      if (p) seat.client.send(Msg.Self, packSelf(p, p.lastInputSeq, w.tick));
    }
  }

  /** Diagnostics for load tests. */
  get stats() {
    const avg = this.simMs.ticks ? this.simMs.total / this.simMs.ticks : 0;
    const sorted = [...this.simMs.samples].sort((a, b) => a - b);
    const p99 = sorted.length ? sorted[Math.floor(sorted.length * 0.99)] : 0;
    return { tick: this.world.tick, players: this.world.players.size, humans: this.seats.size, avgTickMs: avg, p99TickMs: p99, maxTickMs: this.simMs.max };
  }

  resetStats() {
    this.simMs = { total: 0, ticks: 0, max: 0, samples: [] };
  }
}

/** Which events a given client should receive. */
const relevant = (e: GameEvent, id: string): boolean => {
  switch (e.type) {
    case "damage":
      return e.attacker === id || e.victim === id;
    case "assist":
      return e.player === id;
    case "shot":
      return e.shooter !== id; // the shooter predicted its own shot
    case "land":
      return e.player !== id;
    case "reload":
      return e.player !== id; // others hear it (pack sound); the owner predicted its own
    case "firemode":
      return false; // predicted by the owner, irrelevant to everyone else
    default:
      return !PREDICTED_SELF_ONLY.has(e.type);
  }
};

const clampInt = (v: unknown, lo: number, hi: number, dflt: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : dflt;

const finite = (v: unknown, dflt = 0) => (typeof v === "number" && Number.isFinite(v) ? v : dflt);

/** Never trust the client: clamp every field of an incoming command. */
const sanitize = (raw: unknown, tick: number): InputCommand | null => {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const seq = finite(r.seq, -1);
  if (seq < 1 || !Number.isInteger(seq)) return null;
  const cmd = emptyInput(seq);
  cmd.moveX = Math.max(-1, Math.min(1, finite(r.moveX)));
  cmd.moveZ = Math.max(-1, Math.min(1, finite(r.moveZ)));
  cmd.yaw = Q.wrapAngle(finite(r.yaw));
  cmd.pitch = Math.max(-1.55, Math.min(1.55, finite(r.pitch)));
  cmd.buttons = finite(r.buttons) & 0xff;
  if (typeof r.weapon === "number" && Number.isInteger(r.weapon) && r.weapon >= 0 && r.weapon < LOADOUT_WEAPONS.length) cmd.weapon = r.weapon;
  // Lag compensation window is bounded server-side regardless of what the client claims.
  if (typeof r.viewTick === "number" && Number.isFinite(r.viewTick)) {
    cmd.viewTick = Math.max(tick - MAX_REWIND_TICKS, Math.min(tick, r.viewTick));
  }
  return cmd;
};

const q = (v: number, k = 100) => Math.round(v * k) / k;

/** Trim float precision on events (smaller messages). */
const roundEvent = (e: GameEvent): GameEvent => {
  if (e.type === "shot") {
    const r = (v: { x: number; y: number; z: number }, k = 100) => ({ x: q(v.x, k), y: q(v.y, k), z: q(v.z, k) });
    return { ...e, origin: r(e.origin), impacts: e.impacts.map((i) => ({ ...i, point: r(i.point), normal: r(i.normal, 10) })) };
  }
  if (e.type === "damage") return { ...e, from: { x: q(e.from.x), y: q(e.from.y), z: q(e.from.z) } };
  if (e.type === "spawn") return { ...e, pos: { x: q(e.pos.x), y: q(e.pos.y), z: q(e.pos.z) }, yaw: q(e.yaw, 1000) };
  return e;
};
