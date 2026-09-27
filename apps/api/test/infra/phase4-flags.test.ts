/**
 * `infra/release/phase4-flags.sh` restates flag keys it cannot import
 * (P96 · TASK-096; PRD §12 q864).
 *
 * A shell script's list of flags drifts the day a flag is renamed or added —
 * and it drifts silently, because `flag-rollout.sh` answers an unknown key with
 * a 404 that reads as "the environment is broken", and a flag nobody listed is
 * simply never turned on. So the script's four arrays are held to the
 * catalogue here: every catalogued flag is in exactly one of WAVE_A, WAVE_B,
 * HELD or EARLIER, and every listed name is catalogued. A flag added later
 * fails this test until somebody decides which list it belongs to.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FLAG_KEYS } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const script = readFileSync(resolve(repoRoot, 'infra/release/phase4-flags.sh'), 'utf8');

/** The words inside `readonly NAME=( … )`. */
const arrayOf = (name: string): string[] => {
  const match = new RegExp(`^readonly ${name}=\\(([^)]*)\\)`, 'mu').exec(script);
  expect(match, `phase4-flags.sh declares no \`readonly ${name}=(…)\``).not.toBeNull();
  return (match?.[1] ?? '').split(/\s+/u).filter((word) => word.length > 0);
};

const lists = {
  WAVE_A: arrayOf('WAVE_A'),
  WAVE_B: arrayOf('WAVE_B'),
  HELD: arrayOf('HELD'),
  EARLIER: arrayOf('EARLIER'),
};
const catalogued = FLAG_KEYS.map((definition) => definition.key as string);

describe('phase4-flags.sh', () => {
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
    // And the read-back that fails a run finding them on is still there.
    expect(script).toContain("fail \"virtual_goods is '${VG}'");
  });

  it('moves each flag through flag-rollout.sh rather than writing it itself', () => {
    // The only direct flag write is `--off`; every enable goes through the
    // script that verifies the bucket against the live API.
    const writes = script.match(/-X PUT "\$\{API\}\/admin\/flags\//gu) ?? [];
    expect(writes).toHaveLength(1);
    expect(script).toMatch(/"\$\{HERE\}\/flag-rollout\.sh"[^\n]*\n[^\n]*--flag "\$flag" --enable/u);
    expect(script).toMatch(
      /"\$\{HERE\}\/flag-rollout\.sh"[^\n]*\n[^\n]*--flag "\$flag" --to "\$TO"/u,
    );
  });
});
