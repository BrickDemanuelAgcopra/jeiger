/**
 * An organization's results by location (TASK-337 · `ADS-5`): the read.
 *
 * The arithmetic is a contracts function with its own tests; the membership
 * SQL runs against PostgreSQL in `organization-location-days.integration.test.ts`.
 */

import { OrganizationLocationResultsSchema } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AnalyticsReadService } from '../../../src/modules/analytics/read/analytics-read.service.js';

const ORG = '10c10c10-0000-4000-8000-000000000001';
const A = '10c10c10-0000-4000-8000-000000000011';
const B = '10c10c10-0000-4000-8000-000000000012';
const GROUP = '10c10c10-0000-4000-8000-000000000021';
const NOW = new Date('2026-12-10T12:00:00Z');
const RANGE = { from: '2026-12-01', to: '2026-12-02' };
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function reader(port: unknown) {
  const store = {
    facts: vi.fn(async (query: { subjectType: string; metrics: string[] }) =>
      query.subjectType !== 'organization'
        ? []
        : query.metrics.slice(0, 1).map((metric) => ({
            metric,
            bucketStart: day('2026-12-01'),
            subjectId: ORG,
            dimKey: null,
            dimValue: null,
            currency: null,
            value: 45,
          })),
    ),
    factsOfSubjects: vi.fn(async (query: { subjectIds: string[]; metrics: string[] }) => {
      const metric = query.metrics[0] ?? 'none';
      const row = (subjectId: string, iso: string, value: number) => ({
        metric,
        bucketStart: day(iso),
        subjectId,
        dimKey: null,
        dimValue: null,
        currency: null,
        value,
      });
      // B's second day is after it left: read, and not counted.
      return [row(A, '2026-12-01', 15), row(B, '2026-12-01', 30), row(B, '2026-12-02', 999)].filter(
        (fact) => query.subjectIds.includes(fact.subjectId),
      );
    }),
  };
  const config = { get: async () => 366 };
  return {
    service: new AnalyticsReadService(store as never, config as never, port as never),
    store,
  };
}

const PORT = {
  locationDaysOf: async () => [
    { businessId: B, name: 'Uptown', days: ['2026-12-01'] },
    { businessId: A, name: 'Airport', days: ['2026-12-01', '2026-12-02'] },
  ],
  locationGroupsOf: async () => [{ id: GROUP, name: 'North', businessIds: [A, ORG] }],
};

describe('results by location', () => {
  it('sum to the organization’s total, and name each location', async () => {
    const { service, store } = reader(PORT);
    const results = await service.byLocation(ORG, RANGE, NOW);
    expect(OrganizationLocationResultsSchema.safeParse(results).success).toBe(true);
    expect(results.locations.map((location) => location.name)).toEqual(['Airport', 'Uptown']);

    const [row] = results.metrics;
    expect(row).toMatchObject({ total: 45, unattributed: 0 });
    expect(row?.byLocation).toEqual([
      { businessId: B, value: 30 },
      { businessId: A, value: 15 },
    ]);
    // The locations' facts are read in one query, for exactly the listings that were locations.
    expect(store.factsOfSubjects).toHaveBeenCalledTimes(1);
    expect(store.factsOfSubjects.mock.calls[0]?.[0].subjectIds).toEqual([B, A]);
  });

  it('keeps only a group’s members that were locations in the range', async () => {
    const results = await reader(PORT).service.byLocation(ORG, RANGE, NOW);
    expect(results.groups).toEqual([{ id: GROUP, name: 'North', businessIds: [A] }]);
  });

  it('breaks nothing down without the organization port, and still adds up', async () => {
    const results = await reader(undefined).service.byLocation(ORG, RANGE, NOW);
    expect(results.locations).toEqual([]);
    expect(results.metrics[0]).toMatchObject({ total: 45, byLocation: [], unattributed: 45 });
  });

  it('asks only for metrics that are sums of a listing’s own', async () => {
    const { service, store } = reader(PORT);
    await service.byLocation(ORG, RANGE, NOW);
    const asked = store.facts.mock.calls[0]?.[0].metrics ?? [];
    expect(asked.length).toBeGreaterThan(0);
    expect(store.factsOfSubjects.mock.calls[0]?.[0].metrics).toEqual(asked);
  });
});
