/** Simulation runs at a fixed rate on every host (browser and server). */
export const TICK_RATE = 60;
export const TICK_DT = 1 / TICK_RATE;

/** Player body (metres). Capsule total height = 2 * (halfHeight + radius). */
export const PLAYER = {
  radius: 0.34,
  standHeight: 1.8,
  crouchHeight: 1.2,
  standEye: 1.64,
  crouchEye: 1.08,
  maxHealth: 100,
  /** Seconds after taking damage before health regenerates. */
  regenDelay: 4.5,
  regenPerSecond: 28,
  respawnTime: 3,
  /** Spawn protection (seconds) — cancelled when the player fires. */
  spawnProtection: 1.5,
} as const;

export const MOVE = {
  walkSpeed: 6.6,
  sprintSpeed: 6.9,
  crouchSpeed: 3.3,
  adsSpeed: 4.2,
  /**
   * Ground acceleration (~0.1 s to walk speed). With friction it also caps top speed at
   * groundAccel / friction (× wish/walk while sprinting), so it must stay above
   * walkSpeed × friction or the configured speeds are never reached.
   */
  groundAccel: 100,
  airAccel: 14,
  friction: 8,
  gravity: 22,
  jumpVelocity: 7.6,
  /** Grace window after leaving ground in which a jump is still allowed. */
  coyoteTime: 0.1,
  jumpBuffer: 0.12,
  slideSpeed: 15,
  /** 1.27 s: DEADSHOT's slide, timed by the owner. */
  slideDuration: 1.27,
  slideCooldown: 1,
  slideFriction: 1.15,
  /** Crouch transition speed (fraction of full crouch per second). */
  crouchRate: 9,
  maxFallSpeed: 40,
  stepHeight: 0.45,
  maxSlopeDeg: 50,
};
/** Shipped movement values. MOVE itself stays writable so the client's tuning panel can try values offline. */
export const MOVE_DEFAULTS: Readonly<typeof MOVE> = Object.freeze({ ...MOVE });

/** Rapier collision groups: (membership << 16) | filter. */
export const GROUP_MAP = 0x0001;
export const GROUP_PLAYER = 0x0002;
export const GROUP_QUERY = 0x0004;
export const groups = (membership: number, filter: number): number =>
  ((membership & 0xffff) << 16) | (filter & 0xffff);
export const COLLIDE_MAP = groups(GROUP_MAP, 0xffff);
export const COLLIDE_PLAYER = groups(GROUP_PLAYER, GROUP_MAP);
export const QUERY_MAP_ONLY = groups(GROUP_QUERY, GROUP_MAP);

/**
 * Hitbox geometry relative to the player's feet, matched to the realistic
 * 1.80 m operator model (helmeted head, plate-carrier torso).
 */
export const HITBOX = {
  headRadius: 0.19,
  headOffsetStand: 1.59,
  headOffsetCrouch: 1.13,
  bodyRadius: 0.33,
  bodyBottom: 0.22,
  bodyTopStand: 1.36,
  bodyTopCrouch: 0.9,
} as const;

/** How far back (seconds) the server keeps hitbox history for lag compensation. */
export const LAG_HISTORY_SECONDS = 1;
/** Max lag compensation: 400 ms (supports ~250 ms RTT + 100 ms interpolation). */
export const MAX_REWIND_TICKS = 24;

/** Total combatants (humans + bots) per match. */
export const MAX_PLAYERS = 12;

export const NET = {
  /** Server → client schema patch interval (60 Hz: one patch per tick). */
  patchMs: 16,
  /** Client renders remote players this far behind the newest server tick (50 ms). */
  interpTicks: 3,
  /** Client sends an input packet every tick (with redundancy). */
  sendEveryTicks: 1,
  /** Each packet carries the last N commands so a dropped packet loses nothing. */
  redundancy: 3,
  /** Server flushes buffered gameplay events every N ticks. */
  eventFlushTicks: 2,
  /** Intermission between matches (seconds). */
  intermission: 12,
  defaultPort: 2567,
} as const;

/** Team colours [red, blue]. A player's team is carried by their colour (already replicated). */
export const TEAM_COLORS = [0xe5484d, 0x3b82f6] as const;
/** Display names by team index (TEAM_COLORS): 0 = red = Team B, 1 = blue = Team A (as in the match lobby). */
export const TEAM_NAMES = ["Team B", "Team A"] as const;
/**
 * Colour of a player who joined a live team match and has not picked a team yet
 * (PlayerSnapshot.pending): neutral grey, not a team colour, so they count for neither side.
 */
export const PENDING_COLOR = 0x8a919c;
/** 0 = red, 1 = blue, -1 = not a team colour. */
export const teamIndex = (color: number): number => (color === TEAM_COLORS[0] ? 0 : color === TEAM_COLORS[1] ? 1 : -1);
