/**
 * What no other test sees about `CreateMemberDues` (P103a · ADR-150): the
 * statuses written **literally** into its compound CHECKs and partial indexes.
 *
 * `check-catalogues.test.ts` watches only the plain `col IN (${list(X)})` form,
 * so a catalogue folded into a compound rule is a catalogue nobody is watching
 * (the P85d finding). Those statuses are literals on purpose — an interpolation
 * would quietly give a fresh database one rule and every older one another (the
 * P75 finding) — and this test holds each literal to the contracts table it
 * restates, so changing the catalogue forces an explicit migration.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DUES_CHARGE_TRANSITIONS,
  LIVE_MEMBER_DUES_STATUSES,
  PAID_UP_MEMBER_DUES_STATUSES,
  type DuesChargeStatus,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  join(import.meta.dirname, '../../../src/migrations/1789010450000-CreateMemberDues.ts'),
  'utf8',
);
// From the class down: the header quotes shapes in prose.
const migration = source.slice(source.indexOf('export class'));

const literal = (statuses: readonly string[]): string =>
  `(${statuses.map((status) => `'${status}'`).join(', ')})`;

/** Every status a paid charge can reach, itself included — the ones that cite a payment. */
function reachableFrom(start: DuesChargeStatus): DuesChargeStatus[] {
  const seen = new Set<DuesChargeStatus>([start]);
  const queue = [start];
  while (queue.length > 0) {
    const next = queue.shift();
    if (next === undefined) break;
    for (const to of DUES_CHARGE_TRANSITIONS[next]) {
      if (!seen.has(to)) {
        seen.add(to);
        queue.push(to);
      }
    }
  }
  return [...seen];
}

describe('the literal statuses in the dues migration', () => {
  it('names every running status past pending in the period CHECK', () => {
    const running = LIVE_MEMBER_DUES_STATUSES.filter((status) => status !== 'pending');
    expect(migration).toContain(`status NOT IN ${literal(running)}`);
  });

  it('names every status that cites a payment in the paid CHECK', () => {
    expect(migration).toContain(`status NOT IN ${literal(reachableFrom('paid'))}`);
  });

  it('indexes renewals over exactly the statuses that renew', () => {
    expect(migration).toContain(`WHERE status IN ${literal(PAID_UP_MEMBER_DUES_STATUSES)}`);
  });

  it('interpolates a catalogue only in the shape the sweep watches', () => {
    const interpolations = [...migration.matchAll(/\$\{list\(\w+\)\}/gu)];
    expect(interpolations.length).toBeGreaterThanOrEqual(10);
    for (const match of interpolations) {
      const before = migration.slice(Math.max(0, (match.index ?? 0) - 120), match.index);
      expect(before).toMatch(/CONSTRAINT\s+\w+\s+CHECK \(\s*\w+ IN \($/u);
    }
  });

  it('has no backtick inside its SQL, which would end the template literal', () => {
    // Every SQL string is one template literal per `query(` call; a backtick in
    // a comment would split it (the P82a finding).
    for (const block of migration.split('queryRunner.query(').slice(1)) {
      const sql = block.slice(block.indexOf('`') + 1, block.indexOf('`', block.indexOf('`') + 1));
      expect(sql).not.toContain('`');
    }
  });
});
