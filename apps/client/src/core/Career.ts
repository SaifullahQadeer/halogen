import { teamIndex, type WorldSnapshot, isTeamMode } from "@halogen/shared";

/** Lifetime stats of this browser's player (localStorage only). */
export interface CareerData {
  matches: number;
  wins: number;
  kills: number;
  deaths: number;
  headshots: number;
  shotsFired: number;
  shotsHit: number;
  xp: number;
}

const KEY = "halogen.career.v1";
const EMPTY: CareerData = { matches: 0, wins: 0, kills: 0, deaths: 0, headshots: 0, shotsFired: 0, shotsHit: 0, xp: 0 };

const RANKS = ["Recruit", "Private", "Corporal", "Sergeant", "Staff Sergeant", "Lieutenant", "Captain", "Major", "Colonel", "Commander"];

/** XP needed to go from `level` to `level + 1` (gentle curve). */
const stepXp = (level: number) => 1000 + (level - 1) * 250;

export const levelOf = (xp: number) => {
  let level = 1;
  let rest = xp;
  while (rest >= stepXp(level) && level < 100) {
    rest -= stepXp(level);
    level++;
  }
  const need = stepXp(level);
  // Ten ranks, each with three grades (Sergeant I–III), then Commander.
  const r = Math.min(RANKS.length - 1, Math.floor((level - 1) / 3));
  const grade = r === RANKS.length - 1 ? "" : ` ${["I", "II", "III"][(level - 1) % 3]}`;
  return { level, into: rest, need, progress: rest / need, rank: `${RANKS[r]}${grade}`, tier: r };
};

export const loadCareer = (): CareerData => {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...EMPTY };
    const j = JSON.parse(raw) as Partial<CareerData>;
    const out = { ...EMPTY };
    for (const k of Object.keys(EMPTY) as (keyof CareerData)[]) if (typeof j[k] === "number" && Number.isFinite(j[k])) out[k] = j[k] as number;
    return out;
  } catch {
    return { ...EMPTY };
  }
};

/** XP per headshot hit (shown in the match as "Headshot +50"). */
export const HEADSHOT_XP = 50;

/** Add a finished match (call once, at match end). Returns the XP earned. */
export const recordMatch = (snap: WorldSnapshot, localId: string): number => {
  const me = snap.players.find((p) => p.id === localId);
  if (!me || me.pending) return 0;
  const team = isTeamMode(snap.mode) ? teamIndex(me.color) : -1;
  const winner = snap.players.find((p) => p.id === snap.winnerId);
  const won = team >= 0 ? !!winner && teamIndex(winner.color) === team : snap.winnerId === localId;
  const earned = me.kills * 100 + me.headshots * HEADSHOT_XP + me.assists * 40 + (won ? 500 : 150);
  const c = loadCareer();
  c.matches++;
  if (won) c.wins++;
  c.kills += me.kills;
  c.deaths += me.deaths;
  c.headshots += me.headshots;
  c.shotsFired += me.shotsFired;
  c.shotsHit += me.shotsHit;
  c.xp += earned;
  try {
    localStorage.setItem(KEY, JSON.stringify(c));
  } catch {
    /* private mode: stats just don't persist */
  }
  return earned;
};
