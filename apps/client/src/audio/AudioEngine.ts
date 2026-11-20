import { WEAPONS, type WeaponId } from "@halogen/shared";
import { FOLEY_HIT, FOLEY_IDS, FX_IDS, FX_TAKES, renderFoley, renderFx, renderShot, tailOf, tailSteps, type FoleyId, type FxId, type TailKind } from "./GunSynth";
import type { GunJob } from "./gunWorker";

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
 *  - Vanta: 5.56 assault rifle. Sharp crack, tight mid punch, short tail, bolt-carrier clatter.
 *  - Breaker: 12-gauge double-barrel. Deep boom with a sub layer and a long report.
 *  - Ravager: 12-gauge semi-auto. Tighter boom, heavy action cycling.
 *  - Lance: .308 scoped bolt gun. Loudest crack, heavy punch, long rolling echo.
 *  - Sting: 9 mm pistol. Short, bright pop and slide snap.
 *  - Hornet, MP40: 9 mm SMGs. Fast, bright crack between the pistol and the rifle.
 * These are the synthesized fallback: every gun has recordings (public/sounds) that replace them once decoded.
 */
const VOICES: Record<WeaponId, ShotVoice> = {
  vanta: { crack: 0.9, crackHz: 4200, body: 0.8, bodyHz: 1900, bodyDecay: 0.07, bark: 0.5, barkHz: 780, barkDecay: 0.09, thump: 0.75, thumpHz: 150, thumpDecay: 0.09, sub: 0, tail: 0.28, tailHz: 1400, tailDecay: 0.32, echo: 0.16, drive: 2.2, action: "carrier", len: 0.75 },
  breaker: { crack: 0.7, crackHz: 3000, body: 1.0, bodyHz: 950, bodyDecay: 0.16, bark: 0.85, barkHz: 420, barkDecay: 0.2, thump: 1.0, thumpHz: 78, thumpDecay: 0.22, sub: 0.7, tail: 0.55, tailHz: 900, tailDecay: 0.6, echo: 0.3, drive: 3.2, action: "none", len: 1.15 },
  ravager: { crack: 0.78, crackHz: 3300, body: 0.95, bodyHz: 1150, bodyDecay: 0.12, bark: 0.7, barkHz: 500, barkDecay: 0.15, thump: 0.95, thumpHz: 88, thumpDecay: 0.17, sub: 0.5, tail: 0.45, tailHz: 1000, tailDecay: 0.45, echo: 0.25, drive: 3.0, action: "heavy", len: 0.95 },
  lance: { crack: 1.0, crackHz: 5000, body: 0.9, bodyHz: 1500, bodyDecay: 0.1, bark: 0.7, barkHz: 600, barkDecay: 0.14, thump: 0.95, thumpHz: 95, thumpDecay: 0.16, sub: 0.45, tail: 0.7, tailHz: 1200, tailDecay: 0.9, echo: 0.42, drive: 2.8, action: "none", len: 1.5 },
  sting: { crack: 0.75, crackHz: 4800, body: 0.6, bodyHz: 2600, bodyDecay: 0.045, bark: 0.45, barkHz: 1100, barkDecay: 0.055, thump: 0.5, thumpHz: 190, thumpDecay: 0.06, sub: 0, tail: 0.16, tailHz: 1800, tailDecay: 0.2, echo: 0.1, drive: 1.8, action: "slide", len: 0.55 },
  mp40: { crack: 0.78, crackHz: 4100, body: 0.7, bodyHz: 2000, bodyDecay: 0.06, bark: 0.5, barkHz: 880, barkDecay: 0.075, thump: 0.62, thumpHz: 160, thumpDecay: 0.075, sub: 0, tail: 0.22, tailHz: 1500, tailDecay: 0.26, echo: 0.13, drive: 2.0, action: "carrier", len: 0.65 },
  hornet: { crack: 0.82, crackHz: 4600, body: 0.68, bodyHz: 2300, bodyDecay: 0.055, bark: 0.48, barkHz: 950, barkDecay: 0.07, thump: 0.6, thumpHz: 170, thumpDecay: 0.07, sub: 0, tail: 0.2, tailHz: 1600, tailDecay: 0.24, echo: 0.12, drive: 2.0, action: "carrier", len: 0.6 },
};

/** A reload beat: part, fraction of the reload, extra seconds, gain. */
type FoleyStep = [FoleyId, number, number, number];

/**
 * Reload choreography per weapon. Seated at 0.8 and charged at 0.93 match the
 * viewmodel's spring jolts; the pouch grab sits where the hand leaves the gun.
 */
const RELOAD: Record<WeaponId, FoleyStep[]> = {
  vanta: [["magRelease", 0.1, 0, 0.9], ["magOut", 0.13, 0, 1], ["handle", 0.3, 0, 0.7], ["magIn", 0.8, 0, 1], ["boltRelease", 0.93, 0, 1]],
  ravager: [["magRelease", 0.09, 0, 0.9], ["magOut", 0.12, 0, 1], ["handle", 0.3, 0, 0.7], ["magIn", 0.8, 0, 1.05], ["chargeBack", 0.89, 0, 0.95], ["chargeFwd", 0.93, 0.02, 1.05]],
  lance: [["magRelease", 0.1, 0, 0.9], ["magOut", 0.13, 0, 1], ["handle", 0.3, 0, 0.6], ["magIn", 0.8, 0, 1], ["boltUp", 0.86, 0, 0.8], ["boltBack", 0.86, 0.07, 1], ["boltFwd", 0.93, 0, 1], ["boltDown", 0.93, 0.11, 0.8]],
  sting: [["magRelease", 0.08, 0, 0.85], ["magOut", 0.11, 0, 0.8], ["handle", 0.32, 0, 0.5], ["magIn", 0.8, 0, 0.9], ["slideRelease", 0.93, 0, 1]],
  hornet: [["magRelease", 0.1, 0, 0.9], ["magOut", 0.13, 0, 1], ["handle", 0.3, 0, 0.6], ["magIn", 0.78, 0, 1], ["boltRelease", 0.92, 0, 1]],
  mp40: [["magRelease", 0.1, 0, 0.9], ["magOut", 0.13, 0, 1], ["handle", 0.3, 0, 0.6], ["magIn", 0.78, 0, 1], ["boltRelease", 0.92, 0, 1]],
  // Double-barrel, 2.6 s: the lever and barrels drop as the gun rolls down (viewmodel dip starts at 0.04 and is
  // deepest at 0.48), the hand goes to the pouch, one shell per barrel (each insert's transient lands on its
  // beat), and the barrels snap shut on the viewmodel's seat jolt at 0.8. No pump stroke: nothing slides.
  breaker: [["breakOpen", 0.1, 0, 1], ["handle", 0.27, 0, 0.6], ["shellIn", 0.42, 0, 0.95], ["shellIn", 0.56, 0, 0.9], ["breakShut", 0.8, 0, 1]],
};

/**
 * Level trim per recorded weapon, [own shot, other players]. build-sounds.py levels each file to a
 * target (PLAY) through a limiter that stops at +17 dB of drive; close, dry recordings carry less energy
 * than the synthesized Vanta, so the rest comes from here (the master compressor and soft clipper catch
 * the peaks). Values are the "REC_GAIN =" line the script prints. Order as played, own shot (dB re the
 * synthesized Vanta): Lance +2, Breaker +2, Ravager +1.5, Vanta -1, Hornet -2, MP40 -3.2, Sting -4.8.
 */
const REC_GAIN: Record<WeaponId, [number, number]> = { vanta: [1.4, 1.22], breaker: [1.74, 1.33], ravager: [1.63, 1.27], lance: [2.15, 1.23], sting: [1.13, 1], hornet: [1.26, 1.34], mp40: [1.15, 1.21] };

/**
 * Weapons that keep their synthesized report even though the manifest has recordings for them
 * (the Vanta's synthesized sound was the original; put "vanta" here to go back to it).
 */
const SYNTH_SHOTS: readonly WeaponId[] = [];

/**
 * Shotguns get a deep synthesized boom (the sub + chest-punch layers of their synth recipe, pitched down)
 * under the real recording, and a fuller tail: the heavy low-end thump with a big room that arcade shooters
 * give their shotguns. Gain is relative to the recording; the layer is skipped until the synth bank exists.
 */
const BOOM: Partial<Record<WeaponId, { gain: number; rate: number; tail: number }>> = {
  breaker: { gain: 0.7, rate: 0.82, tail: 1.5 },
  ravager: { gain: 0.55, rate: 0.88, tail: 1.3 },
};

/** Recorded sounds listed by public/sounds/manifest.json (written by scripts/build-sounds.py). */
interface SoundEntry {
  /** Path under public/sounds without extension (each file ships as .ogg and .mp3). */
  f: string;
  /** Seconds from the sound's onset (first sample above -50 dBFS) to its main transient. */
  hit: number;
}
interface SoundManifest {
  /** Own shots from the near recordings, other players' from the mid-distance ones. */
  shots: Partial<Record<WeaponId, { local: SoundEntry[]; remote: SoundEntry[] }>>;
  foley: Record<string, SoundEntry[]>;
}
interface RecTake {
  buf: AudioBuffer;
  hit: number;
}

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
 * WebAudio sound design. Every gun's report and the reload/action foley are real
 * recordings (public/sounds, CC0), fetched during the loading screen and decoded
 * at unlock; the tails, damage feedback and impacts are synthesized (GunSynth,
 * rendered off-thread), as is a synthesized copy of every report and part that
 * plays until the recordings are decoded (or if a file is missing). Spatial sounds use
 * equal-power panners relative to the listener; a soft compressor glues the mix
 * and protects against clipping in heavy fights.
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
  /** Reused output chains (creating nodes costs 40-100 µs each on the main thread). */
  private spatialVoices: Voice[] = [];
  private flatVoices: Voice[] = [];

  /** Procedural stereo impulse response: sparse early reflections + exponential tail. */
  private impulseResponse(seconds: number, shed = false): AudioBuffer {
    const ctx = this.ctx!;
    const n = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < n; i++) {
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, shed ? 2.2 : 3.2) * (shed ? 0.42 : 0.35);
      }
      const taps = shed ? [[7, 0.7], [13, 0.6], [19, 0.55], [27, 0.45], [36, 0.4], [48, 0.32], [61, 0.26], [77, 0.2]] : [[23, 0.6], [41, 0.45], [67, 0.38], [96, 0.3], [140, 0.22], [210, 0.16]];
      for (const [ms, g] of taps) {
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
    if (this.ctx && this.roomOut) {
      const t = this.ctx.currentTime;
      this.roomOut.gain.setTargetAtTime(0.85 * (1 - this.enclosure * 0.8), t, 0.12);
      this.roomIn.gain.setTargetAtTime(1.0 * this.enclosure, t, 0.12);
    }
  }
  private roomOut!: GainNode;
  private roomIn!: GainNode;
  /** Sample-synthesised gun sounds (GunSynth), filled in the background after unlock. */
  private gun = {
    local: {} as Partial<Record<WeaponId, AudioBuffer[]>>,
    near: {} as Partial<Record<WeaponId, AudioBuffer[]>>,
    tailOut: {} as Partial<Record<TailKind, AudioBuffer[]>>,
    tailIn: {} as Partial<Record<TailKind, AudioBuffer[]>>,
    foley: {} as Partial<Record<FoleyId, AudioBuffer>>,
    fx: {} as Partial<Record<FxId, AudioBuffer[]>>,
  };
  private toBuffer(chs: Float32Array[]) {
    const ctx = this.ctx!;
    const b = ctx.createBuffer(chs.length, chs[0].length, ctx.sampleRate);
    chs.forEach((c, i) => b.getChannelData(i).set(c));
    return b;
  }
  /**
   * Render the gun bank on a worker thread (no main-thread hitch); each sound becomes
   * available as soon as it is done. Without workers, fall back to chunked rendering.
   */
  private renderGunBank() {
    const sr = this.ctx!.sampleRate;
    try {
      const worker = new Worker(new URL("./gunWorker.ts", import.meta.url), { type: "module" });
      const pending = { local: {} as Record<string, AudioBuffer[]>, near: {} as Record<string, AudioBuffer[]>, out: {} as Record<string, AudioBuffer[]>, in: {} as Record<string, AudioBuffer[]>, fx: {} as Record<string, AudioBuffer[]> };
      worker.onmessage = (e: MessageEvent<GunJob>) => {
        const m = e.data;
        if (m.kind === "done") {
          worker.terminate();
          return;
        }
        const buf = this.toBuffer(m.chs);
        if (m.kind === "shot") {
          const bucket = m.local ? pending.local : pending.near;
          (bucket[m.weapon] ??= [])[m.v] = buf;
          if (bucket[m.weapon].filter(Boolean).length === 4) (m.local ? this.gun.local : this.gun.near)[m.weapon] = bucket[m.weapon];
        } else if (m.kind === "tail") {
          const bucket = m.indoor ? pending.in : pending.out;
          (bucket[m.tail] ??= [])[m.v] = buf;
          if (bucket[m.tail].filter(Boolean).length === 2) (m.indoor ? this.gun.tailIn : this.gun.tailOut)[m.tail] = bucket[m.tail];
        } else if (m.kind === "fx") {
          const id = m.id as FxId;
          (pending.fx[id] ??= [])[m.v] = buf;
          if (pending.fx[id].filter(Boolean).length === FX_TAKES[id]) this.gun.fx[id] = pending.fx[id];
        } else this.gun.foley[m.id as FoleyId] = buf;
      };
      worker.onerror = () => {
        worker.terminate();
        void this.renderGunBankChunked();
      };
      worker.postMessage({ sr });
    } catch {
      void this.renderGunBankChunked();
    }
  }

  /** Fallback: the same bank on the main thread, a piece at a time. */
  private async renderGunBankChunked() {
    const sr = this.ctx!.sampleRate;
    const pause = () => new Promise((r) => setTimeout(r, 0));
    const weapons: WeaponId[] = ["vanta", "sting", "breaker", "ravager", "lance", "hornet", "mp40"];
    let fxSeed = 5003;
    for (const id of FX_IDS) {
      const takes: AudioBuffer[] = [];
      for (let v = 0; v < FX_TAKES[id]; v++) takes.push(this.toBuffer(renderFx(id, sr, fxSeed++ * 6151, v)));
      this.gun.fx[id] = takes;
      await pause();
    }
    let seed = 1;
    for (const w of weapons) {
      const local: AudioBuffer[] = [],
        near: AudioBuffer[] = [];
      for (let v = 0; v < 4; v++) {
        local.push(this.toBuffer(renderShot(w, sr, seed++ * 7919, v, true)));
        await pause();
        near.push(this.toBuffer(renderShot(w, sr, seed++ * 7919, v, false)));
        await pause();
      }
      this.gun.local[w] = local;
      this.gun.near[w] = near;
      const k = tailOf(w);
      if (!this.gun.tailOut[k]) {
        for (const indoor of [false, true]) {
          const bufs: AudioBuffer[] = [];
          for (const v of [0, 1]) {
            const st = tailSteps(k, indoor, sr, seed++ * 104729, v);
            st.left();
            await pause();
            st.right();
            await pause();
            bufs.push(this.toBuffer(st.done()));
          }
          (indoor ? this.gun.tailIn : this.gun.tailOut)[k] = bufs;
        }
      }
    }
    for (const id of FOLEY_IDS) {
      this.gun.foley[id] = this.toBuffer(renderFoley(id, sr, seed++ * 31337));
      await pause();
    }
  }
  /** Play a rendered buffer into an output chain at time `t`. */
  private play(buf: AudioBuffer, dest: AudioNode, t: number, gain = 1, rate = 1) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    if (gain !== 1) {
      const g = ctx.createGain();
      g.gain.value = gain;
      src.connect(g).connect(dest);
    } else src.connect(dest);
    src.start(t);
    return src;
  }
  /** One reload/action part: a recorded take (weapon-specific, then generic) or the synth version. */
  private part(weapon: WeaponId, id: FoleyId, dest: AudioNode, time: number, gain: number): AudioBufferSourceNode | null {
    const takes = this.rec.foley[`${weapon}.${id}`] ?? this.rec.foley[id];
    if (takes) {
      let i = (Math.random() * takes.length) | 0;
      if (takes.length > 1 && i === this.lastPart.get(takes)) i = (i + 1) % takes.length;
      this.lastPart.set(takes, i);
      const k = takes[i];
      const rate = 0.98 + Math.random() * 0.04;
      this.partAt = Math.max(this.ctx!.currentTime, time - k.hit / rate);
      return this.play(k.buf, dest, this.partAt, gain, rate);
    }
    const b = this.gun.foley[id];
    if (!b) return null;
    this.partAt = Math.max(this.ctx!.currentTime, time - FOLEY_HIT[id]);
    return this.play(b, dest, this.partAt, gain, 0.97 + Math.random() * 0.06);
  }
  private lastPart = new Map<RecTake[], number>();
  /** Context time at which the last part() call starts playing. */
  private partAt = 0;

  // ── Recorded sounds ────────────────────────────────────────────────
  /** Decoded recordings: shots per weapon and reload parts. */
  private rec = { local: {} as Partial<Record<WeaponId, RecTake[]>>, remote: {} as Partial<Record<WeaponId, RecTake[]>>, foley: {} as Record<string, RecTake[]> };
  /** Started at construction (during the loading screen); decoded once the context exists. */
  private fetched: Promise<{ m: SoundManifest; bytes: Map<string, ArrayBuffer> } | null> | null = null;

  constructor() {
    if (typeof fetch === "function" && typeof window !== "undefined") this.fetched = this.fetchSamples();
  }

  private async fetchSamples() {
    try {
      const base = `${import.meta.env.BASE_URL}sounds/`;
      const res = await fetch(`${base}manifest.json`);
      if (!res.ok) return null;
      const m = (await res.json()) as SoundManifest;
      // Vorbis decodes sample-exact; MP3 (Safari before Ogg support) carries encoder delay, trimmed after decode.
      const ext = typeof Audio === "function" && new Audio().canPlayType('audio/ogg; codecs="vorbis"') ? ".ogg" : ".mp3";
      const files = new Set<string>();
      for (const s of Object.values(m.shots)) for (const e of [...(s?.local ?? []), ...(s?.remote ?? [])]) files.add(e.f);
      for (const list of Object.values(m.foley)) for (const e of list) files.add(e.f);
      const bytes = new Map<string, ArrayBuffer>();
      await Promise.all(
        [...files].map(async (f) => {
          const r = await fetch(base + f + ext);
          if (r.ok) bytes.set(f, await r.arrayBuffer());
        }),
      );
      return { m, bytes };
    } catch {
      return null;
    }
  }

  /**
   * Decode every recording right after unlock (in the menu, long before a fight).
   * decodeAudioData runs off the main thread; one file at a time keeps the
   * per-callback work tiny. A weapon switches to its recordings only once all of
   * its takes are ready, so no shot ever waits on a decode.
   */
  private async decodeSamples() {
    const got = await this.fetched;
    const ctx = this.ctx;
    if (!got || !ctx) return;
    const decode = async (list: SoundEntry[] | undefined) => {
      const out: RecTake[] = [];
      for (const e of list ?? []) {
        const ab = got.bytes.get(e.f);
        if (!ab) continue;
        try {
          const { b, onset } = this.trimLead(await ctx.decodeAudioData(ab));
          out.push({ buf: b, hit: onset + e.hit });
        } catch {
          /* undecodable here: the synth version stays */
        }
      }
      return out.length ? out : null;
    };
    for (const [w, s] of Object.entries(got.m.shots) as [WeaponId, { local: SoundEntry[]; remote: SoundEntry[] }][]) {
      if (SYNTH_SHOTS.includes(w)) continue;
      const local = await decode(s.local),
        remote = await decode(s.remote);
      // Switch a weapon over only with both sets ready, so own and remote shots always match.
      if (local && remote) {
        this.rec.local[w] = local;
        this.rec.remote[w] = remote;
      }
    }
    for (const [k, list] of Object.entries(got.m.foley)) {
      const takes = await decode(list);
      if (takes) this.rec.foley[k] = takes;
    }
    got.bytes.clear();
  }

  /**
   * MP3 decoders prepend encoder delay (~25 ms of silence) that would make a
   * recorded shot lag the trigger: drop leading near-silence. Returns the
   * buffer and where the sound's onset now sits in it (seconds).
   */
  private trimLead(b: AudioBuffer): { b: AudioBuffer; onset: number } {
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
    if (first >= n - 16) return { b, onset: 0 };
    const start = Math.max(0, first - 16);
    if (start < 16) return { b, onset: first / b.sampleRate };
    const out = this.ctx!.createBuffer(b.numberOfChannels, n - start, b.sampleRate);
    for (let c = 0; c < b.numberOfChannels; c++) out.getChannelData(c).set(b.getChannelData(c).subarray(start));
    return { b: out, onset: (first - start) / b.sampleRate };
  }

  private ambienceStarted = false;
  private volumes = { master: 0.8, sfx: 0.9, ambience: 0.5 };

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
      // Two spaces, crossfaded by the listener's enclosure: the open yard and a tight shed.
      this.roomOut = this.ctx.createGain();
      this.roomOut.gain.value = 0.85;
      this.roomIn = this.ctx.createGain();
      this.roomIn.gain.value = 0;
      const shed = this.ctx.createConvolver();
      shed.buffer = this.impulseResponse(0.75, true);
      this.reverbSend.connect(this.roomOut).connect(this.reverb);
      this.reverbSend.connect(this.roomIn).connect(shed);
      this.reverb.connect(this.master);
      shed.connect(this.master);
      this.applyVolumes();
      this.synth = this.ctx;
      this.buildVoices();
      // Chrome builds each oscillator type's band-limited wavetable on first use
      // (~5–10 ms on the main thread): do it now, in the menu, not on the first
      // shell drop or impact of a fight.
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      mute.connect(this.ctx.destination);
      for (const type of ["sine", "triangle", "sawtooth", "square"] as OscillatorType[]) {
        const o = this.ctx.createOscillator();
        o.type = type;
        o.connect(mute);
        o.start();
        o.stop(this.ctx.currentTime + 0.01);
      }
      this.renderGunBank();
      void this.decodeSamples();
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

  /** Build the reusable output chains once (24 spatial, 16 head-locked: a 900 rpm gun's tails ring ~1 s). */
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
    for (let i = 0; i < 16; i++) this.flatVoices.push(make(false));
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
    // Remote shots share a voice budget (each is a spatial chain + two sources). Nearby fire gets more room, so a
    // 900 rpm SMG (15 shots/s, ~6 live voices) is never thinned out while it is close.
    if (at && !this.claimVoice(d < 22 ? 24 : 14, 0.4)) return;
    // Air absorption + more room as the source gets further away; own shots ring under a roof.
    const lp = at ? Math.max(900, 16000 * Math.exp(-d / 40)) : 0;
    const room = at ? 0.18 + Math.min(0.5, d / 90) + this.enclosure * 0.12 : 0.14 + this.enclosure * 0.34;
    const dest = this.out(at, at ? 0.95 : 0.58, 4, room, lp, 2.8); // held for the whole tail
    const kind: ShotKind = !at ? "local" : d > 25 ? "far" : "near";
    // Recorded report, or the synthesized one until the recordings are decoded. Both go through the
    // same distance model and tails.
    const recorded = (at ? this.rec.remote : this.rec.local)[weapon];
    const bank = recorded ?? (at ? this.gun.near : this.gun.local)[weapon];
    const tk = tailOf(weapon);
    const outs = this.gun.tailOut[tk],
      ins = this.gun.tailIn[tk];
    if (bank && outs && ins) {
      let i = (Math.random() * bank.length) | 0;
      if (i === this.lastTake) i = (i + 1) % bank.length;
      this.lastTake = i;
      const rate = 0.975 + Math.random() * 0.05;
      // Far away, the report is mostly tail: the crack is absorbed long before the rumble.
      const far = at ? Math.min(1, Math.max(0, (d - 12) / 45)) : 0;
      const take = bank[i];
      if (take instanceof AudioBuffer) this.play(take, dest, t, 1 - far * 0.65, rate);
      else this.play(take.buf, dest, t, (1 - far * 0.65) * REC_GAIN[weapon][at ? 1 : 0], rate);
      // Shotguns: the synthesized low boom under the recording (pitched down, a little random per shot).
      const boom = BOOM[weapon];
      if (boom && recorded) {
        const layer = (at ? this.gun.near : this.gun.local)[weapon];
        if (layer && layer.length) this.play(layer[(Math.random() * layer.length) | 0], dest, t, boom.gain * (1 - far * 0.5), boom.rate * (0.99 + Math.random() * 0.02));
      }
      // The recorded Ravager is a pump gun: give the shooter's copy its gas-operated bolt cycling.
      if (recorded && !at && weapon === "ravager") this.part(weapon, "chargeFwd", dest, t + 0.05, 0.32);
      const enc = this.enclosure;
      const j = (Math.random() * 2) | 0;
      // A recording already carries some of its own range echo: the synthetic tail sits lower under it.
      // Fast guns lay their tails over each other: scale the tail down below a 100 ms shot interval.
      const rapid = Math.min(1, WEAPONS[weapon].fireInterval / 0.1);
      const tailGain = (at ? 0.9 + far * 0.6 : 0.75) * (recorded ? 0.68 : 0.9) * rapid * (BOOM[weapon]?.tail ?? 1);
      if (enc < 0.95) this.play(outs[j], dest, t + 0.004, tailGain * (1 - enc), rate);
      if (enc > 0.05) this.play(ins[j], dest, t + 0.002, tailGain * enc, rate);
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
    // Rendered takes (GunSynth FX): strike, chips and falling debris; metal rings and sometimes whines off.
    const id: FxId = kind === "metal" && Math.random() < 0.28 ? "ricochet" : kind;
    if (this.fx(id, at, kind === "flesh" ? 0.7 : 0.62, t, 1.4, 0.12, Math.max(2500, 16000 * Math.exp(-d / 30)), 0.06)) return;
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
   * at 0.8, charged at 0.93 of the reload). Each part is a recorded take when
   * the library has one, else the modal synthesis; recorded parts are placed so
   * their main transient (manifest `hit`) lands on the beat. Shell-fed guns
   * follow the sim's `shellReload` steps instead: `count` is the event's
   * `shells` (rounds this reload will load); call reloadEnd/cancelReload when it
   * is cut short so the remaining inserts are silenced.
   */
  reload(weapon: WeaponId, duration: number, count?: number) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    this.cancelReload();
    if (this.gun.foley.magIn && this.gun.foley.boltRelease && this.gun.foley.shellIn && this.gun.foley.breakShut) {
      const sr = WEAPONS[weapon].shellReload;
      const steps = sr ? this.shellSteps(weapon, count ?? WEAPONS[weapon].magSize) : RELOAD[weapon].map(([p, f, dt, g]) => [p, duration * f + dt, g] as const);
      const end = steps.reduce((m, s) => Math.max(m, s[1]), 0);
      const dest = this.out(null, 0.62, 1, 0.06, 0, end + 0.6);
      for (const [part, dt, g] of steps) {
        const src = this.part(weapon, part, dest, t + dt, g);
        if (src && this.partAt > t + 0.005) this.reloadSrcs.push({ src, at: this.partAt });
      }
      return;
    }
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
        click(at(0.1), 1700, 0.7, 4); // lever and barrels dropping
        thunk(at(0.12), 170, 0.3);
        thunk(at(0.42), 240, 0.34); // one shell per barrel
        thunk(at(0.56), 240, 0.34);
        click(at(0.8), 2100, 0.75, 4); // barrels snapping shut
        thunk(at(0.8), 190, 0.3);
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

  /** Parts of the reload in progress and when each starts (the ones still to come are cancelled when it is cut short). */
  private reloadSrcs: { src: AudioBufferSourceNode; at: number }[] = [];

  /**
   * Shell-by-shell reload (the sim's `shellReload` timing): the gun comes up and the
   * hand goes to the shell carrier during `start`, then each shell is thumbed home
   * as it counts (end of each `perShell` step). From empty, the last shell is
   * followed by a pump stroke to chamber a round, in the `end` phase.
   */
  private shellSteps(weapon: WeaponId, shells: number): (readonly [FoleyId, number, number])[] {
    const sr = WEAPONS[weapon].shellReload!;
    const out: (readonly [FoleyId, number, number])[] = [["handle", 0.04, 0.6]];
    for (let k = 1; k <= shells; k++) out.push(["shellIn", sr.start + k * sr.perShell - 0.035, k % 2 ? 0.95 : 0.88]);
    if (shells >= WEAPONS[weapon].magSize) {
      const last = sr.start + shells * sr.perShell;
      out.push(["pumpBack", last + sr.end * 0.35, 1], ["pumpFwd", last + sr.end * 0.35 + 0.17, 1]);
    }
    return out;
  }

  /**
   * The reload stopped early (a shell-fed reload cut by the trigger, a weapon switch,
   * death): silence the parts that have not played yet.
   */
  cancelReload() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    // Parts still to come, plus one that has only just begun (a shell insert's quiet scuff
    // leads its beat: that shell will not count now). Cutting a part mid-ring would click.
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

  /**
   * Shell-by-shell reload finished (`reloadend`); `interrupted` cuts the remaining inserts.
   * A completed one keeps its closing pump stroke (still cancellable by a switch or death).
   */
  reloadEnd(interrupted: boolean) {
    if (interrupted) this.cancelReload();
    else if (this.ctx) {
      const now = this.ctx.currentTime;
      let n = 0;
      for (const r of this.reloadSrcs) if (r.at > now) this.reloadSrcs[n++] = r;
      this.reloadSrcs.length = n;
    }
  }

  /** Manual action after a shot: the Lance's bolt cycle (the only manually cycled gun; the Breaker is a double-barrel). */
  pump(weapon: WeaponId) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const F = this.gun.foley;
    if (F.boltBack && F.boltFwd) {
      // Beats follow the viewmodel's cycle animation, which spans the fire interval:
      // bolt lifted, back, home, down.
      const cyc = WEAPONS[weapon].fireInterval;
      const dest = this.out(null, 0.55, 1, 0.05, 0, cyc + 0.4);
      const seq: FoleyStep[] = [["boltUp", 0.24, 0, 0.8], ["boltBack", 0.42, 0, 1], ["boltFwd", 0.62, 0, 1], ["boltDown", 0.74, 0, 0.8]];
      for (const [part, f, dt, g] of seq) this.part(weapon, part, dest, t + cyc * f + dt, g);
      return;
    }
    const dest = this.out(null, 0.42, 1, 0.04, 0, 1.4);
    const click = (dt: number, hz: number, g: number, q = 5) => this.noiseBurst(dest, t + dt, 0.05, "bandpass", hz, q, g, 0.045);
    click(0.25, 2900, 0.5, 6); // bolt handle up
    click(0.4, 1700, 0.65, 4); // back
    this.noiseBurst(dest, t + 0.41, 0.12, "bandpass", 1500, 2, 0.12, 0.1, 0.02, 3000);
    click(0.62, 2000, 0.7, 4); // forward
    click(0.75, 3100, 0.5, 6); // handle down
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

  /**
   * Play one take of a rendered FX sound (never the same take twice in a row).
   * Returns false while the bank is still rendering, so callers can fall back.
   */
  private fx(id: FxId, at: Vec | null, gain: number, t: number, distanceScale = 1, reverb = 0.03, lowpass = 0, pitch = 0.04): boolean {
    const takes = this.gun.fx[id];
    if (!takes) return false;
    let i = (Math.random() * takes.length) | 0;
    if (takes.length > 1 && i === this.lastFx[id]) i = (i + 1) % takes.length;
    this.lastFx[id] = i;
    const dest = this.out(at, gain, distanceScale, reverb, lowpass, takes[i].duration + 0.1);
    this.play(takes[i], dest, t, 1, 1 - pitch / 2 + Math.random() * pitch);
    return true;
  }
  private lastFx: Partial<Record<FxId, number>> = {};
  /** Shotgun pellets land in the same tick: one confirmation per volley, upgraded if any was a headshot. */
  private lastHit = { t: -1, head: false };
  private lastHurt = -1;

  hitMarker(headshot: boolean) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    if (t - this.lastHit.t < 0.05 && (this.lastHit.head || !headshot)) return;
    this.lastHit.t = t;
    this.lastHit.head = headshot;
    if (this.fx(headshot ? "hitHead" : "hitBody", null, headshot ? 0.5 : 0.42, t)) return;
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
    // Lands just after the final hit marker, so the two read as one beat.
    if (this.fx("kill", null, 0.5, t + 0.03, 1, 0.06, 0, 0.02)) return;
    const dest = this.out(null, 0.4);
    this.tone(dest, t, "sine", 180, 60, 0.7, 0.18);
    this.tone(dest, t + 0.03, "triangle", 1320, 1310, 0.25, 0.22);
    this.tone(dest, t + 0.1, "triangle", 1760, 1750, 0.22, 0.28);
  }

  /** Taking a hit. `amount` (optional) scales it: chip damage taps, a big hit thumps. */
  hurt(amount = 25) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    if (t - this.lastHurt < 0.07) return; // a shotgun volley is one hit, not nine
    this.lastHurt = t;
    const k = Math.min(1, Math.max(0.55, 0.45 + amount / 60));
    if (this.fx("hurt", null, 0.5 * k, t, 1, 0.04, 0, 0.08)) return;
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
