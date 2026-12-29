/**
 * Inbox automation's store against PostgreSQL (TASK-332 · `INB-2`).
 *
 * The service's unit tests use a fake store that keeps these promises; this is
 * where the real statements keep them:
 *
 * - recording a message answers the thread **as it was before**, and never
 *   moves a clock backwards or forgets an opt-out;
 * - an automatic line is claimed by exactly one of several racing callers;
 * - a sequence is scheduled once however often its event is delivered;
 * - only a `pending` follow-up moves, and a stopped one says why;
 * - a booking is remembered on the thread, never moved backwards, and stops
 *   the sequences that began before it.
 *
 * The four tables refer to nothing else, so the schema is their two migrations alone.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { InboxAutomation1789019700000 } from '../../src/migrations/1789019700000-InboxAutomation.js';
import { InboxAutomationBookings1789020250000 } from '../../src/migrations/1789020250000-InboxAutomationBookings.js';
import { InboxAutomationStore } from '../../src/modules/social/inbox/automation/inbox-automation.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const THREAD = '22222222-2222-4222-8222-222222222222';
const STAFF = '44444444-4444-4444-8444-444444444444';
const T0 = new Date('2026-12-10T10:00:00.000Z');
const hours = (n: number): Date => new Date(T0.getTime() + n * 3_600_000);

let dataSource: DataSource;
let store: InboxAutomationStore;

const wrote = (side: 'customer' | 'business', at: Date, optOut = false) =>
  store.recordMessage({ conversationId: THREAD, businessId: BUSINESS, side, at, optOut });

const step = (index: number, anchorAt: Date, afterHours: number) => ({
  conversationId: THREAD,
  businessId: BUSINESS,
  step: index,
  body: `Step ${String(index)}`,
  anchorAt,
  dueAt: new Date(anchorAt.getTime() + afterHours * 3_600_000),
});

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const runner = dataSource.createQueryRunner();
  try {
    await new InboxAutomation1789019700000().up(runner);
    await new InboxAutomationBookings1789020250000().up(runner);
  } finally {
    await runner.release();
  }
  store = new InboxAutomationStore(dataSource);
});

beforeEach(async () => {
  await dataSource.query(
    'TRUNCATE inbox_automation, inbox_saved_replies, inbox_thread_activity, inbox_follow_ups',
  );
});

afterAll(async () => {
  await dataSource.destroy();
});

describe('what a thread has been told', () => {
  it('answers the thread as it was before the message, and keeps its clocks forward', async () => {
    expect(await wrote('customer', hours(2))).toBeNull();

    const second = await wrote('business', hours(3));
    expect(second?.customerLastAt?.toISOString()).toBe(hours(2).toISOString());
    expect(second?.businessLastAt).toBeNull();

    // An older event delivered late moves nothing back.
    await wrote('customer', hours(1));
    const now = await store.activityOf(THREAD);
    expect(now?.customerLastAt?.toISOString()).toBe(hours(2).toISOString());
    expect(now?.businessLastAt?.toISOString()).toBe(hours(3).toISOString());
  });

  it('remembers an opt-out whatever is written afterwards', async () => {
    await wrote('customer', hours(1), true);
    await wrote('customer', hours(2));
    await wrote('business', hours(3));
    expect((await store.activityOf(THREAD))?.optedOutAt?.toISOString()).toBe(
      hours(1).toISOString(),
    );
  });

  it('lets one of several racing callers write a line, and the away line again after a return', async () => {
    await wrote('customer', T0);
    const claims = await Promise.all(
      Array.from({ length: 8 }, () => store.claimLine(THREAD, 'instant', T0, null)),
    );
    expect(claims.filter(Boolean)).toHaveLength(1);

    expect(await store.claimLine(THREAD, 'away', hours(1), null)).toBe(true);
    expect(await store.claimLine(THREAD, 'away', hours(2), null)).toBe(false);
    // The business came back after that line: the next away period may say it again.
    expect(await store.claimLine(THREAD, 'away', hours(4), hours(3))).toBe(true);
    expect(await store.claimLine(THREAD, 'away', hours(5), hours(3))).toBe(false);
    // A thread nothing was recorded for has nothing to claim.
    expect(await store.claimLine('99999999-9999-4999-8999-999999999999', 'instant', T0, null)).toBe(
      false,
    );
  });
});

describe('follow-ups', () => {
  it('are scheduled once however often the event is delivered', async () => {
    const rows = [step(0, T0, 24), step(1, T0, 72)];
    await Promise.all([store.scheduleFollowUps(rows), store.scheduleFollowUps(rows)]);
    await store.scheduleFollowUps(rows);

    expect(await store.due(hours(23), 50)).toEqual([]);
    expect((await store.due(hours(100), 50)).map((row) => row.step)).toEqual([0, 1]);
    expect((await store.due(hours(100), 1)).map((row) => row.step)).toEqual([0]);
  });

  it('are settled by one caller, and a stopped one says why', async () => {
    await store.scheduleFollowUps([step(0, T0, 24), step(1, T0, 72)]);
    const [first, second] = await store.due(hours(100), 50);

    const sends = await Promise.all(
      Array.from({ length: 6 }, () => store.settleFollowUp(first?.id ?? '', 'sent')),
    );
    expect(sends.filter(Boolean)).toHaveLength(1);
    expect(await store.settleFollowUp(second?.id ?? '', 'thread_closed')).toBe(true);
    expect(await store.settleFollowUp(second?.id ?? '', 'sent')).toBe(false);

    expect(
      await dataSource.query(
        `SELECT step, status, stop_reason FROM inbox_follow_ups ORDER BY step`,
      ),
    ).toEqual([
      { step: 0, status: 'sent', stop_reason: null },
      { step: 1, status: 'stopped', stop_reason: 'thread_closed' },
    ]);
    expect(await store.due(hours(100), 50)).toEqual([]);
  });

  it('stop together on a reply, and only the older sequence when the business writes again', async () => {
    await store.scheduleFollowUps([step(0, T0, 24), step(0, hours(10), 24)]);
    await store.stopPending(THREAD, 'business_wrote_again', hours(10));
    expect(
      await dataSource.query(`SELECT status, stop_reason FROM inbox_follow_ups ORDER BY anchor_at`),
    ).toEqual([
      { status: 'stopped', stop_reason: 'business_wrote_again' },
      { status: 'pending', stop_reason: null },
    ]);

    await store.stopPending(THREAD, 'customer_replied');
    expect(await store.due(hours(500), 50)).toEqual([]);
  });

  it('remember a booking on the thread and stop the sequences that began before it', async () => {
    await wrote('business', T0);
    await store.scheduleFollowUps([step(0, T0, 24), step(0, hours(10), 24)]);

    await store.recordBooking([THREAD], hours(5));
    // An older booking heard late moves nothing back; an unknown thread is no row.
    await store.recordBooking([THREAD, '99999999-9999-4999-8999-999999999999'], hours(2));
    await store.recordBooking([], hours(9));
    expect((await store.activityOf(THREAD))?.customerBookedAt?.toISOString()).toBe(
      hours(5).toISOString(),
    );
    expect(await dataSource.query(`SELECT count(*)::int AS n FROM inbox_thread_activity`)).toEqual([
      { n: 1 },
    ]);

    await store.stopPending(THREAD, 'customer_booked', hours(5));
    expect(
      await dataSource.query(`SELECT status, stop_reason FROM inbox_follow_ups ORDER BY anchor_at`),
    ).toEqual([
      { status: 'stopped', stop_reason: 'customer_booked' },
      { status: 'pending', stop_reason: null },
    ]);
  });

  it('refuses a status or a reason outside the catalogue', async () => {
    await store.scheduleFollowUps([step(0, T0, 24)]);
    await expect(
      dataSource.query(`UPDATE inbox_follow_ups SET status = 'stopped', stop_reason = 'bored'`),
    ).rejects.toThrow(/inbox_follow_ups_stop_check/u);
    await expect(
      dataSource.query(`UPDATE inbox_follow_ups SET status = 'stopped'`),
    ).rejects.toThrow(/inbox_follow_ups_reason_check/u);
  });
});

describe('settings and saved replies', () => {
  it('reads nothing saved as everything off, and a saved document back as written', async () => {
    expect((await store.settingsOf(BUSINESS)).followUps).toEqual([]);
    const settings = {
      instantReply: { enabled: true, body: 'Thanks.' },
      away: { enabled: false, body: '', until: null },
      followUps: [{ afterHours: 24, body: 'Still interested?' }],
    };
    await store.saveSettings(BUSINESS, settings, STAFF);
    await store.saveSettings(BUSINESS, settings, STAFF);
    expect(await store.settingsOf(BUSINESS)).toEqual(settings);
  });

  it('keeps replies per business, by title, and answers a miss as a miss', async () => {
    const parking = await store.insertReply(BUSINESS, { title: 'parking', body: 'Behind.' }, STAFF);
    await store.insertReply(BUSINESS, { title: 'Hours', body: 'Nine to five.' }, STAFF);
    expect((await store.listReplies(BUSINESS)).map((row) => row.title)).toEqual([
      'Hours',
      'parking',
    ]);
    expect(await store.countReplies(BUSINESS)).toBe(2);

    const other = '55555555-5555-4555-8555-555555555555';
    expect(await store.updateReply(other, parking.id, { title: 'x', body: 'y' })).toBeNull();
    expect(await store.deleteReply(other, parking.id)).toBe(false);
    expect(
      (await store.updateReply(BUSINESS, parking.id, { title: 'Parking', body: 'In front.' }))
        ?.body,
    ).toBe('In front.');
    expect(await store.deleteReply(BUSINESS, parking.id)).toBe(true);
    expect(await store.countReplies(BUSINESS)).toBe(1);
  });
});
