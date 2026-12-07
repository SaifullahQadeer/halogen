import type { Vec3 } from "./math";
import type { Loadout, WeaponId, FireMode } from "./weapons";
import { MODES, type MatchMode } from "./modes";

/** Button bitmask carried by every input command. */
export const Btn = {
  Fire: 1 << 0,
  Ads: 1 << 1,
  Jump: 1 << 2,
  Crouch: 1 << 3,
  Sprint: 1 << 4,
  Reload: 1 << 5,
  /** Cycle the weapon's fire mode (edge-triggered). */
  FireMode: 1 << 6,
  /** Slide dash (edge-triggered, Shift): a fast low glide from a run. */
  Slide: 1 << 7,
} as const;

/**
 * One tick of player intent. Sent client → host every tick.
 * Wire size when packed: seq u32, move i8×2, yaw/pitch f32×2 (or i16
 * quantised), buttons u8, slot u8 ≈ 14 bytes.
 */
export interface InputCommand {
  seq: number;
  /** Strafe (-1 left … 1 right). */
  moveX: number;
  /** Forward (-1 back … 1 forward). */
  moveZ: number;
  yaw: number;
  pitch: number;
  buttons: number;
  /** The gun the player wants in hand: an index into LOADOUT_WEAPONS (keys 1-5, mouse wheel). */
  weapon?: number;
  /**
   * Server tick (may be fractional) at which the client was rendering remote
   * players when this command was issued — the server rewinds hitboxes to it.
   */
  viewTick?: number;
}

export const emptyInput = (seq = 0, yaw = 0, pitch = 0): InputCommand => ({
  seq,
  moveX: 0,
  moveZ: 0,
  yaw,
  pitch,
  buttons: 0,
});

export type BotDifficulty = "easy" | "normal" | "hard";

/** Bots that join to bring a match up to its mode's size: none once enough humans are in. */
export const botsToFill = (mode: MatchMode, humans: number): number => Math.max(0, MODES[mode].size - humans);

export interface MatchSettings {
  mode: MatchMode;
  mapId: string;
  killLimit: number;
  /** Seconds; 0 = unlimited. */
  timeLimit: number;
  botCount: number;
  botDifficulty: BotDifficulty;
}

export const DEFAULT_MATCH: MatchSettings = {
  mode: "tdm",
  mapId: "arena",
  killLimit: 25,
  timeLimit: 8 * 60,
  botCount: 5,
  botDifficulty: "normal",
};

/**
 * "waiting": pre-match lobby of an arena created with `lobby: true` — humans walk
 * their team's side, nobody can fire or take damage, the clock is frozen, no
 * bots yet; the host starts the match. "live": playing. "ended": results.
 */
export type MatchPhase = "waiting" | "live" | "ended";

export interface PlayerSnapshot {
  id: string;
  name: string;
  color: number;
  isBot: boolean;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  /** 0 standing … 1 fully crouched. */
  crouch: number;
  grounded: boolean;
  sliding: boolean;
  sprinting: boolean;
  alive: boolean;
  /**
   * In the room but not yet in the match (joined a live match with pickTeam):
   * not spawned, not targetable, no death screen; sees the teams and scores and
   * enters with Msg.Deploy. Pending players are listed but not counted for team balance.
   */
  pending?: boolean;
  health: number;
  /** Seconds until respawn (0 when alive). */
  respawnIn: number;
  protectedFor: number;
  weapon: WeaponId;
  loadout: Loadout;
  ammo: number;
  /** Fire mode of the held weapon. */
  fireMode: FireMode;
  /** 0..1 progress, or -1 when not reloading. */
  reload: number;
  /** 0..1 draw progress (1 = ready). */
  draw: number;
  ads: number;
  /** Current total cone half-angle (radians) — drives the dynamic crosshair. */
  spread: number;
  recoilPitch: number;
  recoilYaw: number;
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  streak: number;
  /** Objective points: confirmed tags, flag captures. */
  points: number;
  shotsFired: number;
  shotsHit: number;
  headshots: number;
  lastInputSeq: number;
  /** Round-trip latency in ms (online only; undefined for bots / offline). */
  ping?: number;
}

/** A tag, a control point or a flag in the world (modes with objectives). */
export interface ObjectiveSnapshot {
  id: number;
  kind: "tag" | "point" | "flag";
  x: number;
  y: number;
  z: number;
  /** Tag: team of the player it came from (-1 in free-for-all). Point: the team it leans to (-1 neutral). Flag: the team it belongs to. */
  team: number;
  /** Point: 0..1 how far it is taken by that team. Tag: 0..1 of its time left. */
  progress: number;
  /** Point: fully held by `team`. Flag: it is lying away from its base. */
  held: boolean;
  /** Flag: id of the player carrying it ("" = nobody). */
  carrier: string;
  /** Point: its letter. */
  label: string;
}

export interface WorldSnapshot {
  tick: number;
  time: number;
  phase: MatchPhase;
  timeLeft: number;
  killLimit: number;
  winnerId: string | null;
  mode: MatchMode;
  /** Team totals [red, blue] (team modes): kills, confirm points, held-point score or captures. */
  teamScores: [number, number];
  players: PlayerSnapshot[];
  /** Tags, control points and flags of the current mode. */
  objectives: ObjectiveSnapshot[];
  /** Private-match rules (one digit per rule, see rules.ts) and the health maximum they give. */
  rules?: string;
  maxHealth?: number;
  /** Online intermission countdown (seconds) while phase is "ended". */
  nextMatchIn?: number;
  /** Online lobby rooms: session id of the host (creator; passes to the next human if they leave). */
  hostId?: string;
  /** Online lobby rooms: the settings the host can still change while phase is "waiting". */
  lobby?: LobbySettings;
}

/** Match settings the host edits in the pre-match lobby (C→S Msg.LobbySettings, partial). */
export interface LobbySettings {
  mode: MatchMode;
  /** Host only, while the group waits: the map the match will be played on. */
  mapId?: string;
  /** Bots added at start to fill the arena (balanced across teams). */
  botFill: number;
  botDifficulty: BotDifficulty;
  killLimit: number;
  timeLimit: number;
  /** Private-match rules: one digit per rule (see rules.ts). */
  rules?: string;
}

export interface ImpactInfo {
  point: Vec3;
  normal: Vec3;
  /** Player id that was hit, or null for world / miss. */
  playerId: string | null;
  headshot: boolean;
  /** False when the ray reached max range without hitting anything. */
  hit: boolean;
}

export type GameEvent =
  | { type: "shot"; shooter: string; weapon: WeaponId; origin: Vec3; impacts: ImpactInfo[] }
  | { type: "damage"; attacker: string; victim: string; amount: number; headshot: boolean; health: number; from: Vec3 }
  | { type: "kill"; killer: string; victim: string; weapon: WeaponId; headshot: boolean; streak: number }
  | { type: "assist"; player: string; victim: string }
  | { type: "spawn"; player: string; pos: Vec3; yaw: number }
  /** Reload started. `shells`: rounds a shell-by-shell reload will load if not interrupted. */
  | { type: "reload"; player: string; weapon: WeaponId; shells?: number }
  /** Shell-by-shell reload: one shell went into the tube (`ammo` = rounds now loaded). */
  | { type: "shell"; player: string; weapon: WeaponId; ammo: number }
  /** Shell-by-shell reload ended: `interrupted` when the trigger cut it short. */
  | { type: "reloadend"; player: string; weapon: WeaponId; interrupted: boolean }
  | { type: "dryfire"; player: string }
  | { type: "firemode"; player: string; weapon: WeaponId; mode: FireMode }
  | { type: "jump"; player: string }
  | { type: "land"; player: string; speed: number }
  | { type: "slide"; player: string }
  /** Something happened at an objective: a tag confirmed or denied, a point taken, a flag taken / dropped / returned / captured. */
  | { type: "objective"; action: "confirm" | "deny" | "capture" | "taken" | "dropped" | "returned" | "captured"; player: string; team: number }
  | { type: "match"; phase: MatchPhase; winnerId: string | null }
  | { type: "joined"; player: string; name: string }
  | { type: "left"; player: string; name: string };

/** Messages exchanged with the multiplayer server. */
export const Msg = {
  /** C→S InputBatch */
  Input: "in",
  /** S→C EventBatch[] */
  Event: "ev",
  /** S→C server timestamp, echoed back by the client as Pong */
  Ping: "pi",
  /** C→S echo of Ping */
  Pong: "po",
  /** S→C packed authoritative state of the receiving player (prediction) */
  Self: "me",
  /** C→S { team: 0 | 1 } — switch team (team modes, phase "waiting" only) */
  Team: "tm",
  /** C→S (no payload) — host starts the match from the lobby */
  Start: "st",
  /** C→S Partial<LobbySettings> — host changes settings while phase is "waiting" */
  LobbySettings: "ls",
  /**
   * C→S { team?: 0 | 1 } — a pending player (PlayerSnapshot.pending) enters the
   * live match: team modes take `team` (missing/invalid → the smaller team), FFA
   * ignores it. The player spawns on their side with the usual spawn protection.
   */
  Deploy: "dp",
  /** C→S { player: string, team: 0 | 1 } — host moves a player to a team (team mode, phase "waiting" only) */
  AssignTeam: "at",
  /** C→S { ready: boolean } — a group member is ready (phase "waiting"); the host's Start needs every member ready */
  Ready: "rd",
} as const;

/** Client → server input batch (last N commands, redundancy against drops). */
export interface InputBatch {
  cmds: InputCommand[];
}

/** Gameplay events grouped by the server tick they happened on. */
export interface EventBatch {
  t: number;
  e: GameEvent[];
}

export interface JoinOptions {
  name: string;
  loadout: Loadout;
  /**
   * Joined from a room card or arena code: if the match is already live, land
   * on the team-pick screen (PlayerSnapshot.pending) instead of spawning, and
   * enter with Msg.Deploy. Quick play leaves it off and drops straight in.
   */
  pickTeam?: boolean;
  /** The player's account token (see the server's /api/profile): their matches count towards their career. */
  token?: string;
}

/** Options for creating an online room (validated server-side). */
export interface CreateRoomOptions {
  roomName: string;
  mode?: MatchMode;
  /** Map id (see MAPS); unknown ids fall back to the default map. */
  mapId?: string;
  maxHumans: number;
  /** Pins the bot count (tests); normally bots join by themselves up to the mode's size. */
  botFill?: number;
  botDifficulty?: BotDifficulty;
  killLimit: number;
  timeLimit: number;
  /**
   * Open in a pre-match lobby (phase "waiting": pick teams, host presses Start)
   * instead of starting at once. Create Arena sets it; quick-play rooms don't.
   * After each match a lobby room returns to "waiting".
   */
  lobby?: boolean;
  /** Private group (Home › Create private group): joinable only by invite or code. */
  private?: boolean;
}

/** A human player in an arena room (lobby listing). */
export interface RoomMember {
  name: string;
  /** Team / identity colour (TEAM_COLORS in team modes). */
  color: number;
}

/**
 * Someone connected to the server's lobby channel (in the menus). The lobby
 * room broadcasts the full list as message "presence" (PresenceEntry[]) on
 * every join, leave and rename. Join options: { name }; rename: client message
 * "name" with { name }.
 */
export interface PresenceEntry {
  /** Lobby session id. */
  id: string;
  name: string;
  /** Server time (ms) the player connected. */
  since: number;
  /** Set while the player hosts / sits in a private group (arena id): not invitable then. */
  group?: string;
}

/**
 * Lobby channel ("lobby" room) invite flow: C→S "invite" { to, roomId } from a
 * group host; S→C "invite" (this) to the invited player; C→S "status"
 * { group: roomId | null } marks the sender busy in the presence list.
 */
export interface GroupInvite {
  fromId: string;
  fromName: string;
  roomId: string;
}

/** GET /__halogen/info on the game server's HTTP port: how others on the network reach it. */
export interface ServerInfo {
  /** Host machine name. */
  name: string;
  port: number;
  /** http://<lan-ip>:<port>/ for every non-internal IPv4 interface (open these to play). */
  urls: string[];
  version: string;
  /** True when this server also serves the built game client (one address for everything). */
  clientServed: boolean;
}

/** Lobby listing metadata published by every arena room. */
export interface RoomMeta {
  roomName: string;
  mode?: MatchMode;
  mapId: string;
  humans: number;
  bots: number;
  maxHumans: number;
  killLimit: number;
  timeLimit: number;
  botDifficulty: BotDifficulty;
  phase: MatchPhase;
  /** Humans in the room (names and colours), for the lobby member lists. */
  members?: RoomMember[];
  /** Callsign of the lobby host (lobby rooms). */
  hostName?: string;
}
