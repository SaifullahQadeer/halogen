import { Client, type Room } from "@colyseus/sdk";
import { MAPS, NET, type CreateRoomOptions, type GroupInvite, type JoinOptions, type PresenceEntry, type RoomMeta, type ServerInfo } from "@halogen/shared";
import type { Settings } from "../core/Settings";

export interface RoomListing {
  roomId: string;
  clients: number;
  maxClients: number;
  locked: boolean;
  meta: RoomMeta | null;
}

export type OnlineStatus = "idle" | "connecting" | "online" | "error";

type Listener = () => void;

const wsScheme = () => (location.protocol === "https:" ? "wss" : "ws");

/**
 * Best synchronous guess at the game server: the page's own origin when the
 * game server itself served the page (its port, or a successful
 * `/__halogen/info` probe), otherwise the page's host on the game-server port
 * (Vite dev on :5173 — also from another machine, e.g. http://192.168.1.24:5173).
 */
export const defaultServerUrl = () => {
  if (sameOrigin || location.port === String(NET.defaultPort)) return `${wsScheme()}://${location.host}`;
  return `${wsScheme()}://${location.hostname || "localhost"}:${NET.defaultPort}`;
};

let sameOrigin = false;
let detecting: Promise<string> | null = null;

/**
 * Resolve the default server once: a production page served by the game server
 * on a non-default port (or behind a proxy) answers `/__halogen/info` with JSON,
 * so connect to the same origin. The Vite dev server is never probed (its SPA
 * fallback would answer with index.html).
 */
export const detectServerUrl = (): Promise<string> => {
  detecting ??= (async () => {
    if (import.meta.env.DEV || location.port === String(NET.defaultPort) || !/^https?:$/.test(location.protocol)) return defaultServerUrl();
    const info = await fetchInfo(`${location.origin}/__halogen/info`, 1500);
    if (info) sameOrigin = true;
    return defaultServerUrl();
  })();
  return detecting;
};

/**
 * True when this page was served by the game server itself (`npm run host`, a
 * a friend opening the Hostinger Preview link): the menu then opens on the Online tab
 * and joins the lobby channel right away so everyone shows up under "Players online".
 */
export const servedByGameServer = async (): Promise<boolean> => {
  if (location.port === String(NET.defaultPort)) return true;
  await detectServerUrl();
  return sameOrigin;
};

/** Last ServerInfo fetched from the connected server (read by the in-match lobby's invite row). */
let lastInfo: ServerInfo | null = null;
export const lastServerInfo = () => lastInfo;

/**
 * Accepts what people actually type: "192.168.1.24:2567", "http://host:2567/",
 * "ws://host:2567". Returns a ws(s):// URL without a trailing slash ("" when empty).
 */
export const normalizeServerUrl = (raw: string) => {
  let s = raw.trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) s = s.replace(/^http(s?):\/\//i, (_, tls: string) => `ws${tls.toLowerCase()}://`);
  else if (!/^wss?:\/\//i.test(s)) {
    // A bare host ("192.168.1.24", "localhost") means the game server's port, not :80.
    const host = s.split(/[/?#]/)[0];
    if (!/:\d+$/.test(host)) s = host + `:${NET.defaultPort}` + s.slice(host.length);
    s = `${wsScheme()}://${s}`;
  }
  return s.replace(/\/+$/, "");
};

/** http(s) base of a ws(s) server URL. */
const httpBase = (wsUrl: string) => wsUrl.replace(/^ws/i, "http");

const fetchInfo = async (url: string, ms: number): Promise<ServerInfo | null> => {
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const t = setTimeout(() => ctl?.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctl?.signal, cache: "no-store" });
    if (!res.ok || !/json/i.test(res.headers.get("content-type") ?? "")) return null;
    const j = (await res.json()) as Partial<ServerInfo>;
    if (!j || typeof j.port !== "number" || !Array.isArray(j.urls)) return null;
    return {
      name: typeof j.name === "string" ? j.name : "",
      port: j.port,
      urls: j.urls.filter((u): u is string => typeof u === "string"),
      version: typeof j.version === "string" ? j.version : "",
      clientServed: !!j.clientServed,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
};

/** The app's one OnlineService (the in-match group lobby reads presence and sends invites through it). */
export const onlineRef: { current: OnlineService | null } = { current: null };

/**
 * Matchmaking + lobby. Subscribes to the server's LobbyRoom for a live,
 * push-updated list of arenas and of who is connected (presence), and
 * creates/joins arena rooms.
 */
export class OnlineService {
  status: OnlineStatus = "idle";
  error = "";
  url = "";
  rooms = new Map<string, RoomListing>();
  /** Everyone in the server's lobby channel (in the menus), including us. */
  presence: PresenceEntry[] = [];
  /** Our lobby session id (marks "(you)" in the presence list). */
  selfId = "";
  /** How others on the network reach this server (null until fetched / unsupported). */
  info: ServerInfo | null = null;
  private client: Client | null = null;
  private lobby: Room | null = null;
  private listeners = new Set<Listener>();
  private connectSeq = 0;
  private sentName = "";
  private nameTimer: ReturnType<typeof setTimeout> | null = null;

  private inviteListeners = new Set<(i: GroupInvite) => void>();
  /** Invites that arrived while the game was still loading (nobody listening yet). */
  private pendingInvites: GroupInvite[] = [];
  /** Arena id of the private group we host / sit in (sent as presence "status"). */
  private group: string | null = null;

  constructor(private readonly settings?: Settings) {
    onlineRef.current = this;
    // Callsign edits (Online tab or Settings › Profile) reach everyone's player list.
    settings?.onChange((d) => {
      if (!this.lobby || d.playerName === this.sentName) return;
      if (this.nameTimer) clearTimeout(this.nameTimer);
      this.nameTimer = setTimeout(() => this.sendName(), 300);
    });
  }

  onChange(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  private setStatus(s: OnlineStatus, error = "") {
    this.status = s;
    this.error = error;
    this.emit();
  }

  private callsign() {
    return this.settings?.data.playerName || "Operator";
  }

  private sendName() {
    this.nameTimer = null;
    const name = this.callsign();
    if (!this.lobby || name === this.sentName) return;
    this.sentName = name;
    try {
      this.lobby.send("name", { name });
    } catch {
      /* lobby closing */
    }
  }

  /** Connect (or reconnect) to a server and subscribe to its room list and presence. */
  async connect(rawUrl: string) {
    const url = normalizeServerUrl(rawUrl) || (await detectServerUrl());
    const seq = ++this.connectSeq;
    await this.leaveLobby();
    if (seq !== this.connectSeq) return;
    if (url !== this.url) this.info = lastInfo = null;
    this.url = url;
    this.setStatus("connecting");
    try {
      const client = new Client(url);
      const name = this.callsign();
      const lobby = await withTimeout(client.joinOrCreate("lobby", { name }), 6000, "Server did not respond");
      if (seq !== this.connectSeq) {
        void lobby.leave(true);
        return;
      }
      this.client = client;
      this.lobby = lobby;
      this.selfId = lobby.sessionId;
      this.sentName = name;
      lobby.onMessage("rooms", (list: RawListing[]) => {
        this.rooms.clear();
        if (Array.isArray(list)) for (const r of list) this.rooms.set(r.roomId, toListing(r));
        this.emit();
      });
      lobby.onMessage("+", ([roomId, r]: [string, RawListing]) => {
        this.rooms.set(roomId, toListing({ ...r, roomId }));
        this.emit();
      });
      lobby.onMessage("-", (roomId: string) => {
        this.rooms.delete(roomId);
        this.emit();
      });
      lobby.onMessage("presence", (list: PresenceEntry[]) => {
        this.presence = Array.isArray(list)
          ? list.filter((p) => p && typeof p.id === "string").map((p) => ({ id: p.id, name: String(p.name ?? "Operator"), since: Number(p.since) || 0, ...(typeof p.group === "string" ? { group: p.group } : {}) }))
          : [];
        this.emit();
      });
      lobby.onMessage("invite", (i: GroupInvite) => {
        if (!i || typeof i.roomId !== "string" || typeof i.fromName !== "string") return;
        const invite = { fromId: String(i.fromId ?? ""), fromName: i.fromName.slice(0, 16), roomId: i.roomId };
        if (!this.inviteListeners.size) this.pendingInvites = [...this.pendingInvites.slice(-2), invite];
        for (const l of this.inviteListeners) l(invite);
      });
      lobby.onLeave(() => {
        if (this.lobby === lobby) {
          this.lobby = null;
          this.presence = [];
          // Stale listings would keep their members under "Players online" while we show Offline.
          this.rooms.clear();
          this.setStatus("error", "Lost connection to the server");
        }
      });
      this.setStatus("online");
      if (this.group) lobby.send("status", { group: this.group });
      // A callsign typed while the join was in flight.
      if (this.callsign() !== this.sentName) this.sendName();
      if (!this.info) {
        const info = await fetchInfo(`${httpBase(url)}/__halogen/info`, 2500);
        if (seq === this.connectSeq && info) {
          this.info = info;
          lastInfo = info;
          this.emit();
        }
      }
    } catch (err) {
      if (seq !== this.connectSeq) return;
      this.client = null;
      this.setStatus("error", describe(err, url));
    }
  }

  /** True while subscribed to the live room list. */
  get subscribed() {
    return this.lobby !== null;
  }

  /** Leave the lobby channel (while playing) without forgetting the server. */
  async leaveLobby() {
    const l = this.lobby;
    this.lobby = null;
    this.rooms.clear();
    this.presence = [];
    if (this.nameTimer) clearTimeout(this.nameTimer);
    this.nameTimer = null;
    if (l) await l.leave(true).catch(() => undefined);
  }

  private requireClient() {
    if (!this.client) throw new Error("Not connected to a server");
    return this.client;
  }

  /** Invites from group hosts (lobby channel). Returns an unsubscribe function. */
  onInvite(l: (i: GroupInvite) => void) {
    this.inviteListeners.add(l);
    const waiting = this.pendingInvites;
    this.pendingInvites = [];
    for (const i of waiting) l(i);
    return () => this.inviteListeners.delete(l);
  }

  /** Invite a player from the presence list into our private group. False when not subscribed. */
  sendInvite(to: string, roomId: string): boolean {
    if (!this.lobby) return false;
    try {
      this.lobby.send("invite", { to, roomId });
      return true;
    } catch {
      return false;
    }
  }

  /** Mark us as in a private group (or not) in everyone's presence list. */
  setGroup(roomId: string | null) {
    this.group = roomId;
    try {
      this.lobby?.send("status", { group: roomId });
    } catch {
      /* lobby closing */
    }
  }

  /** Public play: free for all. A room created for it opens on a random map. */
  async quickPlay(join: JoinOptions): Promise<Room> {
    const maps = Object.keys(MAPS);
    const options = { ...join, mode: "ffa", mapId: maps[Math.floor(Math.random() * maps.length)] };
    const room = await withTimeout(this.requireClient().joinOrCreate("arena", options), 8000, "Matchmaking timed out");
    void this.leaveLobby(); // don't delay: the caller must attach message handlers right away
    return room;
  }

  /**
   * Create an arena. `keepLobby` (private groups): stay in the lobby channel so the
   * host can keep inviting players from the presence list while the group waits.
   */
  async create(opts: CreateRoomOptions, join: JoinOptions, keepLobby = false): Promise<Room> {
    const room = await withTimeout(this.requireClient().create("arena", { ...opts, ...join }), 8000, "Creating the arena timed out");
    if (keepLobby) {
      this.setGroup(room.roomId);
      room.onLeave(() => {
        if (this.group === room.roomId) this.setGroup(null);
      });
    } else void this.leaveLobby();
    return room;
  }

  /**
   * Join a listed arena / arena code. `join.pickTeam` (room cards, codes): when
   * its match is already running, the server keeps us pending on the team-pick
   * screen until Msg.Deploy instead of spawning us straight in.
   */
  async joinById(roomId: string, join: JoinOptions, keepLobby = false): Promise<Room> {
    const opts: JoinOptions = { name: join.name, loadout: join.loadout };
    if (join.pickTeam) opts.pickTeam = true;
    const room = await withTimeout(this.requireClient().joinById(roomId.trim(), opts), 8000, "Joining timed out");
    if (keepLobby) {
      // A group on Home: stay in the lobby channel, marked busy while in the group.
      this.setGroup(room.roomId);
      room.onLeave(() => {
        if (this.group === room.roomId) this.setGroup(null);
      });
    } else void this.leaveLobby();
    return room;
  }

  /** Leave the lobby channel once a group's match starts (the menu is gone while playing). */
  async dropLobby() {
    this.group = null;
    await this.leaveLobby();
  }
}

interface RawListing {
  roomId: string;
  clients: number;
  maxClients: number;
  locked?: boolean;
  metadata?: RoomMeta;
}

const toListing = (r: RawListing): RoomListing => ({
  roomId: r.roomId,
  clients: r.clients,
  maxClients: r.maxClients,
  locked: !!r.locked,
  meta: r.metadata ? { ...r.metadata, members: cleanMembers(r.metadata.members) } : null,
});

/** Member chips render name + colour; drop anything malformed (another server version). */
const cleanMembers = (m: unknown): RoomMeta["members"] =>
  Array.isArray(m)
    ? m
        .filter((x): x is { name: unknown; color: unknown } => !!x && typeof x === "object")
        .map((x) => ({ name: String(x.name ?? "Operator").slice(0, 24), color: Number.isFinite(x.color) ? (x.color as number) & 0xffffff : 0x8a93a0 }))
    : undefined;

const withTimeout = <T>(p: Promise<T>, ms: number, msg: string) =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(msg)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });

const describe = (err: unknown, url: string) => {
  const m = err instanceof Error ? err.message : String(err);
  if (/Invalid URL|Failed to construct/i.test(m)) return `"${url}" is not a valid server address (example: 192.168.1.24:${NET.defaultPort}).`;
  if (/ECONNREFUSED|Failed to fetch|NetworkError|did not respond|ERR_CONNECTION|code 1006|1006/i.test(m)) {
    const local = /\/\/(localhost|127\.|\[::1\])/i.test(url);
    return local
      ? `Can't reach ${url} — is the game server running?`
      : `Can't reach ${url} — is the game server running (npm run share / npm run dev:server)? If you opened a Hostinger Preview link, the host may have stopped sharing.`;
  }
  return m || "Connection failed";
};
