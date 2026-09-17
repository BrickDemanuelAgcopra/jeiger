/**
 * The committed sound assets are exactly what the generator renders
 * (P63 · TASK-063).
 *
 * `scripts/synthesise-sounds.mjs` turns the web's cue table into PCM WAV
 * files under `assets/sounds/`. This re-renders every cue through the script
 * itself — in a child Node process, because the script is ESM the Jest
 * transform is not configured for — and compares bytes, so an edited table
 * with stale assets, or an edited asset with no table change, fails here.
 * The header is checked too, so a generator bug cannot ship a file
 * `expo-audio` refuses.
 */

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(__dirname, '..');
const SCRIPT = pathToFileURL(join(ROOT, 'scripts', 'synthesise-sounds.mjs')).href;
const ASSETS = join(ROOT, 'assets', 'sounds');

/** Ask the script for one cue and its table, as base64 over stdout. */
function fromScript(expression: string): string {
  return execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import * as s from ${JSON.stringify(SCRIPT)}; process.stdout.write(String(${expression}));`,
    ],
    { encoding: 'utf8' },
  );
}

const cueNames: string[] = JSON.parse(
  fromScript('JSON.stringify(Object.keys(s.CUES))'),
) as string[];
const sampleRate = Number(fromScript('s.SAMPLE_RATE'));

describe('assets/sounds', () => {
  it('has one file per cue in the table, and nothing else', () => {
    const files = readdirSync(ASSETS).toSorted();
    expect(files).toStrictEqual(cueNames.map((name) => `${name}.wav`).toSorted());
  });

  it.each(cueNames)('%s.wav is byte for byte the generator’s output', (name) => {
    const committed = readFileSync(join(ASSETS, `${name}.wav`));
    const rendered = Buffer.from(
      fromScript(`s.renderCue(${JSON.stringify(name)}).toString('base64')`),
      'base64',
    );
    expect(committed.equals(rendered)).toBe(true);
  });

  it.each(cueNames)('%s.wav is 16-bit mono PCM at the generator’s sample rate', (name) => {
    const wav = readFileSync(join(ASSETS, `${name}.wav`));
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt32LE(24)).toBe(sampleRate);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
    // Short and low: a cue, not a track.
    expect(wav.length).toBeLessThan(64 * 1024);
  });
});
