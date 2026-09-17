/**
 * Render the arena's sound cues to WAV (P63 · TASK-063).
 *
 * `apps/web/src/lib/game/sound.ts` synthesises each cue at play time with the
 * Web Audio API: a few triangle-wave steps, each a (frequency, seconds) pair,
 * gain 0.08 decaying exponentially to silence over the step. A phone has no
 * oscillator to hand — `expo-audio` plays a source — so the **same table** is
 * rendered here, once, into `assets/sounds/<cue>.wav`, which the app bundles.
 *
 * Deterministic on purpose: no randomness, integer sample arithmetic, a fixed
 * sample rate. `test/sounds.test.ts` re-renders every cue with `renderCue`
 * and compares bytes with the committed file, so the assets cannot drift from
 * the table that made them — and the table cannot drift from the web's
 * without somebody editing both, which is the point of writing it twice.
 *
 *   node scripts/synthesise-sounds.mjs        # writes assets/sounds/*.wav
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Each cue as (frequency Hz, seconds) steps, played back to back — the web's table. */
export const CUES = {
  select: [[440, 0.06]],
  commit: [
    [392, 0.07],
    [523, 0.1],
  ],
  reveal: [
    [523, 0.06],
    [659, 0.06],
    [784, 0.1],
  ],
  win: [
    [523, 0.09],
    [659, 0.09],
    [784, 0.09],
    [1047, 0.18],
  ],
  loss: [
    [392, 0.12],
    [330, 0.12],
    [262, 0.22],
  ],
  draw: [
    [440, 0.1],
    [440, 0.1],
  ],
  emote: [[880, 0.05]],
};

export const SAMPLE_RATE = 22_050;
/** The web's gain, as a fraction of full scale. */
const GAIN = 0.08;
/** Where the web's exponential ramp ends. */
const FLOOR = 0.0001;
/** Bit depth of the PCM. */
const BITS = 16;

/** A triangle wave in [-1, 1] at phase `t` (seconds) and `hz`. */
function triangle(t, hz) {
  const phase = (t * hz) % 1;
  return 4 * Math.abs(phase - 0.5) - 1;
}

/** The samples of one cue as 16-bit signed integers. */
export function renderSamples(steps) {
  const samples = [];
  for (const [hz, seconds] of steps) {
    const count = Math.round(seconds * SAMPLE_RATE);
    for (let i = 0; i < count; i += 1) {
      const t = i / SAMPLE_RATE;
      // `exponentialRampToValueAtTime` from GAIN to FLOOR over the step.
      const envelope = GAIN * (FLOOR / GAIN) ** (i / count);
      samples.push(Math.round(triangle(t, hz) * envelope * 32_767));
    }
  }
  return samples;
}

/** A canonical 44-byte-header PCM WAV around the samples. */
export function toWav(samples) {
  const dataBytes = samples.length * (BITS / 8);
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * (BITS / 8), 28); // byte rate
  buffer.writeUInt16LE(BITS / 8, 32); // block align
  buffer.writeUInt16LE(BITS, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);
  for (const [index, sample] of samples.entries()) buffer.writeInt16LE(sample, 44 + index * 2);
  return buffer;
}

export function renderCue(name) {
  const steps = CUES[name];
  if (steps === undefined) throw new Error(`No such cue: ${name}`);
  return toWav(renderSamples(steps));
}

export const OUTPUT_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'assets',
  'sounds',
);

function main() {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  for (const name of Object.keys(CUES)) {
    const file = join(OUTPUT_DIR, `${name}.wav`);
    writeFileSync(file, renderCue(name));
    process.stdout.write(`${file}\n`);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
