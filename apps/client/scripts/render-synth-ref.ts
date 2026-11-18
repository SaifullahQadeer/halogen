/**
 * Renders the synthesized Vanta shot (and the synth reload foley) to WAV so
 * build-sounds.py can match recorded shots' loudness to the Vanta, whose
 * synthesized sound stays the reference.
 *
 *   npx tsx apps/client/scripts/render-synth-ref.ts <outDir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderShot } from "../src/audio/GunSynth";

const out = process.argv[2] ?? "assets-src/sounds/ref";
mkdirSync(out, { recursive: true });
const sr = 48000;

const wav = (chs: Float32Array[]) => {
  const n = chs[0].length,
    c = chs.length;
  const b = Buffer.alloc(44 + n * c * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * c * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(c, 22);
  b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * c * 2, 28);
  b.writeUInt16LE(c * 2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * c * 2, 40);
  for (let i = 0; i < n; i++) for (let k = 0; k < c; k++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, chs[k][i])) * 32767), 44 + (i * c + k) * 2);
  return b;
};

// Same seeds as the worker (vanta renders first: seeds 1..8).
let seed = 1;
for (let v = 0; v < 4; v++) {
  writeFileSync(join(out, `vanta-local-${v}.wav`), wav(renderShot("vanta", sr, seed++ * 7919, v, true)));
  seed++;
}
console.log(`wrote Vanta reference shots to ${out}`);
