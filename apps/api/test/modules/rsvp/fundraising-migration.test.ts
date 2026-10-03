/**
 * What no other test sees about `CreateFundraising` and `DonationFeeStream`
 * (P103b · ADR-151): the statuses written **literally** into compound CHECKs
 * and partial indexes, held to the contracts tables they restate — the
 * `dues-migration.test.ts` arrangement, for its reason (P75, P85d).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  COLLECTED_DONATION_STATUSES,
  DONATION_TRANSITIONS,
  FEE_STREAMS,
  TRANSACTION_TYPES,
  type DonationStatus,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

const read = (file: string): string =>
  readFileSync(join(import.meta.dirname, '../../../src/migrations', file), 'utf8');
const fundraising = read('1789010470000-CreateFundraising.ts');
// From the class down: the header quotes shapes in prose.
const migration = fundraising.slice(fundraising.indexOf('export class'));
// From the imports down: its CHECKs live in a helper above the class.
const streamsSource = read('1789010460000-DonationFeeStream.ts');
const streams = streamsSource.slice(streamsSource.indexOf('import'));

const literal = (statuses: readonly string[]): string =>
  `(${statuses.map((status) => `'${status}'`).join(', ')})`;

/** Every status a paid donation can reach, itself included — the ones that cite a payment. */
function reachableFrom(start: DonationStatus): DonationStatus[] {
  const seen = new Set<DonationStatus>([start]);
  const queue = [start];
  while (queue.length > 0) {
    const next = queue.shift();
    if (next === undefined) break;
    for (const to of DONATION_TRANSITIONS[next]) {
      if (!seen.has(to)) {
        seen.add(to);
        queue.push(to);
      }
    }
  }
  return [...seen];
}

describe('the literal statuses in the fundraising migration', () => {
  it('names every status that cites a payment in the paid CHECK', () => {
    expect(migration).toContain(`status NOT IN ${literal(reachableFrom('paid'))}`);
  });

  it('holds the store’s raised filter to the collected statuses', () => {
    const store = readFileSync(
      join(import.meta.dirname, '../../../src/modules/rsvp/fundraising/fundraising.store.ts'),
      'utf8',
    );
    expect(store).toContain(`d.status IN ${literal(COLLECTED_DONATION_STATUSES)}`);
  });

  it('interpolates a catalogue only in the shape the sweep watches', () => {
    const interpolations = [...migration.matchAll(/\$\{list\(\w+\)\}/gu)];
    expect(interpolations.length).toBeGreaterThanOrEqual(8);
    for (const match of interpolations) {
      const before = migration.slice(Math.max(0, (match.index ?? 0) - 120), match.index);
      expect(before).toMatch(/CONSTRAINT\s+\w+\s+CHECK \(\s*\w+ IN \($/u);
    }
  });

  it('has no backtick inside its SQL, which would end the template literal', () => {
    for (const block of migration.split('queryRunner.query(').slice(1)) {
      const sql = block.slice(block.indexOf('`') + 1, block.indexOf('`', block.indexOf('`') + 1));
      expect(sql).not.toContain('`');
    }
  });
});

describe('the donation fee stream migration', () => {
  it('widens to the catalogues that now name donations', () => {
    expect(FEE_STREAMS).toContain('donation_fee');
    expect(TRANSACTION_TYPES).toContain('donation');
    expect(streams).toContain('CHECK (stream IN (${list(streams)}))');
    expect(streams).toContain('CHECK (type IN (${list(types)}))');
  });

  it('refuses to narrow while a donation row exists', () => {
    expect(streams).toContain(`type = 'donation'`);
    expect(streams).toContain(`stream = 'donation_fee'`);
  });
});
