/// <reference lib="webworker" />
import type { WeaponId } from "@halogen/shared";
import { FOLEY_IDS, FX_IDS, FX_TAKES, renderFoley, renderFx, renderShot, tailOf, tailSteps, type TailKind } from "./GunSynth";

/**
 * Renders the whole gun sound bank off the main thread (the heaviest sounds take
 * ~50 ms each to compute) and streams each finished sound back as transferable
 * channel arrays. Order: the common weapons first, so they are ready earliest.
 */
export type GunJob =
  | { kind: "shot"; weapon: WeaponId; local: boolean; v: number; chs: Float32Array[] }
  | { kind: "tail"; tail: TailKind; indoor: boolean; v: number; chs: Float32Array[] }
  | { kind: "foley"; id: string; chs: Float32Array[] }
  | { kind: "fx"; id: string; v: number; chs: Float32Array[] }
  | { kind: "done" };

const post = (msg: GunJob) => {
  const transfer = "chs" in msg ? msg.chs.map((c) => c.buffer as ArrayBuffer) : [];
  (self as unknown as Worker).postMessage(msg, transfer);
};

self.onmessage = (e: MessageEvent<{ sr: number }>) => {
  const sr = e.data.sr;
  // Damage feedback first: it is tiny and the first fight needs it. Its own seeds, so
  // the shot seeds below (and with them the Vanta's sound) never change.
  let fxSeed = 5003;
  for (const id of FX_IDS) for (let v = 0; v < FX_TAKES[id]; v++) post({ kind: "fx", id, v, chs: renderFx(id, sr, fxSeed++ * 6151, v) });
  let seed = 1;
  const tails = new Set<TailKind>();
  for (const w of ["vanta", "sting", "breaker", "ravager", "lance", "hornet", "mp40"] as WeaponId[]) {
    for (let v = 0; v < 4; v++) {
      post({ kind: "shot", weapon: w, local: true, v, chs: renderShot(w, sr, seed++ * 7919, v, true) });
      post({ kind: "shot", weapon: w, local: false, v, chs: renderShot(w, sr, seed++ * 7919, v, false) });
    }
    const k = tailOf(w);
    if (tails.has(k)) continue;
    tails.add(k);
    for (const indoor of [false, true])
      for (const v of [0, 1]) {
        const st = tailSteps(k, indoor, sr, seed++ * 104729, v);
        st.left();
        st.right();
        post({ kind: "tail", tail: k, indoor, v, chs: st.done() });
      }
  }
  for (const id of FOLEY_IDS) post({ kind: "foley", id, chs: renderFoley(id, sr, seed++ * 31337) });
  post({ kind: "done" });
};
