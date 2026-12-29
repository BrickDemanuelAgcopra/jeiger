/**
 * An organization's results by location — the arithmetic (TASK-337 · `ADS-5`).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  groupValue,
  organizationBreakdownCsvRows,
  resultsByLocation,
  type OrganizationLocationResults,
} from '../src/organization-results.js';

const A = '10c10c10-0000-4000-8000-000000000011';
const B = '10c10c10-0000-4000-8000-000000000012';
const D1 = '2026-12-01';
const D2 = '2026-12-02';

const fact = (businessId: string, day: string, value: number, metric = 'page.views') => ({
  metric,
  currency: '',
  businessId,
  day,
  value,
});

describe('an organization’s totals, taken apart', () => {
  it('gives each location what it contributed, largest first, with nothing left over', () => {
    const rows = resultsByLocation(
      [{ metric: 'page.views', currency: '', value: 60 }],
      [fact(A, D1, 10), fact(A, D2, 20), fact(B, D1, 30)],
      new Map([
        [A, new Set([D1, D2])],
        [B, new Set([D1])],
      ]),
    );
    expect(rows).toEqual([
      {
        metric: 'page.views',
        currency: '',
        total: 60,
        byLocation: [
          { businessId: A, value: 30 },
          { businessId: B, value: 30 },
        ],
        unattributed: 0,
      },
    ]);
  });

  it('counts a listing only on the days it was a location', () => {
    // B left after the first day; its second-day views are its own, not the brand's.
    const rows = resultsByLocation(
      [{ metric: 'page.views', currency: '', value: 40 }],
      [fact(A, D1, 10), fact(B, D1, 30), fact(B, D2, 500)],
      new Map([
        [A, new Set([D1, D2])],
        [B, new Set([D1])],
      ]),
    );
    expect(rows[0]?.byLocation).toEqual([
      { businessId: B, value: 30 },
      { businessId: A, value: 10 },
    ]);
    expect(rows[0]?.unattributed).toBe(0);
  });

  it('reports what the locations do not account for, instead of hiding it', () => {
    const rows = resultsByLocation(
      [{ metric: 'page.views', currency: '', value: 100 }],
      [fact(A, D1, 60)],
      new Map([[A, new Set([D1])]]),
    );
    expect(rows[0]).toMatchObject({ total: 100, unattributed: 40 });
  });

  it('keeps currencies and metrics apart', () => {
    const rows = resultsByLocation(
      [
        { metric: 'sales', currency: 'USD', value: 500 },
        { metric: 'sales', currency: 'CAD', value: 200 },
      ],
      [
        { metric: 'sales', currency: 'USD', businessId: A, day: D1, value: 500 },
        { metric: 'sales', currency: 'CAD', businessId: B, day: D1, value: 200 },
      ],
      new Map([
        [A, new Set([D1])],
        [B, new Set([D1])],
      ]),
    );
    expect(rows.map((row) => [row.currency, row.total, row.unattributed])).toEqual([
      ['CAD', 200, 0],
      ['USD', 500, 0],
    ]);
  });

  it('adds up on every row, whatever the facts', () => {
    const days = [D1, D2];
    const ids = [A, B];
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            business: fc.integer({ min: 0, max: 1 }),
            day: fc.integer({ min: 0, max: 1 }),
            value: fc.integer({ min: 0, max: 10_000 }),
          }),
          { maxLength: 20 },
        ),
        fc.integer({ min: 0, max: 100_000 }),
        fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }),
        (drawn, total, member) => {
          const daysOf = new Map(
            ids.map((id, i) => [id, new Set(days.filter((_, d) => member[i * 2 + d] === true))]),
          );
          const rows = resultsByLocation(
            [{ metric: 'page.views', currency: '', value: total }],
            drawn.map((row) => fact(ids[row.business] ?? A, days[row.day] ?? D1, row.value)),
            daysOf,
          );
          for (const row of rows) {
            const attributed = row.byLocation.reduce((sum, entry) => sum + entry.value, 0);
            expect(attributed + row.unattributed).toBe(row.total);
          }
        },
      ),
    );
  });
});

describe('a group’s figure', () => {
  it('is the sum of its members’, and nothing for a group with none here', () => {
    const byLocation = [
      { businessId: A, value: 30 },
      { businessId: B, value: 12 },
    ];
    expect(groupValue(byLocation, [A, B])).toBe(42);
    expect(groupValue(byLocation, [B])).toBe(12);
    expect(groupValue(byLocation, [])).toBe(0);
  });
});

describe('the breakdown rows of the CSV export', () => {
  const G = '10c10c10-0000-4000-8000-000000000021';
  const results = (
    metric: Partial<OrganizationLocationResults['metrics'][number]>,
  ): OrganizationLocationResults => ({
    from: D1,
    to: D2,
    locations: [
      { businessId: A, name: 'Airport' },
      { businessId: B, name: null },
    ],
    groups: [{ id: G, name: 'North', businessIds: [A] }],
    metrics: [
      {
        key: 'page.views',
        label: 'Page views',
        unit: 'count',
        currency: null,
        total: 40,
        byLocation: [{ businessId: A, value: 40 }],
        unattributed: 0,
        ...metric,
      },
    ],
  });

  it('gives every location a row, a zero included, then the total and the groups', () => {
    expect(organizationBreakdownCsvRows(results({}))).toEqual([
      ['', 'page.views', 'Page views', 'count', null, 40, 'location', A, 'Airport'],
      ['', 'page.views', 'Page views', 'count', null, 0, 'location', B, null],
      ['', 'page.views', 'Page views', 'count', null, 40, 'total', null, null],
      ['', 'page.views', 'Page views', 'count', null, 40, 'location_group', G, 'North'],
    ]);
  });

  it('names what no location accounts for only when there is any', () => {
    const rows = organizationBreakdownCsvRows(results({ total: 50, unattributed: 10 }));
    expect(rows.filter((row) => row[6] === 'unattributed')).toEqual([
      [
        '',
        'page.views',
        'Page views',
        'count',
        null,
        10,
        'unattributed',
        null,
        'Not attributed to a location',
      ],
    ]);
    expect(organizationBreakdownCsvRows(results({})).some((row) => row[6] === 'unattributed')).toBe(
      false,
    );
  });

  it('is empty when the range had no location, as the page shows no table', () => {
    expect(organizationBreakdownCsvRows({ ...results({}), locations: [] })).toEqual([]);
  });

  it('always adds up: the location rows and the unattributed row sum to the total row', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: -500, max: 500 }),
        (a, b, rest) => {
          const rows = organizationBreakdownCsvRows(
            results({
              total: a + b + rest,
              byLocation: [
                { businessId: A, value: a },
                { businessId: B, value: b },
              ],
              unattributed: rest,
            }),
          );
          const sumOf = (kinds: readonly string[]): number =>
            rows.reduce((sum, row) => (kinds.includes(row[6]) ? sum + row[5] : sum), 0);
          expect(sumOf(['location', 'unattributed'])).toBe(sumOf(['total']));
        },
      ),
    );
  });
});
