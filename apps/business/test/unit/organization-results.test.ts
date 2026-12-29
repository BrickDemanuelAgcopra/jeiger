/**
 * The "by location" table (TASK-337 · `ADS-5`).
 */

import type { OrganizationLocationResults } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { chosenMetric, groupRows, locationRows, metricChoiceOf } from '@/lib/organization-results';

const A = '10c10c10-0000-4000-8000-000000000011';
const B = '10c10c10-0000-4000-8000-000000000012';
const C = '10c10c10-0000-4000-8000-000000000013';
const G = '10c10c10-0000-4000-8000-000000000021';

const RESULTS: OrganizationLocationResults = {
  from: '2026-12-01',
  to: '2026-12-07',
  locations: [
    { businessId: A, name: 'Airport' },
    { businessId: B, name: 'Uptown' },
    { businessId: C, name: null },
  ],
  groups: [{ id: G, name: 'North', businessIds: [A, C] }],
  metrics: [
    {
      key: 'page.views',
      label: 'Page views',
      unit: 'count',
      currency: null,
      total: 100,
      byLocation: [
        { businessId: B, value: 60 },
        { businessId: A, value: 30 },
      ],
      unattributed: 10,
    },
    {
      key: 'sales',
      label: 'Sales',
      unit: 'minor',
      currency: 'USD',
      total: 0,
      byLocation: [],
      unattributed: 0,
    },
  ],
};

describe('the metric shown', () => {
  it('is the one the address names, or the first', () => {
    expect(chosenMetric(RESULTS, 'sales|USD')?.key).toBe('sales');
    expect(chosenMetric(RESULTS, undefined)?.key).toBe('page.views');
    expect(chosenMetric(RESULTS, 'no.such')?.key).toBe('page.views');
    expect(chosenMetric({ ...RESULTS, metrics: [] }, undefined)).toBeNull();
    expect(RESULTS.metrics.map((metric) => metricChoiceOf(metric))).toEqual([
      'page.views',
      'sales|USD',
    ]);
  });
});

describe('the rows', () => {
  it('are every location, largest first, then what no location accounts for — and add up', () => {
    const metric = RESULTS.metrics[0]!;
    const rows = locationRows(RESULTS, metric);
    expect(rows.map((row) => [row.kind, row.name, row.value])).toEqual([
      ['location', 'Uptown', 60],
      ['location', 'Airport', 30],
      ['location', null, 0],
      ['unattributed', null, 10],
    ]);
    expect(rows.reduce((sum, row) => sum + row.value, 0)).toBe(metric.total);
    expect(rows[0]?.share).toBe(0.6);
  });

  it('have no unattributed row when the locations account for everything, and no share of zero', () => {
    const rows = locationRows(RESULTS, RESULTS.metrics[1]!);
    expect(rows.every((row) => row.kind === 'location' && row.share === null)).toBe(true);
    expect(rows).toHaveLength(3);
  });

  it('give a group the sum of its members', () => {
    expect(groupRows(RESULTS, RESULTS.metrics[0]!)).toEqual([
      { id: G, name: 'North', locations: 2, value: 30 },
    ]);
  });
});
