import type { WeaponId } from "@halogen/shared";

/**
 * Sample-level gun sound synthesis (no audio files). Every sound is computed
 * straight into Float32Arrays and wrapped in AudioBuffers once, at first use:
 *
 *  - shots: a sub-millisecond muzzle crack, bore body, chamber bark, a pitched
 *    chest thump and air, soft-clipped together; the shooter's own copy adds
 *    the mechanical action as damped metal modes (decaying sine partials at
 *    the frequencies real steel parts ring at), which is what makes clicks
 *    sound like metal instead of filtered noise;
 *  - tails, rendered separately and mixed by where the listener stands: an
 *    outdoor tail (discrete wall slap-backs that get duller, plus rolling
 *    rumble) and an indoor tail (low room modes and flutter echoes);
 *  - reload foley: magazine, bolt, pump, shell and slide parts, all modal.
 *
 * Shots and tails are stereo (independent left/right noise) for width, with
 * four (shots) or two (tails) variations so automatic fire never loops.
 */

export type Rng = () => number;
export const rng = (seed: number): Rng => {
  let a = seed >>> 0 || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const TAU = Math.PI * 2;
const len = (sr: number, s: number) => Math.max(1, Math.round(sr * s));

const noise = (n: number, r: Rng) => {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = r() * 2 - 1;
  return x;
};

/** RBJ biquad in place. */
const biquad = (x: Float32Array, type: "lp" | "hp" | "bp", f: number, q: number, sr: number) => {
  const w = (TAU * Math.min(f, sr * 0.45)) / sr;
  const cs = Math.cos(w),
    sn = Math.sin(w),
    al = sn / (2 * q);
  let b0: number, b1: number, b2: number;
  if (type === "lp") {
    b0 = (1 - cs) / 2;
    b1 = 1 - cs;
    b2 = b0;
  } else if (type === "hp") {
    b0 = (1 + cs) / 2;
    b1 = -(1 + cs);
    b2 = b0;
  } else {
    b0 = al;
    b1 = 0;
    b2 = -al;
  }
  const a0 = 1 + al,
    a1 = -2 * cs,
    a2 = 1 - al;
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i];
    const y = (b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = xi;
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
  return x;
};

/** One-pole low-pass whose cutoff glides exponentially from f0 to f1 over the buffer. */
const glideLp = (x: Float32Array, f0: number, f1: number, sr: number) => {
  let y = 0;
  const n = x.length;
  const step = Math.pow(f1 / f0, 1 / n);
  let f = f0;
  for (let i = 0; i < n; i++) {
    const w = (TAU * f) / sr;
    y += (w / (1 + w)) * (x[i] - y);
    x[i] = y;
    f *= step;
  }
  return x;
};

/** Linear attack then exponential decay (time constant `decay`). */
const env = (x: Float32Array, attack: number, decay: number, sr: number) => {
  const a = Math.max(1, attack * sr);
  const k = Math.exp(-1 / (decay * sr));
  let g = 1;
  for (let i = 0; i < x.length; i++) {
    if (i < a) x[i] *= i / a;
    else {
      x[i] *= g;
      g *= k;
    }
  }
  return x;
};

/** Filtered, enveloped noise burst. */
const burst = (sr: number, r: Rng, dur: number, decay: number, o: { hp?: number; lp?: number; bp?: number; q?: number; att?: number } = {}) => {
  const x = noise(len(sr, dur), r);
  if (o.hp) biquad(x, "hp", o.hp, 0.707, sr);
  if (o.lp) biquad(x, "lp", o.lp, 0.707, sr);
  if (o.bp) biquad(x, "bp", o.bp, o.q ?? 1, sr);
  return env(x, o.att ?? 0.0006, decay, sr);
};

/** Damped sine partials [freq, decay, amp]: how struck metal rings. */
const modes = (sr: number, dur: number, parts: [number, number, number][], r: Rng) => {
  const x = new Float32Array(len(sr, dur));
  for (const [f, d, a] of parts) {
    const ph = r() * TAU;
    const w = (TAU * Math.min(f, sr * 0.45)) / sr;
    const rr = Math.exp(-1 / (d * sr));
    const c1 = 2 * rr * Math.cos(w),
      c2 = rr * rr;
    let y2 = Math.sin(ph),
      y1 = rr * Math.sin(ph + w);
    const end = Math.min(x.length, Math.ceil(d * sr * 9)); // below -78 dB after 9 time constants
    if (end > 0) x[0] += a * y2;
    if (end > 1) x[1] += a * y1;
    for (let i = 2; i < end; i++) {
      const y = c1 * y1 - c2 * y2;
      x[i] += a * y;
      y2 = y1;
      y1 = y;
    }
  }
  return x;
};

/** Pitched thump: sine gliding f0 → f1 with an exponential decay. */
const thump = (sr: number, dur: number, f0: number, f1: number, decay: number) => {
  const x = new Float32Array(len(sr, dur));
  let ph = 0,
    f = f0,
    g = 1;
  const step = Math.pow(f1 / f0, 1 / x.length);
  const k = Math.exp(-1 / (decay * sr));
  const att = 0.002 * sr;
  for (let i = 0; i < x.length; i++) {
    ph += (TAU * f) / sr;
    x[i] = Math.sin(ph) * (i < att ? i / att : 1) * g;
    f *= step;
    g *= k;
  }
  return x;
};

const mix = (dst: Float32Array, src: Float32Array, at: number, gain: number, sr: number) => {
  const o = Math.round(at * sr);
  for (let i = 0; i < src.length && o + i < dst.length; i++) if (o + i >= 0) dst[o + i] += src[i] * gain;
};

const softclip = (x: Float32Array, drive: number) => {
  const n = Math.tanh(drive);
  for (let i = 0; i < x.length; i++) x[i] = Math.tanh(x[i] * drive) / n;
  return x;
};

const peakTo = (chs: Float32Array[], peak: number) => {
  let m = 0;
  for (const c of chs) for (let i = 0; i < c.length; i++) m = Math.max(m, Math.abs(c[i]));
  if (m > 0) for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= peak / m;
  // Short fade-out so tails never click when cut.
  for (const c of chs) {
    const f = Math.min(c.length, 256);
    for (let i = 0; i < f; i++) c[c.length - 1 - i] *= i / f;
  }
  return chs;
};

// ── Recipes ──────────────────────────────────────────────────────────

interface Recipe {
  len: number;
  crackHz: number;
  crack: number;
  thumpHz: number;
  thumpEnd: number;
  thump: number;
  bodyHp: number;
  bodyLp: number;
  bodyDecay: number;
  body: number;
  barkHz: number;
  bark: number;
  air: number;
  sub: number;
  drive: number;
  action: "carrier" | "heavy" | "slide" | "none";
  tail: TailKind;
}

export type TailKind = "rifle" | "shotgun" | "sniper" | "pistol";

/** Vanta 5.56 rifle · Breaker 12 ga double-barrel · Ravager 12 ga semi-auto · Lance .308 bolt · Sting 9 mm pistol · Hornet and MP40 9 mm SMGs. */
const RECIPES: Record<WeaponId, Recipe> = {
  vanta: { len: 0.55, crackHz: 2600, crack: 2.6, thumpHz: 160, thumpEnd: 45, thump: 0.62, bodyHp: 300, bodyLp: 2500, bodyDecay: 0.03, body: 1.5, barkHz: 760, bark: 0.9, air: 0.34, sub: 0, drive: 1.5, action: "carrier", tail: "rifle" },
  breaker: { len: 0.85, crackHz: 1900, crack: 2.0, thumpHz: 110, thumpEnd: 32, thump: 1.0, bodyHp: 110, bodyLp: 1700, bodyDecay: 0.07, body: 2.1, barkHz: 420, bark: 1.25, air: 0.24, sub: 0.7, drive: 2.3, action: "none", tail: "shotgun" },
  ravager: { len: 0.75, crackHz: 2100, crack: 2.1, thumpHz: 122, thumpEnd: 36, thump: 0.92, bodyHp: 140, bodyLp: 1900, bodyDecay: 0.055, body: 1.9, barkHz: 480, bark: 1.1, air: 0.26, sub: 0.5, drive: 2.1, action: "heavy", tail: "shotgun" },
  lance: { len: 0.7, crackHz: 3200, crack: 3.3, thumpHz: 140, thumpEnd: 38, thump: 0.9, bodyHp: 200, bodyLp: 3000, bodyDecay: 0.05, body: 1.8, barkHz: 650, bark: 1.0, air: 0.45, sub: 0.35, drive: 1.8, action: "none", tail: "sniper" },
  sting: { len: 0.4, crackHz: 3400, crack: 2.2, thumpHz: 210, thumpEnd: 70, thump: 0.45, bodyHp: 450, bodyLp: 3200, bodyDecay: 0.02, body: 1.2, barkHz: 1100, bark: 0.7, air: 0.3, sub: 0, drive: 1.4, action: "slide", tail: "pistol" },
  mp40: { len: 0.5, crackHz: 2800, crack: 2.2, thumpHz: 170, thumpEnd: 50, thump: 0.55, bodyHp: 320, bodyLp: 2700, bodyDecay: 0.028, body: 1.4, barkHz: 880, bark: 0.8, air: 0.3, sub: 0, drive: 1.5, action: "carrier", tail: "pistol" },
  hornet: { len: 0.45, crackHz: 3000, crack: 2.3, thumpHz: 180, thumpEnd: 55, thump: 0.5, bodyHp: 350, bodyLp: 2900, bodyDecay: 0.025, body: 1.3, barkHz: 950, bark: 0.75, air: 0.3, sub: 0, drive: 1.5, action: "carrier", tail: "pistol" },
};

export const tailOf = (w: WeaponId): TailKind => RECIPES[w].tail;

/** One channel of a shot. `local`: the shooter's copy, with the action noise. */
const shotChannel = (w: WeaponId, sr: number, r: Rng, v: number, local: boolean) => {
  const R = RECIPES[w];
  const n = [1, 0.955, 1.045, 0.985][v & 3];
  const s = [1, 1.12, 0.9, 1.05][v & 3];
  const o = new Float32Array(len(sr, R.len));
  mix(o, burst(sr, r, 0.012, 0.0011, { hp: R.crackHz * s }), 0, R.crack, sr); // muzzle crack
  mix(o, burst(sr, r, 0.02, 0.003, { hp: 1200, lp: 8000 }), 0.0002, 1.2, sr); // snap
  mix(o, thump(sr, 0.12, R.thumpHz * n, R.thumpEnd * n, 0.028), 0, R.thump, sr); // chest punch
  if (R.sub > 0) mix(o, thump(sr, 0.25, 62 * n, 34, 0.07), 0.003, R.sub, sr);
  mix(o, burst(sr, r, R.bodyDecay * 7, R.bodyDecay, { hp: R.bodyHp * n, lp: R.bodyLp * n * s, att: 0.0012 }), 0, R.body, sr); // bore body
  mix(o, burst(sr, r, 0.09, 0.016, { bp: R.barkHz * n, q: 2.2, att: 0.001 }), 0, R.bark, sr); // chamber bark
  mix(o, burst(sr, r, 0.16, 0.04, { hp: 4800 }), 0.001, R.air, sr); // air
  if (local && R.action !== "none") {
    const k = R.action === "heavy" ? 0.78 : 1;
    const t0 = R.action === "slide" ? 0.02 : 0.035 + (v - 1.5) * 0.0015;
    if (R.action === "slide") {
      mix(o, modes(sr, 0.05, [[2840, 0.004, 1], [4130, 0.004, 0.7], [6320, 0.003, 0.5], [1210, 0.008, 0.4]], r), t0, 0.3, sr);
      mix(o, burst(sr, r, 0.006, 0.0012, { hp: 2000 }), t0, 0.25, sr);
      mix(o, modes(sr, 0.08, [[930, 0.018, 1], [1870, 0.012, 0.5]], r), t0 + 0.022, 0.16, sr);
    } else {
      // Bolt carrier back, then home; buffer spring rings under it.
      mix(o, modes(sr, 0.05, [[2150 * n * k, 0.007, 1], [3420 * n * k, 0.006, 0.7], [5230 * k, 0.004, 0.5], [880 * n * k, 0.012, 0.5]], r), t0, 0.26 / k, sr);
      mix(o, burst(sr, r, 0.012, 0.002, { bp: 3100 * k, q: 1.2 }), t0, 0.3, sr);
      mix(o, modes(sr, 0.05, [[1780 * n * k, 0.008, 1], [2890 * n * k, 0.006, 0.6], [640 * n * k, 0.02, 0.5]], r), t0 + 0.027, 0.17 / k, sr);
      mix(o, burst(sr, r, 0.01, 0.002, { bp: 2400 * k, q: 1.2 }), t0 + 0.027, 0.16, sr);
      mix(o, modes(sr, 0.2, [[712 * n, 0.05, 1], [1466 * n, 0.03, 0.4]], r), t0 + 0.03, 0.035, sr);
    }
  }
  return softclip(o, R.drive);
};

/** Stereo shot (independent noise per side). */
export const renderShot = (w: WeaponId, sr: number, seed: number, v: number, local: boolean) =>
  peakTo([shotChannel(w, sr, rng(seed), v, local), shotChannel(w, sr, rng(seed + 977), v, local)], 0.97);

const TAIL: Record<TailKind, { gain: number; len: number; bright: number }> = {
  rifle: { gain: 1, len: 1, bright: 1 },
  shotgun: { gain: 1.25, len: 1.2, bright: 0.85 },
  sniper: { gain: 1.4, len: 1.35, bright: 1.05 },
  pistol: { gain: 0.7, len: 0.8, bright: 1.1 },
};

/** Open air: slap-backs off distant walls (duller each time) plus a rolling rumble. */
const outdoorChannel = (kind: TailKind, sr: number, r: Rng, alt: boolean) => {
  const T = TAIL[kind];
  const o = new Float32Array(len(sr, 1.55 * T.len));
  const taps: [number, number, number][] = alt
    ? [[0.058, 0.5, 4200], [0.097, 0.4, 3300], [0.139, 0.28, 2500], [0.176, 0.2, 1900], [0.262, 0.1, 1300]]
    : [[0.066, 0.52, 4600], [0.088, 0.34, 3600], [0.124, 0.3, 2700], [0.169, 0.22, 2000], [0.231, 0.12, 1400]];
  for (const [at, g, lp] of taps) mix(o, burst(sr, r, 0.09, 0.016, { hp: 420, lp: lp * T.bright }), at * T.len + (r() - 0.5) * 0.008, g * (0.8 + r() * 0.3), sr);
  const roll = noise(len(sr, 1.5 * T.len), r);
  glideLp(roll, 3400 * T.bright, 380, sr);
  biquad(roll, "hp", 130, 0.7, sr);
  mix(o, env(roll, 0.05, 0.3 * T.len, sr), 0.03, 0.55, sr);
  const low = noise(len(sr, 1.2 * T.len), r);
  biquad(low, "lp", 150, 0.7, sr);
  mix(o, env(low, 0.03, 0.26 * T.len, sr), 0.02, 0.9, sr);
  return o;
};

/** Under a roof: low room modes and flutter echoes between close walls. */
const indoorChannel = (kind: TailKind, sr: number, r: Rng, alt: boolean) => {
  const T = TAIL[kind];
  const o = new Float32Array(len(sr, 2.0 * T.len));
  const wash = noise(len(sr, 1.9 * T.len), r);
  glideLp(wash, 2400 * T.bright, 260, sr);
  mix(o, env(wash, 0.012, 0.42 * T.len, sr), 0.008, 0.6, sr);
  for (const [f, g] of [[54, 1], [81, 0.8], [117, 0.6], [163, 0.45], [228, 0.3]] as const) {
    const m = noise(len(sr, 1.6 * T.len), r);
    biquad(m, "bp", f * (alt ? 1.06 : 1), 9, sr);
    mix(o, env(m, 0.02, 0.5 * T.len, sr), 0.01, g * 2.4, sr);
  }
  const gap = alt ? 0.051 : 0.044;
  for (let u = 1; u < 9; u++) mix(o, burst(sr, r, 0.05, 0.009, { hp: 500, lp: 3800 / (1 + u * 0.35) }), gap * u + (r() - 0.5) * 0.006, 0.42 * Math.pow(0.74, u), sr);
  return o;
};

/** The two channels of a tail rendered as separate steps (so a caller can yield between them). */
export const tailSteps = (kind: TailKind, indoor: boolean, sr: number, seed: number, v: number) => {
  const ch = indoor ? indoorChannel : outdoorChannel;
  const out: Float32Array[] = [];
  return {
    left: () => out.push(ch(kind, sr, rng(seed), v === 1)),
    right: () => out.push(ch(kind, sr, rng(seed + 131), v !== 1)),
    done: () => peakTo(out, indoor ? 0.62 * TAIL[kind].gain : 0.5 * TAIL[kind].gain),
  };
};

// ── Reload foley ─────────────────────────────────────────────────────

export type FoleyId = "magRelease" | "magOut" | "magIn" | "boltRelease" | "pumpBack" | "pumpFwd" | "shellIn" | "boltUp" | "boltBack" | "boltFwd" | "boltDown" | "slideRelease" | "chargeBack" | "chargeFwd" | "handle" | "breakOpen" | "breakShut";

const FOLEY: Record<FoleyId, (sr: number, r: Rng) => Float32Array> = {
  magRelease: (sr, r) => {
    const o = new Float32Array(len(sr, 0.08));
    mix(o, modes(sr, 0.05, [[3000, 0.004, 1], [4500, 0.003, 0.6]], r), 0, 0.5, sr);
    mix(o, burst(sr, r, 0.01, 0.002, { bp: 3000, q: 1.2 }), 0, 0.4, sr);
    return o;
  },
  magOut: (sr, r) => {
    const o = new Float32Array(len(sr, 0.25));
    const sc = noise(len(sr, 0.18), r);
    biquad(sc, "bp", 2200, 1.4, sr);
    mix(o, env(sc, 0.03, 0.05, sr), 0, 0.35, sr);
    mix(o, modes(sr, 0.1, [[1200, 0.02, 1], [2600, 0.012, 0.5]], r), 0.12, 0.25, sr);
    return o;
  },
  magIn: (sr, r) => {
    const o = new Float32Array(len(sr, 0.3));
    const sc = noise(len(sr, 0.1), r);
    biquad(sc, "bp", 1800, 1.4, sr);
    mix(o, env(sc, 0.02, 0.03, sr), 0, 0.25, sr);
    mix(o, thump(sr, 0.08, 190, 100, 0.02), 0.06, 0.6, sr);
    mix(o, modes(sr, 0.15, [[1310, 0.03, 1], [2460, 0.024, 0.8], [3920, 0.016, 0.6]], r), 0.06, 0.45, sr);
    mix(o, burst(sr, r, 0.01, 0.002, { hp: 2400 }), 0.061, 0.4, sr);
    return o;
  },
  boltRelease: (sr, r) => {
    const o = new Float32Array(len(sr, 0.38));
    mix(o, modes(sr, 0.03, [[2900, 0.005, 1], [4600, 0.004, 0.6]], r), 0, 0.3, sr);
    mix(o, burst(sr, r, 0.03, 0.01, { bp: 2200, q: 0.8 }), 0.004, 0.25, sr);
    mix(o, burst(sr, r, 0.02, 0.004, { hp: 1200 }), 0.03, 1, sr);
    mix(o, thump(sr, 0.06, 230, 105, 0.015), 0.03, 0.8, sr);
    mix(o, modes(sr, 0.15, [[1310, 0.03, 1], [2460, 0.024, 0.8], [3920, 0.016, 0.6], [5640, 0.01, 0.45], [7900, 0.006, 0.3]], r), 0.03, 0.36, sr);
    mix(o, modes(sr, 0.3, [[722, 0.075, 1], [1451, 0.05, 0.35]], r), 0.032, 0.1, sr);
    return softclip(o, 1.3);
  },
  pumpBack: (sr, r) => {
    const o = new Float32Array(len(sr, 0.2));
    const sl = noise(len(sr, 0.12), r);
    biquad(sl, "bp", 1300, 1.6, sr);
    mix(o, env(sl, 0.03, 0.04, sr), 0, 0.3, sr);
    mix(o, modes(sr, 0.1, [[1500, 0.02, 1], [2300, 0.015, 0.6], [3400, 0.008, 0.4]], r), 0.07, 0.5, sr);
    mix(o, thump(sr, 0.07, 180, 110, 0.02), 0.07, 0.5, sr);
    return o;
  },
  pumpFwd: (sr, r) => {
    const o = new Float32Array(len(sr, 0.2));
    mix(o, modes(sr, 0.12, [[2100, 0.02, 1], [3300, 0.012, 0.6], [4700, 0.007, 0.4]], r), 0.05, 0.55, sr);
    mix(o, thump(sr, 0.07, 210, 130, 0.02), 0.05, 0.5, sr);
    mix(o, burst(sr, r, 0.01, 0.002, { hp: 2000 }), 0.05, 0.4, sr);
    return o;
  },
  shellIn: (sr, r) => {
    // Hull pushed past the loading gate: plastic scuff, the brass rim clicking over the
    // shell latch, then the thumb driving it home against the magazine spring.
    const o = new Float32Array(len(sr, 0.16));
    const sc = noise(len(sr, 0.04), r);
    biquad(sc, "bp", 2600, 1.2, sr);
    mix(o, env(sc, 0.012, 0.01, sr), 0, 0.22, sr);
    mix(o, modes(sr, 0.05, [[3900, 0.005, 1], [5600, 0.004, 0.6], [2450, 0.006, 0.4]], r), 0.026, 0.3, sr);
    mix(o, burst(sr, r, 0.006, 0.001, { hp: 2500 }), 0.026, 0.25, sr);
    mix(o, thump(sr, 0.07, 250, 125, 0.018), 0.04, 0.55, sr);
    mix(o, modes(sr, 0.1, [[1900, 0.016, 1], [3100, 0.011, 0.6], [880, 0.025, 0.4]], r), 0.041, 0.3, sr);
    return softclip(o, 1.2);
  },
  boltUp: (sr, r) => modes(sr, 0.06, [[2900, 0.008, 1], [4300, 0.006, 0.6]], r),
  boltBack: (sr, r) => {
    const o = new Float32Array(len(sr, 0.18));
    const sl = noise(len(sr, 0.1), r);
    biquad(sl, "bp", 1500, 1.8, sr);
    mix(o, env(sl, 0.02, 0.03, sr), 0, 0.25, sr);
    mix(o, modes(sr, 0.1, [[1700, 0.02, 1], [2800, 0.012, 0.6]], r), 0.06, 0.55, sr);
    return o;
  },
  boltFwd: (sr, r) => {
    const o = new Float32Array(len(sr, 0.18));
    mix(o, modes(sr, 0.12, [[2000, 0.022, 1], [3150, 0.014, 0.6], [4800, 0.008, 0.4]], r), 0.04, 0.6, sr);
    mix(o, thump(sr, 0.06, 200, 120, 0.018), 0.04, 0.4, sr);
    return o;
  },
  boltDown: (sr, r) => modes(sr, 0.08, [[3100, 0.01, 1], [4700, 0.006, 0.5]], r),
  slideRelease: (sr, r) => {
    const o = new Float32Array(len(sr, 0.16));
    mix(o, modes(sr, 0.08, [[3300, 0.008, 1], [4100, 0.006, 0.6], [6200, 0.004, 0.4]], r), 0, 0.6, sr);
    mix(o, thump(sr, 0.05, 260, 150, 0.015), 0.004, 0.35, sr);
    mix(o, burst(sr, r, 0.008, 0.0015, { hp: 3000 }), 0, 0.4, sr);
    return o;
  },
  /** Charging handle pulled to the rear: spring-loaded slide, then the stop. */
  chargeBack: (sr, r) => {
    const o = new Float32Array(len(sr, 0.2));
    const sl = noise(len(sr, 0.09), r);
    biquad(sl, "bp", 1900, 1.5, sr);
    mix(o, env(sl, 0.025, 0.03, sr), 0, 0.3, sr);
    mix(o, modes(sr, 0.12, [[1620, 0.02, 1], [2710, 0.014, 0.7], [4380, 0.008, 0.4]], r), 0.055, 0.55, sr);
    mix(o, burst(sr, r, 0.01, 0.0018, { hp: 1800 }), 0.055, 0.45, sr);
    mix(o, thump(sr, 0.06, 200, 115, 0.016), 0.055, 0.4, sr);
    return softclip(o, 1.2);
  },
  /** Bolt slamming home under spring power: the loudest beat of a reload. */
  chargeFwd: (sr, r) => {
    const o = new Float32Array(len(sr, 0.32));
    mix(o, burst(sr, r, 0.02, 0.004, { hp: 1100 }), 0, 1, sr);
    mix(o, thump(sr, 0.07, 215, 95, 0.018), 0, 0.85, sr);
    mix(o, modes(sr, 0.2, [[1180, 0.034, 1], [2230, 0.026, 0.8], [3570, 0.016, 0.6], [5210, 0.01, 0.4]], r), 0, 0.42, sr);
    mix(o, modes(sr, 0.3, [[640, 0.07, 1], [1290, 0.045, 0.3]], r), 0.002, 0.12, sr);
    return softclip(o, 1.4);
  },
  /** Double-barrel: the top lever pushed over and the barrels dropping on the hinge. */
  breakOpen: (sr, r) => {
    const o = new Float32Array(len(sr, 0.3));
    mix(o, burst(sr, r, 0.01, 0.002, { hp: 1800 }), 0.02, 0.5, sr);
    mix(o, modes(sr, 0.1, [[1500, 0.02, 1], [2400, 0.014, 0.6], [3600, 0.008, 0.4]], r), 0.02, 0.45, sr);
    mix(o, burst(sr, r, 0.02, 0.005, { hp: 900 }), 0.09, 0.9, sr);
    mix(o, thump(sr, 0.08, 200, 100, 0.02), 0.09, 0.8, sr);
    mix(o, modes(sr, 0.15, [[1180, 0.03, 1], [2230, 0.022, 0.7], [3570, 0.014, 0.5]], r), 0.09, 0.4, sr);
    return softclip(o, 1.2);
  },
  /** Barrels swung up and locked against the standing breech. */
  breakShut: (sr, r) => {
    const o = new Float32Array(len(sr, 0.3));
    mix(o, modes(sr, 0.05, [[2200, 0.006, 1], [3500, 0.005, 0.6]], r), 0, 0.3, sr);
    mix(o, burst(sr, r, 0.02, 0.004, { hp: 1100 }), 0.06, 1, sr);
    mix(o, thump(sr, 0.07, 215, 95, 0.018), 0.06, 0.85, sr);
    mix(o, modes(sr, 0.2, [[1180, 0.034, 1], [2230, 0.026, 0.8], [3570, 0.016, 0.6], [5210, 0.01, 0.4]], r), 0.06, 0.4, sr);
    return softclip(o, 1.4);
  },
  /** Hand to the pouch: cloth and webbing rustle. */
  handle: (sr, r) => {
    const o = new Float32Array(len(sr, 0.3));
    for (let k = 0; k < 2; k++) {
      const c = noise(len(sr, 0.16), r);
      biquad(c, "bp", 1100 + r() * 700, 0.9, sr);
      mix(o, env(c, 0.035, 0.04, sr), k * 0.09 + r() * 0.02, 0.22, sr);
    }
    mix(o, modes(sr, 0.06, [[2400, 0.006, 1], [3900, 0.004, 0.5]], r), 0.13, 0.08, sr); // buckle tick
    return o;
  },
};

export const FOLEY_IDS = Object.keys(FOLEY) as FoleyId[];
/** Seconds from the start of each synthesized part to its main transient (the beat it is timed to). */
export const FOLEY_HIT: Record<FoleyId, number> = {
  magRelease: 0,
  magOut: 0.12,
  magIn: 0.06,
  boltRelease: 0.03,
  pumpBack: 0.07,
  pumpFwd: 0.05,
  shellIn: 0.04,
  boltUp: 0,
  boltBack: 0.06,
  boltFwd: 0.04,
  boltDown: 0,
  slideRelease: 0,
  chargeBack: 0.055,
  chargeFwd: 0,
  handle: 0,
  breakOpen: 0.09,
  breakShut: 0.06,
};
export const renderFoley = (id: FoleyId, sr: number, seed: number) => peakTo([FOLEY[id](sr, rng(seed))], 0.8);

// ── Damage feedback and bullet impacts ───────────────────────────────

/**
 * Hit confirmation, taking damage, kill confirm and bullet impacts, rendered once
 * into buffers (one buffer source per event in a fight instead of 4-8 nodes).
 */
export type FxId = "hitBody" | "hitHead" | "kill" | "hurt" | "flesh" | "concrete" | "metal" | "ricochet" | "polymer";
/** Takes per sound, so repeated hits never sound like a loop. */
export const FX_TAKES: Record<FxId, number> = { hitBody: 3, hitHead: 2, kill: 1, hurt: 3, flesh: 3, concrete: 3, metal: 3, ricochet: 2, polymer: 2 };

/** Debris patter: sparse grains whose rate and level fall off exponentially. */
const grit = (sr: number, r: Rng, dur: number, count: number, decay: number, hp: number) => {
  const o = new Float32Array(len(sr, dur));
  for (let k = 0; k < count; k++) {
    const t = -Math.log(1 - r() * 0.985) * decay;
    if (t > dur - 0.006) continue;
    mix(o, burst(sr, r, 0.005, 0.0005 + r() * 0.0009, { hp, lp: hp * 4 }), t, Math.exp(-t / (decay * 1.6)) * (0.35 + r() * 0.65), sr);
  }
  return o;
};

/** Sharp dry tick: the sound of a round striking (the shooter's confirmation). */
const tick = (sr: number, r: Rng, s: number) => {
  const o = new Float32Array(len(sr, 0.03));
  mix(o, modes(sr, 0.03, [[3350 * s, 0.0028, 1], [5080 * s, 0.0022, 0.6], [2210 * s, 0.0035, 0.45]], r), 0, 0.55, sr);
  mix(o, burst(sr, r, 0.006, 0.0007, { hp: 2600 }), 0, 0.45, sr);
  return o;
};

/** Pitch sweep (exponential) with a rise-then-decay envelope: a ricochet whine. */
const whine = (sr: number, r: Rng, dur: number, f0: number, f1: number) => {
  const o = new Float32Array(len(sr, dur));
  const n = o.length;
  const step = Math.pow(f1 / f0, 1 / n);
  const vib = 7 + r() * 6;
  let ph = 0,
    f = f0;
  for (let i = 0; i < n; i++) {
    const u = i / n;
    ph += (TAU * f * (1 + 0.012 * Math.sin((TAU * vib * i) / sr))) / sr;
    o[i] = Math.sin(ph) * Math.min(1, u * 14) * Math.pow(1 - u, 1.6);
    f *= step;
  }
  return o;
};

const FX: Record<FxId, (sr: number, r: Rng, v: number) => Float32Array> = {
  hitBody: (sr, r, v) => {
    const s = [1, 1.05, 0.96][v % 3];
    const o = new Float32Array(len(sr, 0.13));
    mix(o, tick(sr, r, s), 0, 1, sr);
    mix(o, thump(sr, 0.09, 230 * s, 95, 0.017), 0.002, 0.62, sr); // flesh thud under the tick
    mix(o, burst(sr, r, 0.05, 0.007, { bp: 950 * s, q: 1.1, att: 0.0008 }), 0.001, 0.55, sr); // slap
    return softclip(o, 1.5);
  },
  hitHead: (sr, r, v) => {
    const s = v ? 1.04 : 1;
    const o = new Float32Array(len(sr, 0.42));
    // Helmet ping: inharmonic steel shell modes, ringing well past the tick.
    mix(o, modes(sr, 0.42, [[2960 * s, 0.055, 1], [4630 * s, 0.038, 0.7], [6870 * s, 0.024, 0.45], [8410 * s, 0.015, 0.3]], r), 0.0015, 0.38, sr);
    mix(o, tick(sr, r, 1.12 * s), 0, 1.1, sr);
    mix(o, burst(sr, r, 0.035, 0.006, { bp: 1800, q: 0.9 }), 0, 0.55, sr); // crunch
    mix(o, grit(sr, r, 0.07, 10, 0.012, 2600), 0.002, 0.35, sr);
    mix(o, thump(sr, 0.08, 260, 115, 0.015), 0.001, 0.45, sr);
    return softclip(o, 1.4);
  },
  kill: (sr, r) => {
    const o = new Float32Array(len(sr, 0.6));
    mix(o, thump(sr, 0.3, 135, 40, 0.065), 0, 1, sr); // weight of the body going down
    mix(o, burst(sr, r, 0.12, 0.028, { lp: 750, hp: 60 }), 0, 0.6, sr);
    mix(o, tick(sr, r, 0.9), 0, 0.9, sr);
    // Two muted, slightly detuned rings a fifth apart: unmistakable, not a jingle.
    mix(o, modes(sr, 0.45, [[1318, 0.085, 1], [1976, 0.06, 0.55], [2637, 0.04, 0.3]], r), 0.035, 0.2, sr);
    mix(o, modes(sr, 0.5, [[1760, 0.1, 1], [2640, 0.07, 0.45]], r), 0.105, 0.17, sr);
    return softclip(o, 1.3);
  },
  hurt: (sr, r, v) => {
    const n = [1, 0.92, 1.08][v % 3];
    const o = new Float32Array(len(sr, 0.32));
    // Round into your own body armour: chest punch, impact body, the slap and a short ear thump.
    mix(o, thump(sr, 0.24, 118 * n, 36, 0.048), 0, 1, sr);
    mix(o, burst(sr, r, 0.1, 0.014, { hp: 110, lp: 1150 * n, att: 0.0008 }), 0, 0.8, sr);
    mix(o, burst(sr, r, 0.03, 0.0045, { bp: 720 * n, q: 1.4 }), 0.0005, 0.6, sr);
    mix(o, burst(sr, r, 0.008, 0.0012, { hp: 1800, lp: 5000 }), 0, 0.3, sr);
    const ear = noise(len(sr, 0.3), r);
    glideLp(ear, 900, 120, sr);
    mix(o, env(ear, 0.01, 0.07, sr), 0.004, 1.4, sr);
    return softclip(o, 2);
  },
  flesh: (sr, r, v) => {
    const n = [1, 0.9, 1.1][v % 3];
    const o = new Float32Array(len(sr, 0.22));
    mix(o, burst(sr, r, 0.005, 0.0007, { hp: 1900 }), 0, 0.4, sr); // the round's snap
    mix(o, thump(sr, 0.1, 165 * n, 68, 0.02), 0, 0.75, sr);
    mix(o, burst(sr, r, 0.07, 0.013, { bp: 460 * n, q: 0.9, att: 0.001 }), 0, 0.9, sr); // wet thud
    const sq = noise(len(sr, 0.08), r);
    glideLp(sq, 2800 * n, 420, sr);
    mix(o, env(sq, 0.002, 0.018, sr), 0.004, 0.55, sr); // squelch
    return softclip(o, 1.6);
  },
  concrete: (sr, r, v) => {
    const o = new Float32Array(len(sr, 0.42));
    mix(o, burst(sr, r, 0.005, 0.0005, { hp: 3200 }), 0, 1, sr); // strike
    mix(o, burst(sr, r, 0.06, 0.008, { bp: 1300 + v * 220, q: 0.8 }), 0, 0.65, sr); // chip
    mix(o, thump(sr, 0.06, 190, 80, 0.012), 0, 0.4, sr);
    mix(o, grit(sr, r, 0.4, 22, 0.065, 2000 + v * 300), 0.004, 0.55, sr); // falling debris
    return softclip(o, 1.4);
  },
  metal: (sr, r) => {
    const f = 2100 + r() * 1600;
    const o = new Float32Array(len(sr, 0.5));
    mix(o, burst(sr, r, 0.005, 0.0005, { hp: 3500 }), 0, 0.9, sr);
    mix(o, modes(sr, 0.5, [[f, 0.045, 1], [f * 1.53, 0.032, 0.7], [f * 2.21, 0.02, 0.5], [f * 0.57, 0.07, 0.45], [f * 3.07, 0.012, 0.3]], r), 0, 0.5, sr);
    mix(o, burst(sr, r, 0.03, 0.005, { hp: 2800 }), 0.001, 0.35, sr);
    return softclip(o, 1.3);
  },
  ricochet: (sr, r, v) => {
    const o = new Float32Array(len(sr, 0.65));
    mix(o, burst(sr, r, 0.005, 0.0005, { hp: 3500 }), 0, 0.8, sr);
    mix(o, modes(sr, 0.2, [[2700, 0.03, 1], [4100, 0.02, 0.6]], r), 0, 0.3, sr);
    mix(o, whine(sr, r, 0.5, v ? 4300 : 3600, v ? 1500 : 1200), 0.012, 0.3, sr);
    return o;
  },
  polymer: (sr, r, v) => {
    const o = new Float32Array(len(sr, 0.16));
    mix(o, burst(sr, r, 0.005, 0.0006, { hp: 2400 }), 0, 0.45, sr);
    mix(o, thump(sr, 0.07, 330 + v * 40, 160, 0.015), 0, 0.75, sr); // hollow thock
    mix(o, burst(sr, r, 0.05, 0.011, { bp: 820, q: 1.6 }), 0, 0.6, sr);
    return softclip(o, 1.3);
  },
};

export const FX_IDS = Object.keys(FX) as FxId[];
export const renderFx = (id: FxId, sr: number, seed: number, v: number) => peakTo([FX[id](sr, rng(seed), v)], 0.85);
