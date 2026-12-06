/** Every way a match can be played. */
export type MatchMode = "ffa" | "tdm" | "2v2" | "kc" | "tkc" | "dom" | "ctf";

export interface ModeInfo {
  id: MatchMode;
  name: string;
  /** Short label for buttons. */
  short: string;
  sub: string;
  /** Two teams (red / blue) instead of everyone for themselves. */
  team: boolean;
  /** Players a match is filled up to, humans plus bots. */
  size: number;
  /** How the match is won: kills, dog tags, held points or flags. */
  kind: "kills" | "tags" | "points" | "flags";
  /** What the lobby's "first to" number means in this mode. */
  limit: (killLimit: number) => number;
  /** The unit the limit counts, for the HUD. */
  unit: string;
}

const same = (n: number) => n;

export const MODES: Record<MatchMode, ModeInfo> = {
  ffa: { id: "ffa", name: "Free For All", short: "FFA", sub: "Everyone for themselves", team: false, size: 8, kind: "kills", limit: same, unit: "kills" },
  tdm: { id: "tdm", name: "Team Deathmatch", short: "TDM", sub: "The team with the most kills wins", team: true, size: 8, kind: "kills", limit: same, unit: "kills" },
  "2v2": { id: "2v2", name: "2v2", short: "2v2", sub: "Two against two, first team to the kill limit", team: true, size: 4, kind: "kills", limit: same, unit: "kills" },
  kc: { id: "kc", name: "Kill Confirmed", short: "Confirm", sub: "Collect the tag a player drops to confirm the kill", team: false, size: 8, kind: "tags", limit: (k) => k * 20, unit: "points" },
  tkc: { id: "tkc", name: "Team Kill Confirmed", short: "Team KC", sub: "Confirm enemy tags (20), deny your own (10)", team: true, size: 8, kind: "tags", limit: (k) => k * 20, unit: "points" },
  dom: { id: "dom", name: "Domination", short: "Dom", sub: "Hold the three points A, B and C", team: true, size: 8, kind: "points", limit: (k) => k * 8, unit: "points" },
  ctf: { id: "ctf", name: "Capture The Flag", short: "CTF", sub: "Carry the enemy flag to your base: first to 3", team: true, size: 8, kind: "flags", limit: () => 3, unit: "captures" },
};

/** The order modes are listed in. */
export const MODE_LIST: ModeInfo[] = [MODES.ffa, MODES.tdm, MODES["2v2"], MODES.kc, MODES.tkc, MODES.dom, MODES.ctf];

export const isMode = (v: unknown): v is MatchMode => typeof v === "string" && v in MODES;
export const isTeamMode = (m: MatchMode): boolean => MODES[m].team;
/** Modes where a kill itself scores (and the kill limit ends the match). */
export const killsScore = (m: MatchMode): boolean => MODES[m].kind === "kills";
