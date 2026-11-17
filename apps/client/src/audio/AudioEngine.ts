import type { WeaponId } from "@halogen/shared";

interface Vec {
  x: number;
  y: number;
  z: number;
}

interface ShotVoice {
  /** Muzzle crack: level and high-pass corner. */
  crack: number;
  crackHz: number;
  /** Bore "body" and lower "bark" resonances. */
  body: number;
  bodyHz: number;
  bodyDecay: number;
  bark: number;
  barkHz: number;
  barkDecay: number;
  /** Chest punch (sine sweep) and optional sub layer. */
  thump: number;
  thumpHz: number;
  thumpDecay: number;
  sub: number;
  /** Report tail (noise whose filter closes as it decays) and wall slap-backs. */
  tail: number;
  tailHz: number;
  tailDecay: number;
  echo: number;
  /** How hard the summed report is clipped. */
  drive: number;
  /** Mechanical action the shooter hears. */
  action: "carrier" | "heavy" | "slide" | "none";
  /** Rendered length in seconds. */
  len: number;
}

type ShotKind = "local" | "near" | "far";

/** Pooled output chain: gain → low-pass → (panner) → sfx bus, plus a reverb send. */
interface Voice {
  g: GainNode;
  f: BiquadFilterNode;
  p: PannerNode | null;
  s: GainNode;
  until: number;
}

/**
 * One recipe per weapon, tuned to its calibre and action:
 *  - Vanta: 5.56 carbine. Sharp crack, tight mid punch, short tail, bolt-carrier clatter.
 *  - Breaker: 12-gauge pump. Slow, deep boom with a sub layer and a long report.
 *  - Ravager: 12-gauge gas gun. Tighter boom, heavy action cycling.
 *  - Lance: .308 bolt gun. Loudest crack, heavy punch, long rolling echo.
 *  - Sting: 9 mm pistol. Short, bright pop and slide snap.
 */
const VOICES: Record<WeaponId, ShotVoice> = {
  vanta: { crack: 0.9, crackHz: 4200, body: 0.8, bodyHz: 1900, bodyDecay: 0.07, bark: 0.5, barkHz: 780, barkDecay: 0.09, thump: 0.75, thumpHz: 150, thumpDecay: 0.09, sub: 0, tail: 0.28, tailHz: 1400, tailDecay: 0.32, echo: 0.16, drive: 2.2, action: "carrier", len: 0.75 },
  breaker: { crack: 0.7, crackHz: 3000, body: 1.0, bodyHz: 950, bodyDecay: 0.16, bark: 0.85, barkHz: 420, barkDecay: 0.2, thump: 1.0, thumpHz: 78, thumpDecay: 0.22, sub: 0.7, tail: 0.55, tailHz: 900, tailDecay: 0.6, echo: 0.3, drive: 3.2, action: "none", len: 1.15 },
  ravager: { crack: 0.78, crackHz: 3300, body: 0.95, bodyHz: 1150, bodyDecay: 0.12, bark: 0.7, barkHz: 500, barkDecay: 0.15, thump: 0.95, thumpHz: 88, thumpDecay: 0.17, sub: 0.5, tail: 0.45, tailHz: 1000, tailDecay: 0.45, echo: 0.25, drive: 3.0, action: "heavy", len: 0.95 },
  lance: { crack: 1.0, crackHz: 5000, body: 0.9, bodyHz: 1500, bodyDecay: 0.1, bark: 0.7, barkHz: 600, barkDecay: 0.14, thump: 0.95, thumpHz: 95, thumpDecay: 0.16, sub: 0.45, tail: 0.7, tailHz: 1200, tailDecay: 0.9, echo: 0.42, drive: 2.8, action: "none", len: 1.5 },
  sting: { crack: 0.75, crackHz: 4800, body: 0.6, bodyHz: 2600, bodyDecay: 0.045, bark: 0.45, barkHz: 1100, barkDecay: 0.055, thump: 0.5, thumpHz: 190, thumpDecay: 0.06, sub: 0, tail: 0.16, tailHz: 1800, tailDecay: 0.2, echo: 0.1, drive: 1.8, action: "slide", len: 0.55 },
};

/** Soft-clip curve (tanh), cached per drive amount. */
const makeCurve = (drive: number) => {
  const c = new Float32Array(1025);
  const n = Math.tanh(drive);
  for (let i = 0; i < c.length; i++) c[i] = Math.tanh((i / 512 - 1) * drive) / n;
  return c;
};
const curves = new Map<number, ReturnType<typeof makeCurve>>();
const satCurve = (drive: number) => {
  let c = curves.get(drive);
  if (!c) curves.set(drive, (c = makeCurve(drive)));
  return c;
};

/**
 * Procedural WebAudio sound design — no binary assets. Spatial sounds use
 * equal-power panners relative to the listener; a soft compressor glues
 * the mix and protects against clipping in heavy fights.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private ambience!: GainNode;
  private noise!: AudioBuffer;
  private reverb!: ConvolverNode;
  private reverbSend!: GainNode;
  private listener = { x: 0, y: 0, z: 0 };
  private voices: number[] = [];
  /**
   * Context the synthesis helpers build nodes in: the live context, or an
   * OfflineAudioContext while pre-rendering the gunshot bank.
   */
  private synth: BaseAudioContext | null = null;
  /** Pre-rendered gunshot takes per weapon: one buffer source per shot instead of ~20 nodes. */
  private shotBank: Partial<Record<WeaponId, Record<ShotKind, AudioBuffer[]>>> = {};
  /** Reused output chains (creating nodes costs 40-100 µs each on the main thread). */
  private spatialVoices: Voice[] = [];
  private flatVoices: Voice[] = [];

  /** Procedural stereo impulse response: sparse early reflections + exponential tail. */
  private impulseResponse(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const n = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < n; i++) {
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3.2) * 0.35;
      }
      for (const [ms, g] of [[23, 0.6], [41, 0.45], [67, 0.38], [96, 0.3], [140, 0.22], [210, 0.16]]) {
        const i = Math.floor(((ms + ch * 7) / 1000) * ctx.sampleRate);
        if (i < n) d[i] += g * (Math.random() < 0.5 ? -1 : 1);
      }
    }
    return buf;
  }

  /** Cap simultaneous heavy voices (12 players on full-auto must not swamp the mixer). */
  private claimVoice(limit: number, length: number): boolean {
    const now = this.ctx!.currentTime;
    this.voices = this.voices.filter((v) => v > now);
    if (this.voices.length >= limit) return false;
    this.voices.push(now + length);
    return true;
  }

  private distanceTo(at: Vec) {
    return Math.hypot(at.x - this.listener.x, at.y - this.listener.y, at.z - this.listener.z);
  }
  /** 0 in the open … 1 under a roof: the listener's own shots ring more indoors. */
  private enclosure = 0;
  setEnclosure(cover: number) {
    this.enclosure += (Math.min(1, Math.max(0, cover)) - this.enclosure) * 0.1;
  }
  private ambienceStarted = false;
  private volumes = { master: 0.8, sfx: 0.9, ambience: 0.5 };

  /** Must be called from a user gesture. */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC({ latencyHint: "interactive" });
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 10;
      comp.ratio.value = 4;
      comp.attack.value = 0.003;
      comp.release.value = 0.15;
      comp.connect(this.ctx.destination);
      this.master = this.ctx.createGain();
      this.master.connect(comp);
      this.sfx = this.ctx.createGain();
      this.sfx.connect(this.master);
      this.ambience = this.ctx.createGain();
      this.ambience.connect(this.master);
      const len = this.ctx.sampleRate;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      // Shared space: an open industrial yard (early reflections off walls + long diffuse tail).
      this.reverb = this.ctx.createConvolver();
      this.reverb.buffer = this.impulseResponse(1.9);
      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.value = 0.9;
      this.reverbSend.connect(this.reverb);
      this.reverb.connect(this.master);
      this.applyVolumes();
      this.synth = this.ctx;
      this.buildVoices();
      void this.renderShotBank();
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  get ready() {
    return !!this.ctx && this.ctx.state === "running";
  }

  setVolumes(master: number, sfx: number, ambience: number) {
    this.volumes = { master, sfx, ambience };
    this.applyVolumes();
  }

  private applyVolumes() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.volumes.master, t, 0.02);
    this.sfx.gain.setTargetAtTime(this.volumes.sfx, t, 0.02);
    this.ambience.gain.setTargetAtTime(this.volumes.ambience * 0.5, t, 0.05);
  }

  setListener(pos: Vec, forward: Vec) {
    if (!this.ctx) return;
    const l = this.ctx.listener;
    const t = this.ctx.currentTime;
    this.listener.x = pos.x;
    this.listener.y = pos.y;
    this.listener.z = pos.z;
    if (l.positionX) {
      l.positionX.setValueAtTime(pos.x, t);
      l.positionY.setValueAtTime(pos.y, t);
      l.positionZ.setValueAtTime(pos.z, t);
      l.forwardX.setValueAtTime(forward.x, t);
      l.forwardY.setValueAtTime(forward.y, t);
      l.forwardZ.setValueAtTime(forward.z, t);
      l.upX.setValueAtTime(0, t);
      l.upY.setValueAtTime(1, t);
      l.upZ.setValueAtTime(0, t);
    } else {
      l.setPosition(pos.x, pos.y, pos.z);
      l.setOrientation(forward.x, forward.y, forward.z, 0, 1, 0);
    }
  }

  /**
   * Output node for a sound: spatialised if `at` is given, optionally sent to
   * the reverb and low-passed (air absorption for distant sources).
   */
  private out(at: Vec | null, gain: number, distanceScale = 1, reverb = 0, lowpass = 0, hold = 1.2): AudioNode {
    const ctx = this.ctx!;
    // Least-recently used chain; an overlapping tail simply follows the new settings.
    const list = at ? this.spatialVoices : this.flatVoices;
    let v = list[0];
    for (const c of list) if (c.until < v.until) v = c;
    v.until = ctx.currentTime + hold;
    v.g.gain.value = gain;
    v.f.frequency.value = lowpass > 0 ? lowpass : ctx.sampleRate / 2; // Nyquist = pass-through
    if (at && v.p) {
      v.p.refDistance = 3 * distanceScale;
      v.p.positionX.value = at.x;
      v.p.positionY.value = at.y;
      v.p.positionZ.value = at.z;
    }
    v.s.gain.value = reverb;
    return v.g;
  }

  /** Build the reusable output chains once (24 spatial, 12 head-locked). */
  private buildVoices() {
    const ctx = this.ctx!;
    const make = (spatial: boolean): Voice => {
      const g = ctx.createGain();
      const f = ctx.createBiquadFilter();
      f.type = "lowpass";
      f.Q.value = 0.5;
      f.frequency.value = ctx.sampleRate / 2;
      g.connect(f);
      let p: PannerNode | null = null;
      if (spatial) {
        p = ctx.createPanner();
        p.panningModel = "equalpower";
        p.distanceModel = "inverse";
        p.rolloffFactor = 1.1;
        p.maxDistance = 200;
        f.connect(p);
        p.connect(this.sfx);
      } else {
        f.connect(this.sfx);
      }
      const s = ctx.createGain();
      s.gain.value = 0;
      f.connect(s);
      s.connect(this.reverbSend);
      return { g, f, p, s, until: 0 };
    };
    for (let i = 0; i < 24; i++) this.spatialVoices.push(make(true));
    for (let i = 0; i < 12; i++) this.flatVoices.push(make(false));
  }

  private noiseBurst(
    dest: AudioNode,
    t: number,
    dur: number,
    type: BiquadFilterType,
    freq: number,
    q: number,
    gain: number,
    decay: number,
    attack = 0.002,
    freqEnd = 0,
  ) {
    const ctx = this.synth!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (freqEnd > 0) f.frequency.exponentialRampToValueAtTime(freqEnd, t + decay);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    src.connect(f).connect(g).connect(dest);
    src.start(t, Math.random() * 0.5);
    src.stop(t + Math.max(dur, attack + decay) + 0.02);
  }

  private tone(dest: AudioNode, t: number, type: OscillatorType, f0: number, f1: number, gain: number, dur: number) {
    const ctx = this.synth!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  shot(weapon: WeaponId, at: Vec | null) {
    if (!this.ready) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const d = at ? this.distanceTo(at) : 0;
    if (at && !this.claimVoice(14, 0.4)) return;
    // Air absorption + more room as the source gets further away; own shots ring under a roof.
    const lp = at ? Math.max(900, 16000 * Math.exp(-d / 40)) : 0;
    const room = at ? 0.18 + Math.min(0.5, d / 90) + this.enclosure * 0.12 : 0.14 + this.enclosure * 0.34;
    const dest = this.out(at, at ? 0.95 : 0.58, 4, room, lp, VOICES[weapon].len + 0.3);
    const kind: ShotKind = !at ? "local" : d > 25 ? "far" : "near";
    const takes = this.shotBank[weapon]?.[kind];
    if (takes) {
      // Never the same take twice in a row: automatic fire must not sound like a loop.
      let i = (Math.random() * takes.length) | 0;
      if (i === this.lastTake) i = (i + 1) % takes.length;
      this.lastTake = i;
      const src = ctx.createBufferSource();
      src.buffer = takes[i];
      src.playbackRate.value = 0.965 + Math.random() * 0.07;
      src.connect(dest);
      src.start(t);
      return;
    }
    this.synthShot(dest, t, weapon, kind, 0.95 + Math.random() * 0.1);
  }
  private lastTake = -1;

  /**
   * The gunshot recipe. Crack, body, bark, punch and tail are summed and then
   * soft-clipped together (a muzzle blast overloads the air and the ear, which
   * is what makes it read as loud); slap-backs and the action stay clean.
   */
  private synthShot(dest: AudioNode, t: number, weapon: WeaponId, kind: ShotKind, pitch: number) {
    const ctx = this.synth!;
    const v = VOICES[weapon];
    const far = kind === "far";
    const pre = ctx.createGain();
    pre.gain.value = 0.5;
    const shaper = ctx.createWaveShaper();
    shaper.curve = satCurve(v.drive);
    shaper.oversample = "2x";
    const post = ctx.createGain();
    post.gain.value = 0.9;
    pre.connect(shaper).connect(post).connect(dest);

    // Muzzle crack: a ~1 ms broadband click and a short bright snap (lost over distance).
    const crack = v.crack * (far ? 0.25 : 1);
    this.noiseBurst(pre, t, 0.03, "highpass", v.crackHz, 0.7, crack * 1.5, 0.012, 0.0006);
    this.noiseBurst(pre, t, 0.06, "bandpass", 2600 * pitch, 0.8, crack * 0.7, 0.04, 0.001);
    // Bore body and chamber bark.
    this.noiseBurst(pre, t, 0.3, "bandpass", v.bodyHz * pitch, 0.9, v.body * 1.6, v.bodyDecay, 0.001);
    this.noiseBurst(pre, t + 0.002, 0.3, "bandpass", v.barkHz * pitch, 1.1, v.bark * 1.8, v.barkDecay, 0.0015);
    // Low punch, plus a sub layer on the big bores.
    this.tone(pre, t, "sine", v.thumpHz * 2.6 * pitch, v.thumpHz * 0.55, v.thump * 1.3, v.thumpDecay);
    if (v.sub > 0) this.tone(pre, t + 0.004, "sine", 62 * pitch, 36, v.sub, v.thumpDecay * 1.9);
    // Report tail: the filter closes as the sound rolls away.
    this.noiseBurst(pre, t + 0.008, 1, "lowpass", v.tailHz * 2.2, 0.6, v.tail * (far ? 1.15 : 0.85), v.tailDecay * 2, 0.006, v.tailHz * 0.3);
    // Slap-back off the yard walls (three reflections, each duller and quieter).
    let echo = v.echo * (far ? 1.5 : 1);
    for (const ms of [72, 131, 214]) {
      this.noiseBurst(dest, t + (ms + Math.random() * 14) / 1000, 0.3, "lowpass", far ? 700 : 1500, 0.7, echo * 0.5, 0.11 + ms / 1400, 0.004, 320);
      echo *= 0.62;
    }
    if (kind === "local") {
      // Mechanical action only the shooter hears.
      if (v.action === "carrier") {
        this.noiseBurst(dest, t + 0.022, 0.03, "bandpass", 3100, 5, 0.22, 0.025);
        this.noiseBurst(dest, t + 0.058, 0.03, "bandpass", 2400, 6, 0.15, 0.02);
        this.tone(dest, t + 0.025, "triangle", 1850, 1700, 0.028, 0.07); // buffer spring
      } else if (v.action === "heavy") {
        this.noiseBurst(dest, t + 0.03, 0.04, "bandpass", 2100, 4, 0.26, 0.03);
        this.noiseBurst(dest, t + 0.085, 0.04, "bandpass", 1500, 5, 0.2, 0.03);
      } else if (v.action === "slide") {
        this.noiseBurst(dest, t + 0.016, 0.03, "bandpass", 4200, 5, 0.24, 0.02);
        this.noiseBurst(dest, t + 0.042, 0.03, "bandpass", 3000, 6, 0.18, 0.02);
      }
    } else if (far) {
      // Distant report: a late low roll from the far end of the arena.
      this.noiseBurst(dest, t + 0.16 + Math.random() * 0.05, 0.6, "lowpass", 600, 0.7, 0.22 + v.echo * 0.3, 0.4);
    }
  }

  /** Offline-render 4 takes of every weapon × distance class (async, a few ms each). */
  private async renderShotBank() {
    const sr = this.ctx!.sampleRate;
    for (const weapon of Object.keys(VOICES) as WeaponId[]) {
      const bank = { local: [], near: [], far: [] } as Record<ShotKind, AudioBuffer[]>;
      for (const kind of ["local", "near", "far"] as const) {
        const len = Math.ceil(sr * (VOICES[weapon].len + (kind === "far" ? 0.3 : 0)));
        for (let k = 0; k < 4; k++) {
          const off = new OfflineAudioContext(1, len, sr);
          // Build the graph synchronously in the offline context, then restore.
          this.synth = off;
          try {
            this.synthShot(off.destination, 0, weapon, kind, 0.95 + k * 0.035);
          } finally {
            this.synth = this.ctx;
          }
          bank[kind].push(await off.startRendering());
        }
      }
      this.shotBank[weapon] = bank;
    }
  }

  /** Supersonic crack + whine when a remote shot passes close to the listener. */
  flyby(origin: Vec, impacts: { point: Vec }[], listener: Vec) {
    if (!this.ready) return;
    for (const imp of impacts) {
      const dx = imp.point.x - origin.x,
        dy = imp.point.y - origin.y,
        dz = imp.point.z - origin.z;
      const len = Math.hypot(dx, dy, dz) || 1;
      const ux = dx / len,
        uy = dy / len,
        uz = dz / len;
      const t = (listener.x - origin.x) * ux + (listener.y - origin.y) * uy + (listener.z - origin.z) * uz;
      if (t < 2 || t > len - 0.5) continue;
      const cx = origin.x + ux * t,
        cy = origin.y + uy * t,
        cz = origin.z + uz * t;
      const miss = Math.hypot(listener.x - cx, listener.y - cy, listener.z - cz);
      if (miss > 2.6) continue;
      if (!this.claimVoice(18, 0.15)) return;
      const now = this.ctx!.currentTime;
      const g = 1 - miss / 2.6;
      const dest = this.out({ x: cx, y: cy, z: cz }, 0.7 * g, 1, 0.1);
      this.noiseBurst(dest, now, 0.04, "highpass", 4500, 0.8, 0.9, 0.03);
      this.tone(dest, now, "sawtooth", 2400, 900, 0.12 * g, 0.09);
      return; // one per shot
    }
  }

  /** Bullet impact by surface (only nearby impacts are audible). */
  impact(kind: "concrete" | "metal" | "polymer" | "flesh", at: Vec, listener: Vec) {
    if (!this.ready) return;
    const d = Math.hypot(at.x - listener.x, at.y - listener.y, at.z - listener.z);
    if (d > 35 || !this.claimVoice(22, 0.2)) return;
    const t = this.ctx!.currentTime;
    const dest = this.out(at, 0.55, 1.4, 0.12);
    if (kind === "metal") {
      const f = 2600 + Math.random() * 1800;
      this.tone(dest, t, "triangle", f, f * 0.96, 0.22, 0.16);
      this.noiseBurst(dest, t, 0.05, "highpass", 3000, 0.7, 0.4, 0.04);
      if (Math.random() < 0.3) this.tone(dest, t + 0.01, "sawtooth", 3200, 1400, 0.06, 0.18); // ricochet
    } else if (kind === "polymer") {
      this.noiseBurst(dest, t, 0.06, "bandpass", 700, 1.5, 0.5, 0.05);
      this.tone(dest, t, "sine", 260, 160, 0.25, 0.06);
    } else {
      this.noiseBurst(dest, t, 0.08, "lowpass", 1800, 0.7, 0.55, 0.06);
      this.noiseBurst(dest, t + 0.005, 0.15, "bandpass", 3600, 1.5, 0.18, 0.12); // grit
      this.tone(dest, t, "sine", 140, 60, 0.3, 0.07);
    }
  }

  /** Spent brass bouncing on the floor (shotgun hulls thud instead). */
  shellDrop(delay: number, weapon: WeaponId) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime + delay;
    const dest = this.out(null, 0.12, 1, 0.05);
    if (weapon === "breaker" || weapon === "ravager") {
      this.tone(dest, t, "sine", 320, 220, 0.5, 0.05);
      this.tone(dest, t + 0.14, "sine", 300, 210, 0.25, 0.04);
      return;
    }
    const base = weapon === "lance" ? 3300 : 4200;
    for (const [dt, g] of [[0, 0.5], [0.11, 0.3], [0.19, 0.15]]) {
      const f = base * (0.95 + Math.random() * 0.1);
      this.tone(dest, t + dt, "triangle", f, f * 1.02, g, 0.07);
    }
  }

  /** Fire-selector detent: two short metallic clicks. */
  selector() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const dest = this.out(null, 0.4);
    this.noiseBurst(dest, t, 0.02, "bandpass", 5200, 6, 0.4, 0.015);
    this.noiseBurst(dest, t + 0.045, 0.02, "bandpass", 3600, 6, 0.3, 0.015);
  }

  dryFire() {
    if (!this.ready) return;
    this.noiseBurst(this.out(null, 0.5), this.ctx!.currentTime, 0.03, "bandpass", 4200, 4, 0.5, 0.025);
  }

  /**
   * Reload foley per weapon, timed to the viewmodel (mag out ~0.12–0.42, seated
   * at 0.8, charged at 0.93 of the reload).
   */
  reload(weapon: WeaponId, duration: number) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const dest = this.out(null, 0.5, 1, 0.05, 0, duration + 0.4);
    const at = (f: number) => t + duration * f;
    const click = (time: number, hz: number, g = 0.6, q = 6) => this.noiseBurst(dest, time, 0.04, "bandpass", hz, q, g, 0.035);
    const thunk = (time: number, hz: number, g = 0.5) => {
      this.tone(dest, time, "sine", hz, hz * 0.55, g, 0.07);
      this.noiseBurst(dest, time, 0.05, "bandpass", hz * 8, 2.5, g * 0.7, 0.04);
    };
    // Magazine sliding in the well: a short rising scrape.
    const scrape = (time: number, g = 0.16) => this.noiseBurst(dest, time, 0.16, "bandpass", 1500, 2.2, g, 0.12, 0.03, 3400);
    const shells = (n: number, hz: number) => {
      for (let i = 0; i < n; i++) {
        const f = 0.12 + (i * 0.62) / n;
        thunk(at(f), hz, 0.34);
        click(at(f) + 0.035, 1900, 0.42);
      }
    };
    switch (weapon) {
      case "breaker":
        shells(4, 240);
        click(at(0.88), 1600, 0.7, 4); // pump back
        thunk(at(0.88), 170, 0.3);
        click(at(0.88) + 0.14, 2100, 0.75, 4); // pump forward
        break;
      case "ravager":
        shells(4, 260);
        click(at(0.92), 1800, 0.8, 4); // bolt release
        thunk(at(0.92), 190, 0.3);
        break;
      case "lance":
        click(at(0.12), 2600, 0.5);
        scrape(at(0.16));
        scrape(at(0.64), 0.2);
        thunk(at(0.79), 170, 0.55);
        click(at(0.86), 2700, 0.6, 5); // bolt up and back
        click(at(0.86) + 0.07, 1700, 0.7, 4);
        click(at(0.93) + 0.06, 2000, 0.75, 4); // forward and locked
        click(at(0.93) + 0.12, 3000, 0.55, 5);
        break;
      case "sting":
        click(at(0.1), 3600, 0.5);
        scrape(at(0.13), 0.12);
        scrape(at(0.66), 0.14);
        thunk(at(0.79), 260, 0.45);
        click(at(0.92), 3300, 0.7, 4); // slide released
        click(at(0.92) + 0.05, 4100, 0.6, 5);
        break;
      default:
        click(at(0.12), 3000, 0.5); // mag release
        scrape(at(0.15));
        scrape(at(0.66), 0.2);
        thunk(at(0.79), 190, 0.55); // mag seated
        click(at(0.8), 2600, 0.45);
        click(at(0.925), 2100, 0.8, 4); // bolt release
        this.tone(dest, at(0.925), "triangle", 1600, 1500, 0.04, 0.09);
    }
  }

  /** Manual action after a shot: the Breaker's pump stroke or the Lance's bolt cycle. */
  pump(weapon: WeaponId) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const dest = this.out(null, 0.42, 1, 0.04, 0, 1.4);
    const click = (dt: number, hz: number, g: number, q = 5) => this.noiseBurst(dest, t + dt, 0.05, "bandpass", hz, q, g, 0.045);
    if (weapon === "breaker") {
      click(0.3, 1500, 0.65, 4); // fore-end back
      this.tone(dest, t + 0.3, "sine", 180, 110, 0.3, 0.07);
      this.noiseBurst(dest, t + 0.31, 0.12, "bandpass", 1300, 1.8, 0.14, 0.1, 0.02, 2600); // hull sliding out
      click(0.46, 2200, 0.7, 4); // forward, locked
      this.tone(dest, t + 0.46, "sine", 210, 130, 0.25, 0.06);
    } else {
      click(0.25, 2900, 0.5, 6); // bolt handle up
      click(0.4, 1700, 0.65, 4); // back
      this.noiseBurst(dest, t + 0.41, 0.12, "bandpass", 1500, 2, 0.12, 0.1, 0.02, 3000);
      click(0.62, 2000, 0.7, 4); // forward
      click(0.75, 3100, 0.5, 6); // handle down
    }
  }

  footstep(at: Vec | null, sprint: boolean, surface: "concrete" | "metal" | "polymer" = "concrete") {
    if (!this.ready) return;
    if (at && (this.distanceTo(at) > 32 || !this.claimVoice(24, 0.1))) return;
    const t = this.ctx!.currentTime;
    const dest = this.out(at, at ? 0.6 : 0.18, 1.5, 0.04);
    const k = sprint ? 1 : 0.7;
    if (surface === "metal") {
      // Steel grating / tread plate: ringing clank.
      this.tone(dest, t, "triangle", 420 + Math.random() * 80, 300, 0.35 * k, 0.12);
      this.noiseBurst(dest, t, 0.06, "bandpass", 1300, 2.5, 0.6 * k, 0.05);
    } else {
      // Boot on gritty concrete: heel thud + sole scuff.
      this.tone(dest, t, "sine", 95, 50, 0.28 * k, 0.05);
      this.noiseBurst(dest, t, 0.06, "bandpass", 500 + Math.random() * 300, 1.2, 0.85 * k, 0.05);
      this.noiseBurst(dest, t + 0.03, 0.08, "highpass", 2800, 0.7, 0.18 * k, 0.07);
    }
    if (sprint && Math.random() < 0.5) this.noiseBurst(dest, t + 0.02, 0.05, "bandpass", 5200, 3, 0.08, 0.04); // gear rattle
  }

  jump() {
    if (!this.ready) return;
    this.noiseBurst(this.out(null, 0.2), this.ctx!.currentTime, 0.08, "bandpass", 900, 1, 0.5, 0.07);
  }

  land(speed: number, at: Vec | null) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const g = Math.min(1, speed / 12);
    const dest = this.out(at, at ? 0.7 : 0.35);
    this.tone(dest, t, "sine", 120, 45, 0.6 * g + 0.2, 0.12);
    this.noiseBurst(dest, t, 0.1, "lowpass", 600, 0.7, 0.7 * g + 0.2, 0.09);
  }

  slide() {
    if (!this.ready) return;
    this.noiseBurst(this.out(null, 0.3), this.ctx!.currentTime, 0.6, "bandpass", 1100, 0.8, 0.5, 0.55);
  }

  hitMarker(headshot: boolean) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const dest = this.out(null, 0.32);
    if (headshot) {
      this.tone(dest, t, "triangle", 2600, 2500, 0.6, 0.12);
      this.tone(dest, t + 0.01, "sine", 3900, 3800, 0.3, 0.1);
    } else {
      this.tone(dest, t, "square", 1700, 1600, 0.18, 0.04);
    }
  }

  kill() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const dest = this.out(null, 0.4);
    this.tone(dest, t, "sine", 180, 60, 0.7, 0.18);
    this.tone(dest, t + 0.03, "triangle", 1320, 1310, 0.25, 0.22);
    this.tone(dest, t + 0.1, "triangle", 1760, 1750, 0.22, 0.28);
  }

  hurt() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const dest = this.out(null, 0.45);
    this.tone(dest, t, "sine", 160, 55, 0.8, 0.16);
    this.noiseBurst(dest, t, 0.12, "lowpass", 900, 0.8, 0.5, 0.1);
  }

  death() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const dest = this.out(null, 0.5);
    this.tone(dest, t, "sawtooth", 220, 40, 0.3, 0.7);
    this.noiseBurst(dest, t, 0.6, "lowpass", 500, 0.7, 0.6, 0.5);
  }

  spawn() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const dest = this.out(null, 0.25);
    this.tone(dest, t, "sine", 220, 880, 0.4, 0.35);
    this.noiseBurst(dest, t, 0.4, "highpass", 3000, 0.5, 0.25, 0.35);
  }

  ui(kind: "hover" | "click" | "back") {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const dest = this.out(null, kind === "hover" ? 0.08 : 0.2);
    if (kind === "hover") this.tone(dest, t, "sine", 2400, 2300, 0.5, 0.03);
    else if (kind === "click") this.tone(dest, t, "triangle", 900, 1400, 0.6, 0.08);
    else this.tone(dest, t, "triangle", 1100, 700, 0.6, 0.08);
  }

  /** Low industrial room tone + wind, looping. */
  startAmbience() {
    if (!this.ctx || this.ambienceStarted) return;
    this.ambienceStarted = true;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 380;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 160;
    lfo.connect(lfoGain).connect(lp.frequency);
    const g = ctx.createGain();
    g.gain.value = 0.35;
    src.connect(lp).connect(g).connect(this.ambience);
    const hum = ctx.createOscillator();
    hum.frequency.value = 55;
    const hg = ctx.createGain();
    hg.gain.value = 0.05;
    hum.connect(hg).connect(this.ambience);
    src.start();
    lfo.start();
    hum.start();
  }
}
