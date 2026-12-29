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

/* ------------------------------------------------- the CSV export's breakdown */

/**
 * The columns an organization's analytics CSV gains for the breakdown, after
 * the six every analytics CSV has. Appended, never inserted: a reader that
 * takes the first six columns by position reads what it always read.
 */
export const ORGANIZATION_BREAKDOWN_CSV_COLUMNS = [
  'breakdown',
  'breakdown_id',
  'breakdown_name',
] as const;

/** What a breakdown row is about. A daily row of the organization itself leaves the cell empty. */
export const ORGANIZATION_BREAKDOWN_KINDS = [
  'location',
  'unattributed',
  'location_group',
  'total',
] as const;
export type OrganizationBreakdownKind = (typeof ORGANIZATION_BREAKDOWN_KINDS)[number];

/** The name of the row for what no location accounts for, as the page words it. */
export const UNATTRIBUTED_LOCATION_NAME = 'Not attributed to a location';

/**
 * One metric's figure for every location of the range, a zero included
 * ("nothing here" is a result too), largest first. The analytics page and the
 * CSV export both draw from this, so the screen and the file cannot differ.
 */
export function organizationLocationValues(
  results: OrganizationLocationResults,
  metric: OrganizationLocationResults['metrics'][number],
): { businessId: string; name: string | null; value: number }[] {
  const names = new Map(results.locations.map((location) => [location.businessId, location.name]));
  const values = new Map(metric.byLocation.map((entry) => [entry.businessId, entry.value]));
  return [...new Set([...names.keys(), ...values.keys()])]
    .map((businessId) => ({
      businessId,
      name: names.get(businessId) ?? null,
      value: values.get(businessId) ?? 0,
    }))
    .toSorted(
      (a, b) =>
        b.value - a.value ||
        (a.name ?? '').localeCompare(b.name ?? '') ||
        a.businessId.localeCompare(b.businessId),
    );
}

export type OrganizationBreakdownCsvRow = readonly [
  date: string,
  metric: string,
  label: string,
  unit: string,
  currency: string | null,
  value: number,
  breakdown: OrganizationBreakdownKind,
  breakdownId: string | null,
  breakdownName: string | null,
];

/**
 * The "By location" and "By location group" tables of the analytics page, as
 * rows for the CSV export — every metric, where the page shows one at a time.
 *
 * The page's rules, restated here so the file and the screen cannot differ:
 *
 * - every location of the range has a row for every metric, a zero included;
 * - "Not attributed to a location" appears **only** when the locations do not
 *   account for the whole total, so `Σ location + unattributed = total`;
 * - a group's figure is the sum of its members', and groups need not add up;
 * - nothing at all when the range had no location (the page says so instead).
 *
 * A row is a total over the range, not a day, so its `date` cell is empty.
 */
export function organizationBreakdownCsvRows(
  results: OrganizationLocationResults,
): OrganizationBreakdownCsvRow[] {
  if (results.locations.length === 0) return [];
  const rows: OrganizationBreakdownCsvRow[] = [];
  for (const metric of results.metrics) {
    const row = (
      value: number,
      kind: OrganizationBreakdownKind,
      id: string | null,
      name: string | null,
    ): OrganizationBreakdownCsvRow => [
      '',
      metric.key,
      metric.label,
      metric.unit,
      metric.currency,
      value,
      kind,
      id,
      name,
    ];
    for (const location of organizationLocationValues(results, metric)) {
      rows.push(row(location.value, 'location', location.businessId, location.name));
    }
    if (metric.unattributed !== 0) {
      rows.push(row(metric.unattributed, 'unattributed', null, UNATTRIBUTED_LOCATION_NAME));
    }
    rows.push(row(metric.total, 'total', null, null));
    const groups = results.groups
      .map((group) => ({
        id: group.id,
        name: group.name,
        value: groupValue(metric.byLocation, group.businessIds),
      }))
      .toSorted(
        (a, b) => b.value - a.value || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
      );
    for (const group of groups) rows.push(row(group.value, 'location_group', group.id, group.name));
  }
  return rows;
}
