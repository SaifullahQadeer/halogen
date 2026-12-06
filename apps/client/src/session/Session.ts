import type {
  GameEvent,
  InputCommand,
  LobbySettings,
  MapDef,
  MatchSettings,
  PhysicsWorld,
  WorldSnapshot,
} from "@halogen/shared";

/**
 * The client's only view of a match. `LocalSession` runs the authoritative
 * simulation in-process; the phase-2 `NetworkSession` will implement the
 * same contract on top of Colyseus (prediction + interpolation).
 */
export interface Session {
  readonly localId: string;
  readonly map: MapDef;
  readonly settings: MatchSettings;
  /** Map collision for client-side queries (crosshair target, camera). */
  readonly physics: PhysicsWorld;
  /** True when the host allows freezing time (single-player only). */
  readonly canPause: boolean;
  /** Connected to a remote authoritative server. */
  readonly online: boolean;
  /** Display name of the match (room name online). */
  readonly title: string;
  /** Advance one fixed tick with the local player's command. */
  tick(cmd: InputCommand): GameEvent[];
  snapshot(): WorldSnapshot;
  /** Live network diagnostics (online sessions). */
  netStats?(): NetStats;
  /** Pre-match lobby (online lobby rooms): switch to team 0 (red) or 1 (blue). */
  setTeam?(team: 0 | 1): void;
  /**
   * Joined a live match with pickTeam (local PlayerSnapshot.pending): enter it on
   * team 0 (red, Team B) or 1 (blue, Team A); omitted → the smaller team. FFA ignores the team.
   */
  deploy?(team?: 0 | 1): void;
  /** Pre-match lobby host: start the match. */
  startMatch?(): void;
  /** Pre-match lobby host: change settings while waiting (partial). */
  setLobbySettings?(s: Partial<LobbySettings>): void;
  /** Connection lifecycle notifications (online sessions). */
  onConnection?: (state: "unstable" | "restored" | "lost", detail?: string) => void;
  /** Online: stop playing but keep the room joined (the group lobby takes it over); returns the room. */
  detach?(): unknown;
  dispose(): void;
}

export interface NetStats {
  ping: number;
  /** Prediction corrections larger than 5 cm in the last second. */
  corrections: number;
  /** Remote-player interpolation delay in ms. */
  interpMs: number;
  /** Times the interpolation buffer ran dry in the last second. */
  underruns: number;
  /** Inputs awaiting server acknowledgement. */
  pending: number;
  /** Bytes received per second (approximate). */
  kbps: number;
}
