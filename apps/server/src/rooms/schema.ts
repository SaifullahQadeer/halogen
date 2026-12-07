import { schema, t, type SchemaType } from "@colyseus/schema";

/**
 * Public network view of a player — what *other* clients need to render and
 * score them. Quantised int16 fields (cm, 1e-4 rad) halve patch size versus
 * float32, and schema delta encoding sends only fields that changed.
 * The owner's full predicted state travels separately (Msg.Self).
 */
export const NetPlayer = schema(
  {
    name: t.string(),
    color: t.uint32(),
    isBot: t.boolean(),
    x: t.int16(),
    y: t.int16(),
    z: t.int16(),
    vx: t.int16(),
    vy: t.int16(),
    vz: t.int16(),
    yaw: t.int16(),
    pitch: t.int16(),
    /** 0..255 → crouch amount 0..1 */
    crouch: t.uint8(),
    /**
     * NET_FLAG bits: alive · grounded · sliding · sprinting · protected · reloading · ads ·
     * pending (bit7: joined a live match, picking a team — PlayerSnapshot.pending).
     */
    flags: t.uint8(),
    health: t.uint8(),
    weapon: t.uint8(),
    kills: t.uint16(),
    deaths: t.uint16(),
    assists: t.uint16(),
    score: t.uint32(),
    /** Objective points (confirmed tags, captures). */
    points: t.uint16(),
    /** Accuracy percent (0..100). */
    acc: t.uint8(),
    /** Server-measured round trip (ms); 0 for bots. */
    ping: t.uint16(),
    /** Group lobby (phase "waiting"): this member pressed Ready. */
    ready: t.boolean(),
  },
  "NetPlayer",
);
export type NetPlayer = SchemaType<typeof NetPlayer>;

/** A tag, control point or flag (ObjectiveSnapshot), positions in cm. */
export const NetObjective = schema(
  {
    /** 0 tag · 1 point · 2 flag */
    kind: t.uint8(),
    x: t.int16(),
    y: t.int16(),
    z: t.int16(),
    team: t.int8(),
    /** 0..255 */
    progress: t.uint8(),
    held: t.boolean(),
    carrier: t.string(),
    label: t.string(),
  },
  "NetObjective",
);
export type NetObjective = SchemaType<typeof NetObjective>;

export const ArenaState = schema(
  {
    mapId: t.string(),
    roomName: t.string(),
    tick: t.uint32(),
    phase: t.string(),
    timeLeft: t.float32(),
    /** Seconds until the next match starts (during intermission). */
    nextMatchIn: t.float32(),
    killLimit: t.uint16(),
    /** The mode's real limit (kills, points or captures): what the HUD counts to. */
    scoreLimit: t.uint16(),
    winnerId: t.string(),
    mode: t.string(),
    scoreA: t.uint16(),
    scoreB: t.uint16(),
    /** Seconds; 0 = unlimited. */
    timeLimit: t.uint16(),
    /** Created as a pre-match lobby room (phase "waiting" before each match). */
    lobby: t.boolean(),
    /** Session id of the lobby host. */
    hostId: t.string(),
    /** Private-match rules: one digit per rule (see shared rules.ts) and the health maximum they give. */
    rules: t.string(),
    maxHealth: t.uint16(),
    /** Lobby rooms: bots added at start. */
    botFill: t.uint8(),
    /** Lobby rooms: the host turned the bots off (humans only). */
    botsOff: t.boolean(),
    /** Lobby rooms: bot skill ("easy" | "normal" | "hard"). */
    botDifficulty: t.string(),
    players: t.map(NetPlayer),
    objectives: t.map(NetObjective),
  },
  "ArenaState",
);
export type ArenaState = SchemaType<typeof ArenaState>;
