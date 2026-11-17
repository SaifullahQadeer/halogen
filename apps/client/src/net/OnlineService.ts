import { Client, type Room } from "@colyseus/sdk";
import type { CreateRoomOptions, JoinOptions, RoomMeta } from "@halogen/shared";

export interface RoomListing {
  roomId: string;
  clients: number;
  maxClients: number;
  locked: boolean;
  meta: RoomMeta | null;
}

export type OnlineStatus = "idle" | "connecting" | "online" | "error";

type Listener = () => void;

/** Default endpoint: same host as the page, game-server port. */
export const defaultServerUrl = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.hostname || "localhost"}:2567`;

/**
 * Matchmaking + lobby. Subscribes to the server's LobbyRoom for a live,
 * push-updated list of arenas, and creates/joins arena rooms.
 */
export class OnlineService {
  status: OnlineStatus = "idle";
  error = "";
  url = "";
  rooms = new Map<string, RoomListing>();
  private client: Client | null = null;
  private lobby: Room | null = null;
  private listeners = new Set<Listener>();
  private connectSeq = 0;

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

  /** Connect (or reconnect) to a server and subscribe to its room list. */
  async connect(url: string) {
    const seq = ++this.connectSeq;
    await this.leaveLobby();
    this.url = url;
    this.rooms.clear();
    this.setStatus("connecting");
    try {
      const client = new Client(url);
      const lobby = await withTimeout(client.joinOrCreate("lobby"), 6000, "Server did not respond");
      if (seq !== this.connectSeq) {
        void lobby.leave(true);
        return;
      }
      this.client = client;
      this.lobby = lobby;
      lobby.onMessage("rooms", (list: RawListing[]) => {
        this.rooms.clear();
        for (const r of list) this.rooms.set(r.roomId, toListing(r));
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
      lobby.onLeave(() => {
        if (this.lobby === lobby) {
          this.lobby = null;
          this.setStatus("error", "Lost connection to the server");
        }
      });
      this.setStatus("online");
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
    if (l) await l.leave(true).catch(() => undefined);
  }

  private requireClient() {
    if (!this.client) throw new Error("Not connected to a server");
    return this.client;
  }

  async quickPlay(join: JoinOptions): Promise<Room> {
    const room = await withTimeout(this.requireClient().joinOrCreate("arena", { ...join }), 8000, "Matchmaking timed out");
    void this.leaveLobby(); // don't delay: the caller must attach message handlers right away
    return room;
  }

  async create(opts: CreateRoomOptions, join: JoinOptions): Promise<Room> {
    const room = await withTimeout(this.requireClient().create("arena", { ...opts, ...join }), 8000, "Creating the arena timed out");
    void this.leaveLobby();
    return room;
  }

  async joinById(roomId: string, join: JoinOptions): Promise<Room> {
    const room = await withTimeout(this.requireClient().joinById(roomId.trim(), { ...join }), 8000, "Joining timed out");
    void this.leaveLobby();
    return room;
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
  meta: r.metadata ?? null,
});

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
  if (/ECONNREFUSED|Failed to fetch|NetworkError|did not respond|ERR_CONNECTION|code 1006|1006/i.test(m)) return `Can't reach ${url} — is the game server running?`;
  return m || "Connection failed";
};
