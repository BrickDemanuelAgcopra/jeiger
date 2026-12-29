/**
 * An organization's results by location and by location group (TASK-337 ·
 * `ADS-5`, feature map §27 "multi-location analytics").
 *
 * The organization's dashboard sums every location. This is the same figures
 * taken apart: each metric's total over the range, what each location
 * contributed **on the days it was a location**, and whatever is left over.
 * The three always add up — `total = Σ byLocation + unattributed` — because
 * the remainder is computed, not assumed to be zero.
 *
 * A group's figure is the sum of its members'. A location may be in several
 * groups or in none, so the groups need not add up to the total, and the
 * screen says so.
 */

import { z } from 'zod';

import { ANALYTICS_UNITS, IsoDateSchema } from './analytics.js';
import { IdSchema } from './primitives.js';

export const OrganizationLocationResultsSchema = z
  .object({
    from: IsoDateSchema,
    to: IsoDateSchema,
    /** Every listing that was a location on at least one day of the range. */
    locations: z.array(z.object({ businessId: IdSchema, name: z.string().nullable() }).strict()),
    groups: z.array(
      z.object({ id: IdSchema, name: z.string(), businessIds: z.array(IdSchema) }).strict(),
    ),
    metrics: z.array(
      z
        .object({
          key: z.string(),
          label: z.string(),
          unit: z.enum(ANALYTICS_UNITS),
          /** Set for money; one row per currency. */
          currency: z.string().nullable(),
          total: z.number(),
          byLocation: z.array(z.object({ businessId: IdSchema, value: z.number() }).strict()),
          unattributed: z.number(),
        })
        .strict(),
    ),
  })
  .strict();
export type OrganizationLocationResults = z.infer<typeof OrganizationLocationResultsSchema>;

export interface LocationFact {
  readonly metric: string;
  readonly currency: string;
  readonly businessId: string;
  /** The UTC day, `YYYY-MM-DD`. */
  readonly day: string;
  readonly value: number;
}

export interface OrganizationTotal {
  readonly metric: string;
  readonly currency: string;
  readonly value: number;
}

const keyOf = (metric: string, currency: string): string => `${metric}\u0000${currency}`;

/**
 * Take an organization's totals apart by location.
 *
 * A location's fact counts only on a day it was a location (`daysOf`), which
 * is the rule the totals were built by. Every (metric, currency) that has a
 * total **or** a counted location fact gets a row; `unattributed` is what the
 * locations do not account for, so each row adds up by construction.
 */
export function resultsByLocation(
  totals: readonly OrganizationTotal[],
  facts: readonly LocationFact[],
  daysOf: ReadonlyMap<string, ReadonlySet<string>>,
): {
  metric: string;
  currency: string;
  total: number;
  byLocation: { businessId: string; value: number }[];
  unattributed: number;
}[] {
  const rows = new Map<
    string,
    { metric: string; currency: string; total: number; byLocation: Map<string, number> }
  >();
  const rowOf = (metric: string, currency: string) => {
    const key = keyOf(metric, currency);
    let row = rows.get(key);
    if (row === undefined) {
      row = { metric, currency, total: 0, byLocation: new Map() };
      rows.set(key, row);
    }
    return row;
  };
  for (const total of totals) rowOf(total.metric, total.currency).total += total.value;
  for (const fact of facts) {
    if (daysOf.get(fact.businessId)?.has(fact.day) !== true) continue;
    const row = rowOf(fact.metric, fact.currency);
    row.byLocation.set(fact.businessId, (row.byLocation.get(fact.businessId) ?? 0) + fact.value);
  }
  return [...rows.values()]
    .map((row) => {
      const byLocation = [...row.byLocation]
        .map(([businessId, value]) => ({ businessId, value }))
        .toSorted((a, b) => b.value - a.value || a.businessId.localeCompare(b.businessId));
      const attributed = byLocation.reduce((sum, entry) => sum + entry.value, 0);
      return {
        metric: row.metric,
        currency: row.currency,
        total: row.total,
        byLocation,
        unattributed: row.total - attributed,
      };
    })
    .toSorted((a, b) => a.metric.localeCompare(b.metric) || a.currency.localeCompare(b.currency));
}

/** A group's figure for one metric row: the sum of its members'. */
export function groupValue(
  byLocation: readonly { readonly businessId: string; readonly value: number }[],
  businessIds: readonly string[],
): number {
  const members = new Set(businessIds);
  return byLocation.reduce(
    (sum, entry) => (members.has(entry.businessId) ? sum + entry.value : sum),
    0,
  );
}
