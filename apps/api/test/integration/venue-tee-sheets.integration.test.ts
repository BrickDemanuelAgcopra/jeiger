/**
 * Golf tee sheets against a real PostgreSQL — TASK-243j/k/l (`RST-7`; ADR-181 §3).
 *
 * The unit specs read the sheet through a fake; this proves what only the
 * table can: `TeeSheetsService` writes and reads the turn (`turn_min`) and the
 * two-tee switch (`crossover`) through its own SQL, a sheet saved without them
 * reads as one nine with no crossover, and the migrations' CHECKs refuse a
 * crossover with no turn and a turn out of range. TASK-243l: an accepted
 * shotgun outing's block is written once per booking, closes its window like
 * any block, and is removed by the booking alone.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { VenueTeeSheet } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { TeeSheetsService } from '../../src/modules/business/venue/tee-sheets.service.js';
import { applyFullSchema } from './support/full-schema.js';

const BUSINESS = 'dddddddd-0000-4000-8000-0000000243aa';
const COUNTRY = 'dddddddd-0000-4000-8000-0000000243ab';
const GOLF = 'dddddddd-0000-4000-8000-0000000243ac';
const ACTOR = 'aaaaaaaa-0000-4000-8000-0000000243ad';
const OUTING = 'bbbbbbbb-0000-4000-8000-0000000243ae';

const SHEET: VenueTeeSheet = {
  firstTee: '07:00',
  lastTee: '16:00',
  intervalMin: 10,
  days: [1, 2, 3, 4, 5],
  playersPerTeeTime: 4,
  minPlayers: 1,
  pairing: 'open',
  products: [{ holes: 18, pricePerPlayerMinor: 6000 }],
};

/** The SQLSTATE a statement failed with, or undefined when it succeeded. */
async function sqlstate(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return (
      (error as { code?: string; driverError?: { code?: string } }).driverError?.code ??
      (error as { code?: string }).code
    );
  }
}

describe('tee sheets: the turn and two-tee starts (TASK-243j/k)', () => {
  let dataSource: DataSource;
  let sheets: TeeSheetsService;

  beforeAll(async () => {
    await applyFullSchema();
    dataSource = new DataSource(
      dataSourceOptionsFrom({
        DATABASE_URL: process.env['DATABASE_URL'] ?? '',
        DATABASE_POOL_MAX: 2,
        OTEL_SERVICE_NAME: 'jeiger-api-integration',
      }),
    );
    await dataSource.initialize();
    sheets = new TeeSheetsService(
      dataSource,
      {
        findById: async () => ({
          id: BUSINESS,
          status: 'published',
          venuePricing: { currency: 'GBP' },
        }),
      } as never,
      { get: async () => ({ name: 'Golf course', bookingModel: 'places' }) } as never,
      { timezoneOf: async () => 'UTC' } as never,
      { isOn: async () => true } as never,
    );
  }, 240_000);

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.query('DELETE FROM businesses WHERE id = $1', [BUSINESS]);
      await dataSource.query('DELETE FROM locations WHERE id = $1', [COUNTRY]);
      await dataSource.destroy();
    }
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM businesses WHERE id = $1', [BUSINESS]);
    await dataSource.query('DELETE FROM locations WHERE id = $1', [COUNTRY]);
    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code)
       VALUES ($1, 'country', 'Tee Sheet Land', 'tee-sheet-land-243', 'ZZ')`,
      [COUNTRY],
    );
    await dataSource.query(
      `INSERT INTO businesses (id, slug, name, status, location_id)
       VALUES ($1, 'fairway-243', 'Fairway 243', 'published', $2)`,
      [BUSINESS, COUNTRY],
    );
    await dataSource.query(
      `INSERT INTO business_venue_types (business_id, venue_type_id, units) VALUES ($1, $2, 1)`,
      [BUSINESS, GOLF],
    );
  });

  it('writes and reads the turn and the two-tee switch', async () => {
    const saved = await sheets.put(
      BUSINESS,
      GOLF,
      { ...SHEET, turnMin: 130, crossover: true },
      ACTOR,
    );
    expect(saved.sheet).toMatchObject({ turnMin: 130, crossover: true });
    const offer = await sheets.sheetFor(BUSINESS, GOLF);
    expect(offer?.sheet).toMatchObject({ turnMin: 130, crossover: true });

    const plain = await sheets.put(BUSINESS, GOLF, SHEET, ACTOR);
    expect(plain.sheet).toMatchObject({ turnMin: null, crossover: false });
  });

  it('refuses a crossover with no turn, and a turn out of range', async () => {
    await sheets.put(BUSINESS, GOLF, { ...SHEET, turnMin: 130 }, ACTOR);
    expect(
      await sqlstate(() =>
        dataSource.query(
          `UPDATE venue_tee_sheets SET crossover = true, turn_min = NULL WHERE business_id = $1`,
          [BUSINESS],
        ),
      ),
    ).toBe('23514');
    expect(
      await sqlstate(() =>
        dataSource.query(`UPDATE venue_tee_sheets SET turn_min = 20 WHERE business_id = $1`, [
          BUSINESS,
        ]),
      ),
    ).toBe('23514');
  });

  it('writes a shotgun block once per booking and removes it by the booking (TASK-243l)', async () => {
    await sheets.put(BUSINESS, GOLF, { ...SHEET, turnMin: 130 }, ACTOR);
    const startsAt = new Date('2027-03-02T08:00:00.000Z');
    const endsAt = new Date('2027-03-02T12:20:00.000Z');
    const shotgun = {
      businessId: BUSINESS,
      venueTypeId: GOLF,
      bookingId: OUTING,
      startsAt,
      endsAt,
      note: 'Shotgun outing: 10 groups, 18 holes.',
      actorId: ACTOR,
    };
    await sheets.addShotgunBlock(shotgun);
    await sheets.addShotgunBlock(shotgun);
    const blocks = await sheets.blocksBetween(
      BUSINESS,
      GOLF,
      new Date('2027-03-02T00:00:00.000Z'),
      new Date('2027-03-03T00:00:00.000Z'),
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      reason: 'shotgun',
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
    });

    await sheets.removeShotgunBlock(OUTING);
    expect(await sheets.blocksBetween(BUSINESS, GOLF, startsAt, endsAt)).toHaveLength(0);
  });
});
