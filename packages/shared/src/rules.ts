/**
 * Private-match rules, as in DEADSHOT's "Match settings": each rule is a row of options; a match keeps the
 * chosen option's index per rule (a short digit string on the wire) and the sim reads the resolved values.
 */
export interface RuleOption {
  label: string;
  value: number;
}
export interface RuleDef {
  key: keyof Rules;
  label: string;
  options: RuleOption[];
  /** Index of the normal option. */
  normal: number;
}

/** Resolved values the sim uses (1 = unchanged unless noted). */
export interface Rules {
  /** Damage multiplier (One Shot = 999). */
  damage: number;
  /** Shots per second multiplier. */
  fireRate: number;
  /** 1: only headshots hurt. */
  headshotsOnly: number;
  /** Multiplier of the in-air spread (0 = jumping costs no accuracy). */
  jumpAccuracy: number;
  maxHealth: number;
  /** Health regeneration multiplier (0 = none). */
  regen: number;
  /** Fraction of max health the killer gets back. */
  healOnKill: number;
  /** Respawn delay multiplier. */
  respawn: number;
  /** Jump speed multiplier. */
  jumpHeight: number;
  gravity: number;
  moveSpeed: number;
  /** Slide cooldown multiplier (negative: sliding is off). */
  slideDelay: number;
  /** 1: guns never run dry. */
  infiniteAmmo: number;
  /** Reload time multiplier. */
  reloadSpeed: number;
}

const o = (label: string, value: number): RuleOption => ({ label, value });

export const RULE_DEFS: RuleDef[] = [
  { key: "damage", label: "Damage", options: [o("Low", 0.5), o("Normal", 1), o("High", 1.6), o("One Shot", 999)], normal: 1 },
  { key: "fireRate", label: "Fire Rate", options: [o("Normal", 1), o("Fast", 1.4), o("Very Fast", 2)], normal: 0 },
  { key: "headshotsOnly", label: "Headshots Only", options: [o("Off", 0), o("On", 1)], normal: 0 },
  { key: "jumpAccuracy", label: "Jump Accuracy", options: [o("Poor", 2), o("Normal", 1), o("Perfect", 0)], normal: 1 },
  { key: "maxHealth", label: "Max Health", options: [o("Half", 50), o("Normal", 100), o("Double", 200)], normal: 1 },
  { key: "regen", label: "Health Regen", options: [o("None", 0), o("Normal", 1), o("Fast", 2.5)], normal: 1 },
  { key: "healOnKill", label: "Heal On Kill", options: [o("Off", 0), o("Half", 0.5), o("Full", 1)], normal: 0 },
  { key: "respawn", label: "Respawn Time", options: [o("Instant", 0.05), o("Normal", 1), o("Long", 2.5)], normal: 1 },
  { key: "jumpHeight", label: "Jump Height", options: [o("Normal", 1), o("High", 1.25), o("Moon", 1.7)], normal: 0 },
  { key: "gravity", label: "Gravity", options: [o("Very Low", 0.35), o("Low", 0.65), o("Normal", 1), o("High", 1.5)], normal: 2 },
  { key: "moveSpeed", label: "Move Speed", options: [o("Slow", 0.7), o("Normal", 1), o("Fast", 1.3), o("Turbo", 1.7)], normal: 1 },
  { key: "slideDelay", label: "Slide Delay", options: [o("None", 0), o("Normal", 1), o("Long", 2.5), o("No Sliding", -1)], normal: 1 },
  { key: "infiniteAmmo", label: "Infinite Ammo", options: [o("Off", 0), o("On", 1)], normal: 0 },
  { key: "reloadSpeed", label: "Reload Speed", options: [o("Normal", 1), o("Fast", 0.55), o("Instant", 0.05)], normal: 0 },
];

/** The normal option of every rule. */
export const DEFAULT_RULE_INDEX: number[] = RULE_DEFS.map((d) => d.normal);

/** Option indices (clamped; missing entries normal) → resolved values. */
export const resolveRules = (index: readonly number[] = DEFAULT_RULE_INDEX): Rules => {
  const out: Record<string, number> = {};
  RULE_DEFS.forEach((d, i) => {
    const k = Math.min(d.options.length - 1, Math.max(0, Math.trunc(index[i] ?? d.normal)));
    out[d.key] = d.options[k].value;
  });
  return out as unknown as Rules;
};

export const NORMAL_RULES: Rules = resolveRules();

/** Option indices ↔ a digit string ("11001..."), one digit per rule. */
export const encodeRules = (index: readonly number[]): string => RULE_DEFS.map((d, i) => String(Math.min(d.options.length - 1, Math.max(0, Math.trunc(index[i] ?? d.normal))))).join("");
export const decodeRules = (s: unknown): number[] =>
  RULE_DEFS.map((d, i) => {
    const ch = typeof s === "string" ? (s[i] ?? "") : "";
    const n = /^[0-9]$/.test(ch) ? Number(ch) : NaN;
    return Number.isInteger(n) && n >= 0 && n < d.options.length ? n : d.normal;
  });
export const isNormalRules = (index: readonly number[]): boolean => RULE_DEFS.every((d, i) => (index[i] ?? d.normal) === d.normal);
