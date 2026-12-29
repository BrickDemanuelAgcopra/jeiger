/**
 * Which listings were an organization's locations on each day (TASK-337 ·
 * `ADS-5`), against PostgreSQL with every migration applied.
 *
 * Per-location results add up to the organization's total only if this answers
 * each day exactly as `organizationsOfBusinessesDuring` does for that day —
 * the rule the organization's own facts were derived by. So the test asks both
 * and compares them, day by day, over listings that joined, left, and moved
 * from one organization to another mid-range.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { OrganizationStore } from '../../src/modules/business/organizations/organization.store.js';
import { applyFullSchema } from './support/full-schema.js';

const id = (n: number) => `10c10c10-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STAYS = id(11);
const LEAVES = id(12);
const JOINS = id(13);
const MOVES = id(14);
const DAYS = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
const at = (iso: string) => new Date(`${iso}Z`);

let dataSource: DataSource;
let store: OrganizationStore;
let brand: string;
let other: string;

async function location(
  organizationId: string,
  businessId: string,
  joined: string,
  ended: string | null,
): Promise<void> {
  await dataSource.query(
    `INSERT INTO organization_locations (organization_id, business_id, status, joined_at, ended_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      organizationId,
      businessId,
      ended === null ? 'active' : 'left',
      at(joined),
      ended === null ? null : at(ended),
    ],
  );
}

beforeAll(async () => {
  await applyFullSchema();
  dataSource = new DataSource(
    dataSourceOptionsFrom({
      DATABASE_URL: process.env['DATABASE_URL'] ?? '',
      // One connection, so the session's time zone below is the one every query runs in.
      DATABASE_POOL_MAX: 1,
      OTEL_SERVICE_NAME: 'jeiger-api-integration',
    }),
  );
  await dataSource.initialize();
  // A session in another zone must not move a UTC day.
  await dataSource.query(`SET TIME ZONE 'America/Los_Angeles'`);
  store = new OrganizationStore(dataSource);

  const made = (await dataSource.query(
    `INSERT INTO business_organizations (name) VALUES ('Brand'), ('Other') RETURNING id`,
  )) as { id: string }[];
  brand = made[0]?.id ?? '';
  other = made[1]?.id ?? '';

  await location(brand, STAYS, '2026-11-01T00:00:00', null);
  // Left at noon on the 2nd: a location on the 1st and the 2nd, not after.
  await location(brand, LEAVES, '2026-11-01T00:00:00', '2026-12-02T12:00:00');
  // Joined at noon on the 3rd: a location from the 3rd.
  await location(brand, JOINS, '2026-12-03T12:00:00', null);
  // Moved to the other organization on the 3rd: the later row wins that day.
  await location(brand, MOVES, '2026-11-01T00:00:00', '2026-12-03T06:00:00');
  await location(other, MOVES, '2026-12-03T06:00:00', null);
}, 600_000);

afterAll(async () => {
  await dataSource?.destroy();
});

describe('the days a listing was a location', () => {
  it('follow a listing that stays, leaves, joins and moves', async () => {
    const rows = await store.locationDaysOf(
      brand,
      at('2026-12-01T00:00:00'),
      at('2026-12-05T00:00:00'),
    );
    const daysOf = (businessId: string) =>
      rows.filter((row) => row.businessId === businessId).map((row) => row.day);
    expect(daysOf(STAYS)).toEqual(DAYS);
    expect(daysOf(LEAVES)).toEqual(['2026-12-01', '2026-12-02']);
    expect(daysOf(JOINS)).toEqual(['2026-12-03', '2026-12-04']);
    expect(daysOf(MOVES)).toEqual(['2026-12-01', '2026-12-02']);
  });

  it('agree, day by day, with the rule the organization’s facts are derived by', async () => {
    const rows = await store.locationDaysOf(
      brand,
      at('2026-12-01T00:00:00'),
      at('2026-12-05T00:00:00'),
    );
    const perDay = await Promise.all(
      DAYS.map(async (day) => {
        const from = at(`${day}T00:00:00`);
        const picked = await store.organizationsOfBusinessesDuring(
          from,
          new Date(from.getTime() + 86_400_000),
        );
        return {
          day,
          expected: [...picked]
            .filter(([, organization]) => organization === brand)
            .map(([b]) => b),
        };
      }),
    );
    for (const { day, expected } of perDay) {
      expect(
        rows
          .filter((row) => row.day === day)
          .map((row) => row.businessId)
          .toSorted(),
        day,
      ).toEqual(expected.toSorted());
    }
  });

  it('are nothing outside the range, and nothing for an organization with no locations', async () => {
    const one = await store.locationDaysOf(
      brand,
      at('2026-12-02T00:00:00'),
      at('2026-12-03T00:00:00'),
    );
    expect([...new Set(one.map((row) => row.day))]).toEqual(['2026-12-02']);
    expect(
      await store.locationDaysOf(id(999), at('2026-12-01T00:00:00'), at('2026-12-05T00:00:00')),
    ).toEqual([]);
  });
});
