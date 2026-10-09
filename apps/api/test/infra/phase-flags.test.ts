/**
 * `infra/release/phase4-flags.sh` and `phase5-flags.sh` restate flag keys they
 * cannot import (P96 · TASK-096, P108 · TASK-108; PRD §12 q864, q1204).
 *
 * A shell script's list of flags drifts the day a flag is renamed or added —
 * and it drifts silently, because `flag-rollout.sh` answers an unknown key with
 * a 404 that reads as "the environment is broken", and a flag nobody listed is
 * simply never turned on. So each script's four arrays are held to the
 * catalogue here: every catalogued flag is in exactly one of WAVE_A, WAVE_B,
 * HELD or EARLIER, and every listed name is catalogued. A flag added later
 * fails this test until somebody decides which list it belongs to — in both.
 *
 * The mechanics both share — the order, the read-back, the `virtual_goods`
 * refusal — are `phase-flags.sh`'s, and are held once, below.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FLAG_KEYS } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (name: string): string =>
  readFileSync(resolve(repoRoot, 'infra/release', name), 'utf8');
const engine = read('phase-flags.sh');
const catalogued = FLAG_KEYS.map((definition) => definition.key as string);

/** The words inside `readonly NAME=( … )`. */
const arrayOf = (script: string, file: string, name: string): string[] => {
  const match = new RegExp(`^readonly ${name}=\\(([^)]*)\\)`, 'mu').exec(script);
  expect(match, `${file} declares no \`readonly ${name}=(…)\``).not.toBeNull();
  return (match?.[1] ?? '').split(/\s+/u).filter((word) => word.length > 0);
};

describe.each([
  { file: 'phase4-flags.sh', phase: '4', held: 'PRD §12 q864' },
  { file: 'phase5-flags.sh', phase: '5', held: 'PRD §12 q1204' },
])('$file', ({ file, phase, held }) => {
  const script = read(file);
  const lists = {
    WAVE_A: arrayOf(script, file, 'WAVE_A'),
    WAVE_B: arrayOf(script, file, 'WAVE_B'),
    HELD: arrayOf(script, file, 'HELD'),
    EARLIER: arrayOf(script, file, 'EARLIER'),
  };

  it('names only catalogued flags', () => {
    for (const [name, keys] of Object.entries(lists)) {
      for (const key of keys) {
        expect(catalogued, `${name} names \`${key}\`, which the catalogue does not`).toContain(key);
      }
    }
  });

  it('places every catalogued flag in exactly one list', () => {
    for (const key of catalogued) {
      const homes = Object.entries(lists)
        .filter(([, keys]) => keys.includes(key))
        .map(([name]) => name);
      expect(
        homes,
        `\`${key}\` is in ${homes.length} lists: ${homes.join(', ') || 'none'}`,
      ).toHaveLength(1);
    }
  });

  it('never turns on the coins the legal sign-off holds', () => {
    expect(lists.HELD).toContain('virtual_goods');
    expect([...lists.WAVE_A, ...lists.WAVE_B]).not.toContain('virtual_goods');
  });

  it('runs the shared engine as its own phase, citing its hold', () => {
    expect(script).toContain('source "$(dirname "${BASH_SOURCE[0]}")/phase-flags.sh"');
    expect(script).toContain(`readonly HELD_WHY='${held}'`);
    expect(script.trimEnd().endsWith(`phase_flags_main ${phase} "$@"`)).toBe(true);
  });
});

describe('phase-flags.sh', () => {
  it('fails a run that finds the coins on', () => {
    // The read-back that fails a run finding them on, whichever phase ran.
    expect(engine).toContain('VG="$(flag_state virtual_goods)"');
    expect(engine).toContain("fail \"virtual_goods is '${VG}'");
  });

  it('moves each flag through flag-rollout.sh rather than writing it itself', () => {
    // The only direct flag write is `--off`; every enable goes through the
    // script that verifies the bucket against the live API.
    const writes = engine.match(/-X PUT "\$\{API\}\/admin\/flags\//gu) ?? [];
    expect(writes).toHaveLength(1);
    expect(engine).toMatch(/"\$\{HERE\}\/flag-rollout\.sh"[^\n]*\n[^\n]*--flag "\$flag" --enable/u);
    expect(engine).toMatch(
      /"\$\{HERE\}\/flag-rollout\.sh"[^\n]*\n[^\n]*--flag "\$flag" --to "\$TO"/u,
    );
  });

  it('never takes an enabled flag back down to a percentage', () => {
    expect(engine).toMatch(
      /\(\(ENABLE == 0\)\) && \[\[ "\$\(flag_state "\$flag"\)" == enabled\* \]\]/u,
    );
  });
});
