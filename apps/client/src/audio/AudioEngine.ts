import { WEAPONS, type WeaponId } from "@halogen/shared";

interface Vec {
  x: number;
  y: number;
  z: number;
}

/** Pooled output chain: gain → low-pass → (panner) → sfx bus. */
interface Voice {
  g: GainNode;
  f: BiquadFilterNode;
  p: PannerNode | null;
  until: number;
}

/**
 * The sound pack (public/sounds/pack/pack.json): every sound the game plays comes from it
 * (DEADSHOT.io sounds, used with the author's permission). Each entry lists its takes and a gain.
 */
interface PackEntry {
  files: string[];
  gain?: number;
}
interface SoundPack {
  /** Gun reports, one entry per weapon (own and other players' shots). */
  shots?: Partial<Record<WeaponId, PackEntry>>;
  /** Own Vanta shot while aiming down sights. */
  aimedShot?: PackEntry;
  sounds?: Partial<Record<SoundId, PackEntry>>;
}
type SoundId =
  | "magOut"
  | "magIn"
  | "magHeavy"
  | "boltPull"
  | "boltRelease"
  | "handling"
  | "reloadRemote"
  | "hitBody"
  | "hitHead"
  | "kill"
  | "killMulti"
  | "killHead"
  | "hurt"
  | "death"
  | "dryFire"
  | "slide"
  | "scope"
  | "step"
  | "impactConcrete"
  | "impactFlesh"
  | "uiHover"
  | "uiClick"
  | "uiBack"
  | "spawn";
interface Sound {
  bufs: AudioBuffer[];
  gain: number;
  last: number;
}

/** One reload beat: part, fraction of the reload time, extra seconds, gain. */
type Step = readonly [SoundId, number, number, number];

/**
 * Reload beats per weapon, timed to the viewmodel (mag out ~0.13, seated at 0.8, charged at ~0.93).
 * The double-barrel: barrels open, one shell per barrel, barrels shut.
 */
const RELOAD: Record<WeaponId, Step[]> = {
  vanta: [["handling", 0.08, 0, 0.8], ["magOut", 0.13, 0, 1], ["magIn", 0.8, 0, 1], ["boltRelease", 0.93, 0, 1]],
  lance: [["handling", 0.08, 0, 0.8], ["magOut", 0.13, 0, 1], ["magHeavy", 0.8, 0, 1], ["boltPull", 0.86, 0.05, 1], ["boltRelease", 0.93, 0.05, 1]],
  hornet: [["handling", 0.08, 0, 0.8], ["magOut", 0.13, 0, 1], ["magIn", 0.78, 0, 1], ["boltPull", 0.87, 0, 0.9], ["boltRelease", 0.92, 0, 1]],
  mp40: [["handling", 0.08, 0, 0.8], ["magOut", 0.13, 0, 1], ["magIn", 0.78, 0, 1], ["boltPull", 0.87, 0, 0.9], ["boltRelease", 0.92, 0, 1]],
  breaker: [["boltPull", 0.1, 0, 1], ["handling", 0.27, 0, 0.6], ["magHeavy", 0.42, 0, 0.95], ["magHeavy", 0.56, 0, 0.9], ["boltRelease", 0.8, 0, 1]],
};

/**
 * WebAudio playback of the sound pack. Spatial sounds use equal-power panners relative to the
 * listener with air absorption over distance; a compressor and soft-clip limiter protect the mix
 * in heavy fights. Nothing is synthesized: a sound missing from the pack is simply silent.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private listener = { x: 0, y: 0, z: 0 };
  private voices: number[] = [];
  /** Reused output chains (creating nodes costs 40-100 µs each on the main thread). */
  private spatialVoices: Voice[] = [];
  private flatVoices: Voice[] = [];
  private volumes = { master: 0.8, sfx: 0.9 };

  private shots: Partial<Record<WeaponId, Sound>> = {};
  private aimed: Sound | null = null;
  private sounds: Partial<Record<SoundId, Sound>> = {};
  /** Started at construction (during the loading screen); decoded once the context exists. */
  private fetched: Promise<{ pack: SoundPack; bytes: Map<string, ArrayBuffer> } | null> | null = null;

  constructor() {
    if (typeof fetch === "function" && typeof window !== "undefined") this.fetched = this.fetchPack();
  }

  private async fetchPack() {
    try {
      const base = `${import.meta.env.BASE_URL}sounds/pack/`;
      const res = await fetch(`${base}pack.json`);
      if (!res.ok) return null;
      const pack = (await res.json()) as SoundPack;
      const files = new Set<string>();
      const entries = [...Object.values(pack.shots ?? {}), pack.aimedShot, ...Object.values(pack.sounds ?? {})];
      for (const e of entries) for (const f of e?.files ?? []) files.add(f);
      const bytes = new Map<string, ArrayBuffer>();
      await Promise.all(
        [...files].map(async (f) => {
          const r = await fetch(base + encodeURIComponent(f));
          if (r.ok) bytes.set(f, await r.arrayBuffer());
        }),
      );
      return { pack, bytes };
    } catch {
      return null;
    }
  }

  /** Decode the pack right after unlock (in the menu, long before a fight). */
  private async decodePack() {
    const got = await this.fetched;
    const ctx = this.ctx;
    if (!got || !ctx) return;
    const cache = new Map<string, AudioBuffer | null>();
    const decode = async (e: PackEntry | undefined): Promise<Sound | null> => {
      const bufs: AudioBuffer[] = [];
      for (const f of e?.files ?? []) {
        let b = cache.get(f);
        if (b === undefined) {
          const ab = got.bytes.get(f);
          b = null;
          if (ab) {
            try {
              // decodeAudioData detaches its input: hand it a copy (a file can serve several sounds).
              b = this.trimLead(await ctx.decodeAudioData(ab.slice(0)));
            } catch {
              /* undecodable: that sound stays silent */
            }
          }
          cache.set(f, b);
        }
        if (b) bufs.push(b);
      }
      return bufs.length ? { bufs, gain: e?.gain ?? 1, last: -1 } : null;
    };
    for (const [w, e] of Object.entries(got.pack.shots ?? {}) as [WeaponId, PackEntry][]) {
      const s = await decode(e);
      if (s) this.shots[w] = s;
    }
    this.aimed = await decode(got.pack.aimedShot);
    for (const [k, e] of Object.entries(got.pack.sounds ?? {}) as [SoundId, PackEntry][]) {
      const s = await decode(e);
      if (s) this.sounds[k] = s;
    }
    got.bytes.clear();
  }

  /**
   * MP3 decoders prepend encoder delay (~25 ms of silence) that would make a shot lag the
   * trigger: drop leading near-silence.
   */
  private trimLead(b: AudioBuffer): AudioBuffer {
    const n = b.length;
    let first = n;
    for (let c = 0; c < b.numberOfChannels; c++) {
      const d = b.getChannelData(c);
      const lim = Math.min(first, n);
      for (let i = 0; i < lim; i++)
        if (Math.abs(d[i]) > 0.003) {
          first = i;
          break;
        }
    }
    const start = Math.max(0, first - 16);
    if (first >= n - 16 || start < 16) return b;
    const out = this.ctx!.createBuffer(b.numberOfChannels, n - start, b.sampleRate);
    for (let c = 0; c < b.numberOfChannels; c++) out.getChannelData(c).set(b.getChannelData(c).subarray(start));
    return out;
  }

  /** Must be called from a user gesture. */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC({ latencyHint: "interactive" });
      // Master: compressor glues heavy fights, then a soft-clip limiter (linear to 0.6,
      // tanh above) so peaks round off instead of crackling.
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 6;
      comp.ratio.value = 6;
      comp.attack.value = 0.002;
      comp.release.value = 0.14;
      const limiter = this.ctx.createWaveShaper();
      const curve = new Float32Array(2049);
      for (let i = 0; i < curve.length; i++) {
        const x = (i / 2048) * 2 - 1;
        const a = Math.abs(x);
        curve[i] = Math.sign(x) * (a <= 0.6 ? a : 0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4));
      }
      limiter.curve = curve;
      limiter.oversample = "2x";
      comp.connect(limiter).connect(this.ctx.destination);
      this.master = this.ctx.createGain();
      this.master.connect(comp);
      this.sfx = this.ctx.createGain();
      this.sfx.connect(this.master);
      this.applyVolumes();
      this.buildVoices();
      void this.decodePack();
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  get ready() {
    return !!this.ctx && this.ctx.state === "running";
  }

  /** `ambience` is kept for the settings signature; the pack has no ambience. */
  setVolumes(master: number, sfx: number, _ambience: number) {
    this.volumes = { master, sfx };
    this.applyVolumes();
  }

  private applyVolumes() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.volumes.master, t, 0.02);
    this.sfx.gain.setTargetAtTime(this.volumes.sfx, t, 0.02);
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

  /** Kept for callers; the pack's sounds carry their own room, so indoor/outdoor changes nothing. */
  setEnclosure(_cover: number) {}

  /** Build the reusable output chains once (24 spatial, 16 head-locked). */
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
      } else f.connect(this.sfx);
      return { g, f, p, until: 0 };
    };
    for (let i = 0; i < 24; i++) this.spatialVoices.push(make(true));
    for (let i = 0; i < 16; i++) this.flatVoices.push(make(false));
  }

  /** Output node for a sound: spatialised if `at` is given, optionally low-passed (air absorption). */
  private out(at: Vec | null, gain: number, distanceScale: number, lowpass: number, hold: number): AudioNode {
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
    return v.g;
  }

  /**
   * Play one take of a sound (never the same take twice in a row) at context time `t`.
   * Returns the source, or null when the pack has no such sound.
   */
  private play(s: Sound | null | undefined, at: Vec | null, gain: number, opts: { t?: number; distanceScale?: number; lowpass?: number; pitch?: number; rate?: number } = {}) {
    if (!s || !this.ctx) return null;
    let i = (Math.random() * s.bufs.length) | 0;
    if (s.bufs.length > 1 && i === s.last) i = (i + 1) % s.bufs.length;
    s.last = i;
    const buf = s.bufs[i];
    const pitch = opts.pitch ?? 0.04;
    const rate = (opts.rate ?? 1) * (1 - pitch / 2 + Math.random() * pitch);
    const t = Math.max(this.ctx.currentTime, opts.t ?? 0);
    const dest = this.out(at, gain * s.gain, opts.distanceScale ?? 1, opts.lowpass ?? 0, t - this.ctx.currentTime + buf.duration / rate + 0.1);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    src.connect(dest);
    src.start(t);
    return src;
  }
  private sound(id: SoundId, at: Vec | null, gain: number, opts?: Parameters<AudioEngine["play"]>[3]) {
    return this.play(this.sounds[id], at, gain, opts);
  }

  /** Cap simultaneous spatial voices (12 players on full-auto must not swamp the mixer). */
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

  // ── Guns ────────────────────────────────────────────────────────────

  /** A gunshot: own (`at` null) or another player's. Own Vanta shots while aiming use the scoped take. */
  shot(weapon: WeaponId, at: Vec | null, aimed = false) {
    if (!this.ready) return;
    const d = at ? this.distanceTo(at) : 0;
    // Nearby fire gets more room, so a 900 rpm SMG is never thinned out while it is close.
    if (at && !this.claimVoice(d < 22 ? 24 : 14, 0.4)) return;
    const s = !at && aimed && weapon === "vanta" && this.aimed ? this.aimed : this.shots[weapon];
    // Far away the crack is absorbed long before the rumble.
    const far = at ? Math.min(1, Math.max(0, (d - 12) / 45)) : 0;
    const lowpass = at ? Math.max(900, 16000 * Math.exp(-d / 40)) : 0;
    this.play(s, at, (at ? 0.95 : 0.58) * (1 - far * 0.5), { distanceScale: 4, lowpass, pitch: 0.05 });
  }

  /** Reload beats per weapon (shell-fed guns follow the sim's shell count). */
  reload(weapon: WeaponId, duration: number, count?: number) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    this.cancelReload();
    const sr = WEAPONS[weapon].shellReload;
    let steps: (readonly [SoundId, number, number])[];
    if (sr) {
      const shells = count ?? WEAPONS[weapon].magSize;
      steps = [["handling", 0.04, 0.6]];
      for (let k = 1; k <= shells; k++) steps.push(["magHeavy", sr.start + k * sr.perShell - 0.035, k % 2 ? 0.95 : 0.88]);
      if (shells >= WEAPONS[weapon].magSize) {
        const last = sr.start + shells * sr.perShell;
        steps.push(["boltPull", last + sr.end * 0.35, 1], ["boltRelease", last + sr.end * 0.35 + 0.17, 1]);
      }
    } else steps = RELOAD[weapon].map(([p, f, dt, g]) => [p, duration * f + dt, g] as const);
    for (const [id, dt, g] of steps) {
      const src = this.sound(id, null, 0.62 * g, { t: t + dt, pitch: 0.04 });
      if (src) this.reloadSrcs.push({ src, at: t + dt });
    }
  }

  /** Parts of the reload in progress and when each starts (the ones still to come are cancelled when it is cut short). */
  private reloadSrcs: { src: AudioBufferSourceNode; at: number }[] = [];

  /** The reload stopped early (weapon switch, death): silence the parts that have not played yet. */
  cancelReload() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const { src, at } of this.reloadSrcs) {
      if (at <= now - 0.025) continue;
      try {
        src.stop(now);
      } catch {
        /* already stopped */
      }
    }
    this.reloadSrcs.length = 0;
  }

  /** Shell-by-shell reload finished (`reloadend`); `interrupted` cuts the remaining inserts. */
  reloadEnd(interrupted: boolean) {
    if (interrupted) this.cancelReload();
    else if (this.ctx) {
      const now = this.ctx.currentTime;
      let n = 0;
      for (const r of this.reloadSrcs) if (r.at > now) this.reloadSrcs[n++] = r;
      this.reloadSrcs.length = n;
    }
  }

  /** The Lance's bolt cycle after a shot, timed to the viewmodel's cycle animation. */
  pump(weapon: WeaponId) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const cyc = WEAPONS[weapon].fireInterval;
    this.sound("boltPull", null, 0.55, { t: t + cyc * 0.42 });
    this.sound("boltRelease", null, 0.55, { t: t + cyc * 0.62 });
  }

  /** Another player reloading nearby. */
  remoteReload(at: Vec) {
    if (!this.ready || this.distanceTo(at) > 25 || !this.claimVoice(24, 0.3)) return;
    this.sound("reloadRemote", at, 0.8, { distanceScale: 1.2, pitch: 0.06 });
  }

  /** Fire-selector switch. */
  selector() {
    if (this.ready) this.sound("uiClick", null, 0.5, { pitch: 0 });
  }

  dryFire() {
    if (this.ready) this.sound("dryFire", null, 1);
  }

  /** Scope-in click when a scoped gun starts aiming. */
  scope() {
    if (this.ready) this.sound("scope", null, 1, { pitch: 0.03 });
  }

  /** The pack has no supersonic crack: passing rounds are silent. */
  flyby(_origin: Vec, _impacts: { point: Vec }[], _listener: Vec) {}

  /** The pack has no brass sounds: spent casings land silently. */
  shellDrop(_delay: number, _weapon: WeaponId) {}

  /** Bullet impact by surface (only nearby impacts are audible); hard surfaces share the concrete takes. */
  impact(kind: "concrete" | "metal" | "polymer" | "flesh", at: Vec, listener: Vec) {
    if (!this.ready) return;
    const d = Math.hypot(at.x - listener.x, at.y - listener.y, at.z - listener.z);
    if (d > 35 || !this.claimVoice(22, 0.2)) return;
    const lowpass = Math.max(2500, 16000 * Math.exp(-d / 30));
    if (kind === "flesh") this.sound("impactFlesh", at, 0.7, { distanceScale: 1.4, lowpass, pitch: 0.08 });
    else this.sound("impactConcrete", at, 0.62, { distanceScale: 1.4, lowpass, pitch: 0.1 });
  }

  // ── Movement ────────────────────────────────────────────────────────

  footstep(at: Vec | null, sprint: boolean, _surface: "concrete" | "metal" | "polymer" = "concrete") {
    if (!this.ready) return;
    if (at && (this.distanceTo(at) > 32 || !this.claimVoice(24, 0.1))) return;
    const k = sprint ? 1 : 0.7;
    this.sound("step", at, (at ? 0.9 : 0.45) * k, { distanceScale: 1.5, pitch: 0.12 });
  }

  /** The pack has no jump sound. */
  jump() {}

  /** Landing: a heavier, lower footstep. */
  land(speed: number, at: Vec | null) {
    if (!this.ready) return;
    const g = Math.min(1, 0.4 + speed / 12);
    this.sound("step", at, (at ? 0.9 : 0.6) * g, { rate: 0.85, pitch: 0.06 });
  }

  slide() {
    if (this.ready) this.sound("slide", null, 1, { pitch: 0.06 });
  }

  // ── Feedback ────────────────────────────────────────────────────────

  /** Shotgun pellets land in the same tick: one confirmation per volley, upgraded if any was a headshot. */
  private lastHit = { t: -1, head: false };
  private lastHurt = -1;

  hitMarker(headshot: boolean) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    if (t - this.lastHit.t < 0.05 && (this.lastHit.head || !headshot)) return;
    this.lastHit.t = t;
    this.lastHit.head = headshot;
    this.sound(headshot ? "hitHead" : "hitBody", null, 1, { pitch: 0.02 });
  }

  /** `streak` = the killer's streak including this kill; a headshot kill adds the accent. */
  kill(streak = 1, headshot = false) {
    if (!this.ready) return;
    // Lands just after the final hit marker, so the two read as one beat.
    const t = this.ctx!.currentTime + 0.03;
    if (headshot) this.sound("killHead", null, 1, { t, pitch: 0 });
    if (streak >= 2 && this.sounds.killMulti) this.sound("killMulti", null, 1, { t, pitch: 0 });
    else this.sound("kill", null, 1, { t, pitch: 0 });
  }

  /** Taking a hit. `amount` scales it: chip damage taps, a big hit thumps. */
  hurt(amount = 25) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    if (t - this.lastHurt < 0.07) return; // a shotgun volley is one hit, not nine
    this.lastHurt = t;
    this.sound("hurt", null, Math.min(1, Math.max(0.55, 0.45 + amount / 60)), { pitch: 0.08 });
  }

  death() {
    if (this.ready) this.sound("death", null, 1, { pitch: 0 });
  }

  spawn() {
    if (this.ready) this.sound("spawn", null, 1, { pitch: 0 });
  }

  ui(kind: "hover" | "click" | "back") {
    if (this.ready) this.sound(kind === "hover" ? "uiHover" : kind === "click" ? "uiClick" : "uiBack", null, 1, { pitch: 0 });
  }

  /** The pack has no ambience loop. */
  startAmbience() {}
}
