/**
 * Data licensing's pure rules (TASK-106d · `MON-3`). The anonymisation is
 * property-tested over random populations:
 *
 * - **k-anonymity suppression**: every released cell holds at least `k`
 *   distinct people, and a cell is suppressed exactly when it holds fewer;
 * - **no identifier column**: no released column reads as an identifier and no
 *   released value is a subject id;
 * - **consent-withheld people absent**: removing a person who withheld consent
 *   from the input changes nothing, and under `opt_in` a never-asked person
 *   counts nowhere.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DATA_LICENCE_ACTIONS,
  DATA_LICENCE_ACTORS,
  DATA_LICENCE_STATUSES,
  DATA_LICENSING_CONSENT_BASES,
  DATA_LICENSING_K_FLOOR,
  DATASET_ACTIONS,
  DATASET_STATUSES,
  DATASET_SUBJECTS_COLUMN,
  DataLicenceOfferSchema,
  DataLicenceRequestSchema,
  DataReleasePeriodSchema,
  DatasetAccumulator,
  DatasetFactError,
  DatasetSourceSchema,
  DatasetWriteSchema,
  anonymiseFacts,
  dataLicenceInForce,
  dataLicenceAdminMoves,
  dataLicenceLicenseeMoves,
  dataLicenceTransition,
  dataLicensingConsentState,
  dataLicensingIncludes,
  dataReleaseCanonical,
  dataReleaseCsv,
  dataReleasePeriodOf,
  datasetSelectionProblems,
  datasetTransition,
  effectiveK,
  isIdentifierColumnName,
  isoWeekOf,
  type DatasetFact,
} from '../src/index.js';

const SELECTION = { dimensions: ['region', 'band'], measures: ['visits'] } as const;

/** A population: up to 40 people, each with up to 4 facts over a small grid of cells. */
const factsArbitrary = fc.array(
  fc.record({
    subject: fc.integer({ min: 0, max: 39 }),
    region: fc.constantFrom('north', 'south', null),
    band: fc.constantFrom('a', 'b'),
    visits: fc.integer({ min: 0, max: 50 }),
  }),
  { maxLength: 160 },
);

const subjectId = (index: number): string =>
  `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

function toFacts(
  raw: readonly { subject: number; region: string | null; band: string; visits: number }[],
): DatasetFact[] {
  return raw.map((row) => ({
    subjectId: subjectId(row.subject),
    dims: { region: row.region, band: row.band },
    measures: { visits: row.visits },
  }));
}

/** Distinct people per cell, computed the slow way. */
function peoplePerCell(facts: readonly DatasetFact[]): Map<string, Set<string>> {
  const cells = new Map<string, Set<string>>();
  for (const fact of facts) {
    const key = JSON.stringify([fact.dims['region'], fact.dims['band']]);
    const people = cells.get(key) ?? new Set<string>();
    people.add(fact.subjectId);
    cells.set(key, people);
  }
  return cells;
}

describe('the anonymisation', () => {
  it('releases a cell exactly when it holds at least k distinct people (k-anonymity suppression)', () => {
    fc.assert(
      fc.property(factsArbitrary, fc.integer({ min: 2, max: 8 }), (raw, k) => {
        const facts = toFacts(raw);
        const table = anonymiseFacts(facts, SELECTION, k, () => true);
        const expected = peoplePerCell(facts);
        const released = new Map(
          table.rows.map((row) => [JSON.stringify([row[0], row[1]]), row[2]]),
        );
        let suppressed = 0;
        for (const [key, people] of expected) {
          if (people.size >= k) expect(released.get(key)).toBe(people.size);
          else {
            expect(released.has(key)).toBe(false);
            suppressed += 1;
          }
        }
        expect(table.suppressedCells).toBe(suppressed);
        for (const row of table.rows) expect(row[2]).toBeGreaterThanOrEqual(k);
      }),
      { numRuns: 1_000 },
    );
  });

  it('sums a released cell’s measures over every fact in it, one person counted once', () => {
    fc.assert(
      fc.property(factsArbitrary, (raw) => {
        const facts = toFacts(raw);
        const table = anonymiseFacts(facts, SELECTION, 2, () => true);
        for (const row of table.rows) {
          const inCell = facts.filter(
            (fact) => fact.dims['region'] === row[0] && fact.dims['band'] === row[1],
          );
          expect(row[3]).toBe(
            inCell.reduce((sum, fact) => sum + (fact.measures['visits'] ?? 0), 0),
          );
          expect(row[2]).toBe(new Set(inCell.map((fact) => fact.subjectId)).size);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('never releases an identifier column or a subject id (no identifier column)', () => {
    fc.assert(
      fc.property(factsArbitrary, fc.integer({ min: 2, max: 5 }), (raw, k) => {
        const facts = toFacts(raw);
        const table = anonymiseFacts(facts, SELECTION, k, () => true);
        expect(table.columns.map((column) => column.name)).toEqual([
          'region',
          'band',
          DATASET_SUBJECTS_COLUMN,
          'visits',
        ]);
        for (const column of table.columns) expect(isIdentifierColumnName(column.name)).toBe(false);
        const ids = new Set(facts.map((fact) => fact.subjectId));
        for (const row of table.rows)
          for (const value of row) expect(ids.has(String(value))).toBe(false);
        expect(dataReleaseCanonical(table)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/u);
      }),
      { numRuns: 500 },
    );
  });

  it('leaves people who withheld consent out entirely (consent-withheld people absent)', () => {
    fc.assert(
      fc.property(
        factsArbitrary,
        fc.uniqueArray(fc.integer({ min: 0, max: 39 }), { maxLength: 40 }),
        fc.integer({ min: 2, max: 5 }),
        (raw, withheldIndexes, k) => {
          const facts = toFacts(raw);
          const withheld = new Set(withheldIndexes.map(subjectId));
          const filtered = anonymiseFacts(facts, SELECTION, k, (id) => !withheld.has(id));
          const without = anonymiseFacts(
            facts.filter((fact) => !withheld.has(fact.subjectId)),
            SELECTION,
            k,
            () => true,
          );
          // Exactly the release in which they never existed.
          expect(filtered).toEqual(without);
        },
      ),
      { numRuns: 1_000 },
    );
  });

  it('counts a never-asked person under opt_out and nowhere under opt_in', () => {
    expect(dataLicensingIncludes('opt_in', null)).toBe(false);
    expect(dataLicensingIncludes('opt_in', false)).toBe(false);
    expect(dataLicensingIncludes('opt_in', true)).toBe(true);
    expect(dataLicensingIncludes('opt_out', null)).toBe(true);
    expect(dataLicensingIncludes('opt_out', false)).toBe(false);
    expect(dataLicensingIncludes('opt_out', true)).toBe(true);
  });

  it('is the same table whatever order the facts arrive in', () => {
    fc.assert(
      fc.property(
        factsArbitrary.chain((raw) =>
          fc.tuple(fc.constant(raw), fc.shuffledSubarray(raw, { minLength: raw.length })),
        ),
        ([raw, shuffled]) => {
          expect(anonymiseFacts(toFacts(shuffled), SELECTION, 2, () => true)).toEqual(
            anonymiseFacts(toFacts(raw), SELECTION, 2, () => true),
          );
        },
      ),
      { numRuns: 300 },
    );
  });

  it('refuses a fact that does not fit, a k below the floor and an identifier selection', () => {
    const accumulator = new DatasetAccumulator(SELECTION);
    expect(() =>
      accumulator.add({ subjectId: 'x', dims: { region: 'north' }, measures: { visits: 1 } }),
    ).toThrow(DatasetFactError);
    expect(() =>
      accumulator.add({
        subjectId: 'x',
        dims: { region: 'north', band: 'a' },
        measures: { visits: 1.5 },
      }),
    ).toThrow(DatasetFactError);
    expect(() => accumulator.finish(1)).toThrow(DatasetFactError);
    expect(() => new DatasetAccumulator({ dimensions: ['user_id'], measures: [] })).toThrow(
      DatasetFactError,
    );
    expect(() => new DatasetAccumulator({ dimensions: [], measures: ['visits'] })).toThrow(
      DatasetFactError,
    );
  });

  it('never lets k fall below the configured floor', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 100 }),
        fc.integer({ min: 2, max: 100 }),
        (k, floor) => {
          expect(effectiveK(k, floor)).toBe(Math.max(k, floor));
          expect(effectiveK(k, floor)).toBeGreaterThanOrEqual(DATA_LICENSING_K_FLOOR);
        },
      ),
    );
  });
});

/** A declared source column. */
const column = (name: string, role: 'dimension' | 'measure') => ({
  name,
  role,
  description: name,
});

describe('columns', () => {
  it('reads identifier names as identifiers', () => {
    for (const name of [
      'id',
      'user_id',
      'author_id',
      'email',
      'home_address',
      'latitude',
      'review_text',
      'ip',
    ]) {
      expect(isIdentifierColumnName(name)).toBe(true);
    }
    for (const name of ['rating', 'month', 'entity_type', 'paid', 'city', 'country', 'reviews']) {
      expect(isIdentifierColumnName(name)).toBe(false);
    }
  });

  it('refuses a source declaring an identifier, a duplicate, the reserved column or no dimension', () => {
    const base = {
      key: 'content.reviews',
      title: 'Reviews',
      description: 'Ratings.',
      subject: 'the author of a review',
    };
    expect(
      DatasetSourceSchema.safeParse({ ...base, columns: [column('rating', 'dimension')] }).success,
    ).toBe(true);
    for (const columns of [
      [column('user_id', 'dimension')],
      [column('rating', 'dimension'), column('rating', 'measure')],
      [column(DATASET_SUBJECTS_COLUMN, 'dimension')],
      [column('reviews', 'measure')],
    ]) {
      expect(DatasetSourceSchema.safeParse({ ...base, columns }).success).toBe(false);
    }
  });

  it('refuses a selection that is not the source’s', () => {
    const source = {
      columns: [
        { name: 'rating', role: 'dimension' as const, description: 'r' },
        { name: 'reviews', role: 'measure' as const, description: 'n' },
      ],
    };
    expect(
      datasetSelectionProblems(source, { dimensions: ['rating'], measures: ['reviews'] }),
    ).toEqual([]);
    expect(
      datasetSelectionProblems(source, { dimensions: ['reviews'], measures: [] }),
    ).toHaveLength(1);
    expect(
      datasetSelectionProblems(source, { dimensions: ['rating'], measures: ['rating'] }),
    ).toHaveLength(1);
  });

  it('refuses a dataset write naming an identifier column or a k below the floor', () => {
    const write = {
      key: 'review-ratings',
      title: 'Ratings',
      description: 'Ratings by month.',
      source: 'content.reviews',
      dimensions: ['rating'],
      measures: ['reviews'],
      k: 5,
    };
    expect(DatasetWriteSchema.safeParse(write).success).toBe(true);
    expect(DatasetWriteSchema.safeParse({ ...write, dimensions: ['user_id'] }).success).toBe(false);
    expect(DatasetWriteSchema.safeParse({ ...write, k: 1 }).success).toBe(false);
    expect(DatasetWriteSchema.safeParse({ ...write, dimensions: [] }).success).toBe(false);
  });
});

describe('machines', () => {
  it('moves a dataset draft → published → retired and never back', () => {
    expect(datasetTransition('draft', 'publish')).toBe('published');
    expect(datasetTransition('published', 'retire')).toBe('retired');
    for (const action of DATASET_ACTIONS) expect(datasetTransition('retired', action)).toBeNull();
    expect(DATASET_STATUSES).toEqual(['draft', 'published', 'retired']);
  });

  it('only reaches active by an acceptance of an offer, and ends only from active', () => {
    for (const from of DATA_LICENCE_STATUSES) {
      for (const action of DATA_LICENCE_ACTIONS) {
        const to = dataLicenceTransition(from, action);
        if (to === 'active') expect([from, action]).toEqual(['offered', 'accept']);
        if (to === 'expired' || to === 'terminated') expect(from).toBe('active');
        if (['declined', 'withdrawn', 'expired', 'terminated'].includes(from))
          expect(to).toBeNull();
      }
    }
    expect(DATA_LICENCE_ACTORS.accept).toBe('licensee');
    expect(DATA_LICENCE_ACTORS.offer).toBe('admin');
  });

  it('offers a licensee exactly the acts the machine lets a licensee take', () => {
    for (const status of DATA_LICENCE_STATUSES) {
      const moves = dataLicenceLicenseeMoves(status);
      for (const action of DATA_LICENCE_ACTIONS) {
        const licensee = DATA_LICENCE_ACTORS[action] === 'licensee';
        const allowed = dataLicenceTransition(status, action) !== null;
        expect(moves.includes(action as 'accept' | 'withdraw')).toBe(licensee && allowed);
      }
    }
    expect(dataLicenceLicenseeMoves('offered')).toEqual(['accept', 'withdraw']);
    expect(dataLicenceLicenseeMoves('requested')).toEqual(['withdraw']);
    expect(dataLicenceLicenseeMoves('active')).toEqual([]);
  });

  it('offers an administrator exactly the acts the machine lets an administrator take', () => {
    for (const status of DATA_LICENCE_STATUSES) {
      const moves = dataLicenceAdminMoves(status);
      for (const action of DATA_LICENCE_ACTIONS) {
        const admin = DATA_LICENCE_ACTORS[action] === 'admin';
        const allowed = dataLicenceTransition(status, action) !== null;
        expect(moves.includes(action as 'offer' | 'decline' | 'terminate')).toBe(admin && allowed);
      }
    }
    expect(dataLicenceAdminMoves('requested')).toEqual(['offer', 'decline']);
    expect(dataLicenceAdminMoves('offered')).toEqual(['offer', 'decline']);
    expect(dataLicenceAdminMoves('active')).toEqual(['terminate']);
    expect(dataLicenceAdminMoves('expired')).toEqual([]);
  });

  it('holds a licence in force from its start up to, not including, its end', () => {
    const startsAt = new Date('2026-10-01T00:00:00.000Z');
    const endsAt = new Date('2026-11-01T00:00:00.000Z');
    const licence = { status: 'active' as const, startsAt, endsAt };
    expect(dataLicenceInForce(licence, startsAt)).toBe(true);
    expect(dataLicenceInForce(licence, new Date(endsAt.getTime() - 1))).toBe(true);
    expect(dataLicenceInForce(licence, endsAt)).toBe(false);
    expect(dataLicenceInForce(licence, new Date(startsAt.getTime() - 1))).toBe(false);
    expect(dataLicenceInForce({ ...licence, status: 'offered' }, startsAt)).toBe(false);
  });

  it('asks a feed for its cadence and an export for none, and a licence to end after it starts', () => {
    const request = { datasetId: subjectId(1), purpose: 'Market sizing for a city.' };
    expect(
      DataLicenceRequestSchema.safeParse({ ...request, delivery: 'export', cadence: null }).success,
    ).toBe(true);
    expect(
      DataLicenceRequestSchema.safeParse({ ...request, delivery: 'feed', cadence: null }).success,
    ).toBe(false);
    expect(
      DataLicenceRequestSchema.safeParse({ ...request, delivery: 'export', cadence: 'weekly' })
        .success,
    ).toBe(false);
    const offer = {
      delivery: 'feed',
      cadence: 'monthly',
      startsAt: '2026-10-01T00:00:00.000Z',
      endsAt: '2027-10-01T00:00:00.000Z',
      priceMinor: 120_000,
      currency: 'CAD',
      terms: 'Internal research only; no resale.',
    };
    expect(DataLicenceOfferSchema.safeParse(offer).success).toBe(true);
    expect(DataLicenceOfferSchema.safeParse({ ...offer, endsAt: offer.startsAt }).success).toBe(
      false,
    );
    expect(
      DataLicenceOfferSchema.safeParse({ ...offer, endsAt: '2030-10-01T00:00:00.000Z' }).success,
    ).toBe(false);
    expect(DataLicenceOfferSchema.safeParse({ ...offer, priceMinor: -1 }).success).toBe(false);
  });
});

describe('delivery', () => {
  it('names one period per export, per UTC month and per ISO week', () => {
    const at = new Date('2026-10-04T12:00:00.000Z');
    expect(dataReleasePeriodOf('export', null, at)).toBe('export');
    expect(dataReleasePeriodOf('feed', 'monthly', at)).toBe('2026-10');
    expect(dataReleasePeriodOf('feed', 'weekly', at)).toBe('2026-W40');
    // ISO 8601 edge cases: 2027-01-01 is a Friday (week 53 of 2026); 2024-12-30 is week 1 of 2025.
    expect(isoWeekOf(new Date('2027-01-01T00:00:00.000Z'))).toEqual({ year: 2026, week: 53 });
    expect(isoWeekOf(new Date('2024-12-30T00:00:00.000Z'))).toEqual({ year: 2025, week: 1 });
    expect(isoWeekOf(new Date('2026-01-04T23:59:59.999Z'))).toEqual({ year: 2026, week: 1 });
  });

  it('gives every instant a well-formed period that never goes backwards', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: Date.parse('2020-01-01'), max: Date.parse('2040-01-01') }),
        fc.integer({ min: 0, max: 40 * 86_400_000 }),
        fc.constantFrom('weekly' as const, 'monthly' as const),
        (start, step, cadence) => {
          const first = dataReleasePeriodOf('feed', cadence, new Date(start));
          const second = dataReleasePeriodOf('feed', cadence, new Date(start + step));
          expect(DataReleasePeriodSchema.safeParse(first).success).toBe(true);
          expect(second >= first).toBe(true);
        },
      ),
      { numRuns: 2_000 },
    );
  });

  it('writes CSV a spreadsheet will not execute', () => {
    const csv = dataReleaseCsv({
      columns: [
        { name: 'label', role: 'dimension' },
        { name: DATASET_SUBJECTS_COLUMN, role: 'subjects' },
      ],
      rows: [
        ['=HYPERLINK("x")', 5],
        ['a, "b"', 6],
        [null, 7],
      ],
    });
    expect(csv).toBe('label,subjects\r\n"\'=HYPERLINK(""x"")",5\r\n"a, ""b""",6\r\n,7\r\n');
  });
});

describe('the sentence beside a consent switch (TASK-106h: one rule for the web and the phone)', () => {
  it('names the answer when there is one, and the basis rule for silence when there is not', () => {
    for (const basis of DATA_LICENSING_CONSENT_BASES) {
      expect(dataLicensingConsentState({ basis, granted: true })).toBe('said_yes');
      expect(dataLicensingConsentState({ basis, granted: false })).toBe('said_no');
    }
    expect(dataLicensingConsentState({ basis: 'opt_in', granted: null })).toBe('silent_opt_in');
    expect(dataLicensingConsentState({ basis: 'opt_out', granted: null })).toBe('silent_opt_out');
  });

  it('never contradicts the switch: a silent state says counted exactly when the basis includes silence', () => {
    for (const basis of DATA_LICENSING_CONSENT_BASES) {
      const state = dataLicensingConsentState({ basis, granted: null });
      expect(state === 'silent_opt_out').toBe(dataLicensingIncludes(basis, null));
    }
  });
});
