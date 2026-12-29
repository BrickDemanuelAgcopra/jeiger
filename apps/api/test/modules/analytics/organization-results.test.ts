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
    // The CSV reads the dashboard first; every source counts as measured on no day.
    measuredDays: vi.fn(async () => new Map<string, Set<string>>()),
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

describe('the CSV export of an organization', () => {
  const HEAD =
    '"date","metric","label","unit","currency","value","breakdown","breakdown_id","breakdown_name"';

  it('appends the breakdown columns and rows, leaving the daily rows’ six cells as they were', async () => {
    const csv = await reader(PORT).service.csv('organization', ORG, RANGE, NOW);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe(HEAD);

    const daily = lines.slice(1).filter((line) => line.endsWith(',"","",""'));
    const breakdown = lines.slice(1).filter((line) => !line.endsWith(',"","",""'));
    expect(daily.length).toBeGreaterThan(0);
    // Every daily row comes first, begins with its day, and has nine cells.
    expect(lines.slice(1, 1 + daily.length)).toEqual(daily);
    for (const line of daily) {
      expect(line).toMatch(/^"2026-12-0[12]",/u);
      expect(line.match(/"(?:[^"]|"")*"/gu)).toHaveLength(9);
    }

    // One metric has figures in the fake: both locations, largest first, then its total and group.
    expect(breakdown.some((line) => line.includes(`,"30","location","${B}","Uptown"`))).toBe(true);
    expect(breakdown.some((line) => line.includes(`,"15","location","${A}","Airport"`))).toBe(true);
    expect(breakdown.some((line) => line.includes(',"45","total","",""'))).toBe(true);
    expect(
      breakdown.some((line) => line.includes(`,"15","location_group","${GROUP}","North"`)),
    ).toBe(true);
    // The locations account for the whole total, so nothing is "not attributed".
    expect(csv).not.toContain('Not attributed to a location');
    // A breakdown row is a total over the range: no date.
    for (const line of breakdown) expect(line.startsWith('"",')).toBe(true);
  });

  it('names what no location accounts for, only when there is any', async () => {
    const port = {
      ...PORT,
      // Only the airport is a location, and only on the first day: 45 - 15 is left over.
      locationDaysOf: async () => [{ businessId: A, name: 'Airport', days: ['2026-12-01'] }],
    };
    const csv = await reader(port).service.csv('organization', ORG, RANGE, NOW);
    expect(csv).toContain(',"15","location","' + A + '","Airport"');
    expect(csv).toContain(',"30","unattributed","","Not attributed to a location"');
    expect(csv).toContain(',"45","total","",""');
  });

  it('makes a location name that looks like a formula inert', async () => {
    const port = {
      ...PORT,
      locationDaysOf: async () => [
        { businessId: A, name: '=HYPERLINK("https://x.invalid")', days: ['2026-12-01'] },
      ],
      locationGroupsOf: async () => [{ id: GROUP, name: '+North', businessIds: [A] }],
    };
    const csv = await reader(port).service.csv('organization', ORG, RANGE, NOW);
    expect(csv).toContain(`"'=HYPERLINK(""https://x.invalid"")"`);
    expect(csv).toContain(`"'+North"`);
    expect(csv).not.toContain(',"=HYPERLINK');
  });

  it('keeps the six columns, and adds no row, when the range had no location', async () => {
    const csv = await reader(undefined).service.csv('organization', ORG, RANGE, NOW);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe(HEAD);
    for (const line of lines.slice(1)) expect(line.endsWith(',"","",""')).toBe(true);
  });
});
