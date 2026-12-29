/**
 * An organization's results by location — the arithmetic (TASK-337 · `ADS-5`).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { groupValue, resultsByLocation } from '../src/organization-results.js';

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
