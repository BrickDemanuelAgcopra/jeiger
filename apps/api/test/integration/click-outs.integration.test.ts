/**
 * Tracked click-outs against PostgreSQL (TASK-339 · `MON-6`).
 *
 * TASK-339's acceptance, "a click-out is recorded once": the unique token is
 * what makes it once, so it is tested on the real table, with taps racing.
 * The table refers to nothing, so the schema is its migration alone.
 */

import { AdminClickOutListSchema, ClickOutListSchema } from '@jeiger/contracts';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { OutboundClicks1789020000000 } from '../../src/migrations/1789020000000-OutboundClicks.js';
import { ClickOutService } from '../../src/modules/monetization/click-outs/click-out.service.js';
import { ClickOutStore } from '../../src/modules/monetization/click-outs/click-out.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const id = (n: number) => `10c10c10-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BUSINESS = id(1);
const OTHER = id(2);
const NOW = new Date('2026-12-29T15:30:00Z');

let dataSource: DataSource;
let clicks: ClickOutService;

async function at(businessId: string, kind: string, when: string, token: string): Promise<void> {
  await dataSource.query(
    `INSERT INTO outbound_clicks (business_id, kind, surface, client_token, created_at)
     VALUES ($1, $2, 'web', $3, $4)`,
    [businessId, kind, token, new Date(when)],
  );
}

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const runner = dataSource.createQueryRunner();
  try {
    await new OutboundClicks1789020000000().up(runner);
  } finally {
    await runner.release();
  }
  clicks = new ClickOutService(new ClickOutStore(dataSource));
});

beforeEach(async () => {
  await dataSource.query('TRUNCATE outbound_clicks');
});

afterAll(async () => {
  await dataSource.destroy();
});

describe('recording a click-out', () => {
  it('writes one row for a token, however many taps race', async () => {
    const write = { kind: 'appointment_booking' as const, surface: 'web' as const, token: id(100) };
    const results = await Promise.all(
      Array.from({ length: 8 }, () => clicks.record(BUSINESS, write)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await clicks.record(BUSINESS, write)).toBe(false);
    const rows = (await dataSource.query(`SELECT count(*)::int AS n FROM outbound_clicks`)) as {
      n: number;
    }[];
    expect(rows[0]?.n).toBe(1);
  });

  it('keeps the listing, the kind and the surface, and no column for a person', async () => {
    await clicks.record(BUSINESS, { kind: 'venue_booking', surface: 'phone', token: id(101) });
    const columns = (await dataSource.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'outbound_clicks'
        ORDER BY column_name`,
    )) as { column_name: string }[];
    expect(columns.map((column) => column.column_name)).toEqual([
      'business_id',
      'client_token',
      'created_at',
      'id',
      'kind',
      'surface',
    ]);
  });

  it('refuses a kind or a surface outside the catalogue', async () => {
    await expect(at(BUSINESS, 'order', '2026-12-29T10:00:00Z', id(102))).rejects.toThrow(
      /outbound_clicks_kind_check/u,
    );
    await expect(
      dataSource.query(
        `INSERT INTO outbound_clicks (business_id, kind, surface, client_token)
         VALUES ($1, 'venue_booking', 'kiosk', $2)`,
        [BUSINESS, id(103)],
      ),
    ).rejects.toThrow(/outbound_clicks_surface_check/u);
  });
});

describe('a summary', () => {
  beforeEach(async () => {
    await at(BUSINESS, 'appointment_booking', '2026-12-29T01:00:00Z', id(201));
    await at(BUSINESS, 'appointment_booking', '2026-12-28T23:30:00Z', id(202));
    await at(BUSINESS, 'venue_booking', '2026-12-23T00:00:00Z', id(203));
    // The day before a seven-day range begins.
    await at(BUSINESS, 'venue_booking', '2026-12-22T23:59:59Z', id(204));
    await at(OTHER, 'appointment_booking', '2026-12-29T02:00:00Z', id(205));
  });

  it('counts one listing’s clicks by kind and by UTC day, inside the range', async () => {
    expect(await clicks.summary(BUSINESS, 7, NOW)).toEqual({
      from: '2026-12-23',
      to: '2026-12-29',
      kinds: [
        { kind: 'appointment_booking', clicks: 2 },
        { kind: 'venue_booking', clicks: 1 },
      ],
      days: [
        { date: '2026-12-23', clicks: 1 },
        { date: '2026-12-28', clicks: 1 },
        { date: '2026-12-29', clicks: 1 },
      ],
      total: 3,
    });
  });

  it('counts every listing for the platform, and nothing for a listing with none', async () => {
    expect((await clicks.summary(null, 7, NOW)).total).toBe(4);
    expect(await clicks.summary(id(9), 7, NOW)).toMatchObject({ kinds: [], days: [], total: 0 });
    expect((await clicks.summary(BUSINESS, 30, NOW)).total).toBe(4);
  });
});

describe('a list', () => {
  beforeEach(async () => {
    await at(BUSINESS, 'appointment_booking', '2026-12-29T01:00:00Z', id(301));
    await at(BUSINESS, 'venue_booking', '2026-12-28T23:30:00Z', id(302));
    await at(BUSINESS, 'venue_booking', '2026-12-20T00:00:00Z', id(303));
    await at(OTHER, 'appointment_booking', '2026-12-29T02:00:00Z', id(304));
  });

  it('answers one listing’s clicks newest first, with the count of all of them', async () => {
    const list = ClickOutListSchema.parse(await clicks.list(BUSINESS, 2));
    expect(list.total).toBe(3);
    expect(list.items.map((item) => [item.kind, item.surface, item.createdAt])).toEqual([
      ['appointment_booking', 'web', '2026-12-29T01:00:00.000Z'],
      ['venue_booking', 'web', '2026-12-28T23:30:00.000Z'],
    ]);
    // A row is a link, a surface and an instant: no listing, no token, nobody.
    expect(Object.keys(list.items[0] ?? {}).toSorted()).toEqual([
      'createdAt',
      'id',
      'kind',
      'surface',
    ]);
    expect(await clicks.list(id(9), 50)).toEqual({ items: [], total: 0 });
  });

  it('answers every listing’s for an administrator, each row naming its listing', async () => {
    const all = AdminClickOutListSchema.parse(await clicks.adminList(null, 50));
    expect(all.total).toBe(4);
    expect(all.items.map((item) => item.businessId)).toEqual([OTHER, BUSINESS, BUSINESS, BUSINESS]);
    const one = await clicks.adminList(OTHER, 50);
    expect(one.total).toBe(1);
    expect(one.items.map((item) => item.businessId)).toEqual([OTHER]);
  });
});
