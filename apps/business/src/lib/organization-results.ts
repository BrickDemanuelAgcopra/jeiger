/**
 * The "by location" table on an organization's analytics page (TASK-337 · `ADS-5`).
 *
 * One metric at a time. Pure: which metric is shown, and its rows — each
 * location, then what no location accounts for (only when there is any), so
 * the rows visibly add up to the total under them.
 */

import { groupValue, type OrganizationLocationResults } from '@jeiger/contracts';

type Metric = OrganizationLocationResults['metrics'][number];

export const METRIC_PARAM = 'metric';

/** `key`, or `key|currency` for money, so two currencies of one metric are two choices. */
export function metricChoiceOf(metric: Pick<Metric, 'key' | 'currency'>): string {
  return metric.currency === null ? metric.key : `${metric.key}|${metric.currency}`;
}

/** The metric the address names, or the first one; `null` when there is nothing to show. */
export function chosenMetric(
  results: OrganizationLocationResults,
  raw: string | string[] | undefined,
): Metric | null {
  const wanted = typeof raw === 'string' ? raw : undefined;
  return (
    results.metrics.find((metric) => metricChoiceOf(metric) === wanted) ??
    results.metrics[0] ??
    null
  );
}

export interface LocationResultRow {
  readonly id: string;
  /** `null` for a listing that is gone, and for the unattributed row. */
  readonly name: string | null;
  readonly kind: 'location' | 'unattributed';
  readonly value: number;
  /** Of the total, 0–1; `null` when the total is zero. */
  readonly share: number | null;
}

export function locationRows(
  results: OrganizationLocationResults,
  metric: Metric,
): LocationResultRow[] {
  const names = new Map(results.locations.map((location) => [location.businessId, location.name]));
  const values = new Map(metric.byLocation.map((entry) => [entry.businessId, entry.value]));
  const share = (value: number): number | null =>
    metric.total === 0 ? null : value / metric.total;
  // Every location of the range has a row, a zero included: "nothing here" is a result too.
  const rows: LocationResultRow[] = [...new Set([...names.keys(), ...values.keys()])]
    .map((businessId) => {
      const value = values.get(businessId) ?? 0;
      return {
        id: businessId,
        name: names.get(businessId) ?? null,
        kind: 'location' as const,
        value,
        share: share(value),
      };
    })
    .toSorted((a, b) => b.value - a.value || (a.name ?? '').localeCompare(b.name ?? ''));
  if (metric.unattributed !== 0) {
    rows.push({
      id: 'unattributed',
      name: null,
      kind: 'unattributed',
      value: metric.unattributed,
      share: share(metric.unattributed),
    });
  }
  return rows;
}

export function groupRows(
  results: OrganizationLocationResults,
  metric: Metric,
): { id: string; name: string; locations: number; value: number }[] {
  return results.groups
    .map((group) => ({
      id: group.id,
      name: group.name,
      locations: group.businessIds.length,
      value: groupValue(metric.byLocation, group.businessIds),
    }))
    .toSorted((a, b) => b.value - a.value || a.name.localeCompare(b.name));
}
