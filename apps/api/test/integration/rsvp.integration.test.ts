/**
 * RSVPs against a real PostgreSQL (`RSVP-1`; P48, ADR-056).
 *
 * The unit specs prove the rules over a fake store; this proves what a fake can
 * only imitate:
 *
 * 1. **The last-place race.** Two Yes answers for the one remaining place, run
 *    concurrently through the real `RsvpService.respond` transaction — exactly
 *    one is recorded and the other is refused with `capacity_reached`. Without
 *    `pg_advisory_xact_lock` both transactions would count the same headcount
 *    and both would commit.
 * 2. **The store's SQL**: the headcount (Yes only, `1 + guests`, one account left
 *    out), the counts, first-timers within a group and across standalone events,
 *    the calendar ids, `rsvp_count`, and erasure.
 * 3. **The migration's invariants**: one RSVP per person per event (`23505`),
 *    guests only on a Yes or Maybe, a known status, a window that runs forwards,
 *    a capacity of at least one (`23514`).
 * 4. The migration goes back down, and the four templates it fills are enabled.
 */

import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreateRsvpTables1789003000000 } from '../../src/migrations/1789003000000-CreateRsvpTables.js';
import { RsvpNotifier } from '../../src/modules/rsvp/notifications/rsvp-notifier.service.js';
import { RsvpReminders } from '../../src/modules/rsvp/reminders/rsvp-reminders.service.js';
import { RsvpService } from '../../src/modules/rsvp/responding/rsvp.service.js';
import { RsvpEvents } from '../../src/modules/rsvp/rsvp.events.js';
import { RsvpStore } from '../../src/modules/rsvp/rsvp.store.js';
import {
  actor,
  CONFIG_DEFAULTS,
  facts,
  FakeEventRsvps,
} from '../modules/rsvp/support/rsvp-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const EVENT = 'eeeeeeee-0000-4000-8000-00000000c001';
const OTHER_EVENT = 'eeeeeeee-0000-4000-8000-00000000c002';
const STANDALONE = 'eeeeeeee-0000-4000-8000-00000000c003';
const GROUP = 'bbbbbbbb-0000-4000-8000-00000000c001';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000c000';
const ANA = 'aaaaaaaa-0000-4000-8000-00000000c001';
const BEN = 'aaaaaaaa-0000-4000-8000-00000000c002';
const CAT = 'aaaaaaaa-0000-4000-8000-00000000c003';
const NOW = new Date('2030-06-01T12:00:00.000Z');
const STARTS = new Date('2030-06-07T19:00:00.000Z');
const DAY = 86_400_000;

async function sqlState(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    if (error instanceof QueryFailedError) {
      return (error.driverError as { code?: string }).code ?? '';
    }
    throw error;
  }
}

describe('rsvps', () => {
  let dataSource: DataSource;
  let store: RsvpStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateRsvpTables1789003000000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE rsvps, event_rsvp_settings');
    store = new RsvpStore(dataSource);
  });

  const openRsvps = (capacity: number, eventId = EVENT) =>
    dataSource.transaction((manager) =>
      store.saveSettings(
        {
          eventId,
          capacity,
          opensAt: new Date(NOW.getTime() - DAY),
          closesAt: STARTS,
          maxGuests: 2,
          questions: [],
          updatedBy: ORGANIZER,
        },
        manager,
      ),
    );

  const seed = (
    userId: string,
    status: 'going' | 'maybe' | 'not_going' | 'removed',
    options: {
      eventId?: string;
      groupId?: string | null;
      guests?: number;
      firstGoingAt?: Date;
    } = {},
  ) =>
    dataSource.transaction((manager) =>
      store.insert(
        {
          eventId: options.eventId ?? EVENT,
          groupId: options.groupId === undefined ? GROUP : options.groupId,
          userId,
          status,
          guests: options.guests ?? 0,
          answers: [],
          respondedAt: NOW,
          firstGoingAt: options.firstGoingAt ?? (status === 'going' ? NOW : null),
          addedBy: null,
          removedBy: null,
        },
        manager,
      ),
    );

  function service(storeImpl: RsvpStore) {
    const events = new FakeEventRsvps();
    events.events.set(EVENT, facts({ eventId: EVENT, startsAt: STARTS, groupId: GROUP }));
    const config = { get: vi.fn(async (key: string) => CONFIG_DEFAULTS[key]) };
    const notifications = { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 0 })) };
    const queues = { add: vi.fn(async () => ({ id: 'job' })) };
    const notifier = new RsvpNotifier(notifications as never);
    return new RsvpService(
      dataSource,
      storeImpl,
      events,
      { displayNamesOf: async () => new Map() },
      config as never,
      { record: vi.fn() } as never,
      notifier,
      new RsvpReminders(queues as never, config as never, events, storeImpl, notifier),
      new RsvpEvents({ publish: vi.fn(async () => ({})) } as never),
    );
  }

  /**
   * A store whose **first** headcount waits before answering, so the first Yes
   * holds its transaction open between counting and writing — the window a race
   * needs. Without the lock, the second counts inside it and both commit; with it,
   * the second waits in `lockEvent` until the first has committed.
   */
  class PausingStore extends RsvpStore {
    private paused = false;

    override async headcount(
      eventId: string,
      manager?: EntityManager,
      excludeUserId?: string,
    ): Promise<number> {
      const total = await super.headcount(eventId, manager, excludeUserId);
      if (!this.paused) {
        this.paused = true;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      return total;
    }
  }

  describe('the last-place race', () => {
    it('records exactly one of two concurrent Yes answers for one place', async () => {
      await openRsvps(2);
      await seed(CAT, 'going');
      const rsvps = service(new PausingStore(dataSource));

      const outcomes = await Promise.all(
        [ANA, BEN].map((userId) =>
          rsvps
            .respond(actor(userId), EVENT, { response: 'going', guests: 0, answers: [] }, NOW)
            .then(
              () => 'ok',
              (error: { reason?: string }) => error.reason ?? 'error',
            ),
        ),
      );

      expect(outcomes.toSorted()).toEqual(['capacity_reached', 'ok']);
      expect(await store.headcount(EVENT)).toBe(2);
    });

    it('lets both through when there are two places', async () => {
      await openRsvps(3);
      await seed(CAT, 'going');
      const rsvps = service(new PausingStore(dataSource));
      const outcomes = await Promise.all(
        [ANA, BEN].map((userId) =>
          rsvps
            .respond(actor(userId), EVENT, { response: 'going', guests: 0, answers: [] }, NOW)
            .then(() => 'ok'),
        ),
      );
      expect(outcomes).toEqual(['ok', 'ok']);
    });
  });

  describe('the store’s SQL', () => {
    it('counts Yes answers with their guests, and leaves one account out on request', async () => {
      await seed(ANA, 'going', { guests: 2 });
      await seed(BEN, 'maybe', { guests: 1 });
      await seed(CAT, 'going');
      await seed(ORGANIZER, 'not_going');

      expect(await store.headcount(EVENT)).toBe(4);
      expect(await store.headcount(EVENT, undefined, ANA)).toBe(1);
      expect(await store.counts(EVENT)).toEqual({ going: 2, maybe: 1, headcount: 4 });
      expect((await store.listed(EVENT)).map((row) => row.status)).toEqual([
        'going',
        'going',
        'maybe',
      ]);
      expect((await store.userIdsWith(EVENT, ['maybe'])).toSorted()).toEqual([BEN]);
      expect(await store.attendingEventIds(ORGANIZER)).toEqual([]);
      expect(await store.attendingEventIds(BEN)).toEqual([EVENT]);
      expect(await store.goingCountOf(ANA)).toBe(1);
    });

    it('counts first-timers within the group, and anywhere for a standalone event', async () => {
      // Ana said Yes to an earlier event in the same group; Ben to one elsewhere.
      await seed(ANA, 'going', {
        eventId: OTHER_EVENT,
        firstGoingAt: new Date(NOW.getTime() - DAY),
      });
      await seed(BEN, 'going', {
        eventId: STANDALONE,
        groupId: null,
        firstGoingAt: new Date(NOW.getTime() - DAY),
      });
      await seed(ANA, 'going');
      await seed(BEN, 'going');
      await seed(CAT, 'going');
      expect(await store.firstTimers(EVENT)).toBe(2);

      // A standalone event: any earlier Yes anywhere makes somebody a regular.
      await seed(ANA, 'going', { eventId: 'eeeeeeee-0000-4000-8000-00000000c004', groupId: null });
      await seed(CAT, 'going', { eventId: 'eeeeeeee-0000-4000-8000-00000000c004', groupId: null });
      expect(await store.firstTimers('eeeeeeee-0000-4000-8000-00000000c004')).toBe(1);
    });

    it('erases a person’s RSVPs and forgets them as an organizer', async () => {
      await openRsvps(10);
      await seed(ANA, 'going');
      await dataSource.query(`UPDATE rsvps SET added_by = $1 WHERE user_id = $2`, [ANA, ANA]);
      await seed(BEN, 'removed');
      await dataSource.query(`UPDATE rsvps SET removed_by = $1 WHERE user_id = $2`, [
        ORGANIZER,
        BEN,
      ]);

      const outcome = await dataSource.transaction((manager) => store.erase(ORGANIZER, manager));
      expect(outcome).toEqual({ deleted: 0, forgotten: 2 });
      expect(await store.settingsFor(EVENT)).toMatchObject({ updatedBy: null });

      expect(await dataSource.transaction((manager) => store.erase(ANA, manager))).toEqual({
        deleted: 1,
        forgotten: 0,
      });
      expect(await store.ofUser(ANA)).toEqual([]);
    });
  });

  describe('the migration', () => {
    const insert = (values: string) =>
      dataSource.query(
        `INSERT INTO rsvps (event_id, user_id, status, guests) VALUES ('${EVENT}', ${values})`,
      );

    it('holds its invariants', async () => {
      expect(await sqlState(() => insert(`'${ANA}', 'going', 2`))).toBe('');
      expect(await sqlState(() => insert(`'${ANA}', 'maybe', 0`))).toBe('23505');
      expect(await sqlState(() => insert(`'${BEN}', 'waitlisted', 0`))).toBe('23514');
      expect(await sqlState(() => insert(`'${BEN}', 'not_going', 1`))).toBe('23514');
      expect(await sqlState(() => insert(`'${BEN}', 'going', -1`))).toBe('23514');

      const settings = (capacity: string, closes: string) =>
        dataSource.query(
          `INSERT INTO event_rsvp_settings (event_id, capacity, opens_at, closes_at)
           VALUES ('${OTHER_EVENT}', ${capacity}, now(), ${closes})`,
        );
      expect(await sqlState(() => settings('0', `now() + interval '1 day'`))).toBe('23514');
      expect(await sqlState(() => settings('10', `now() - interval '1 day'`))).toBe('23514');
      expect(await sqlState(() => settings('NULL', `now() + interval '1 day'`))).toBe('');
    });

    it('filled the four templates, and goes back down', async () => {
      const rows = await dataSource.query<{ enabled: boolean }[]>(
        `SELECT enabled FROM notification_templates
          WHERE key IN ('events.rsvp_confirmed', 'events.reminder', 'events.updated', 'events.cancelled')`,
      );
      expect(rows.length).toBe(11);
      expect(rows.every((row) => row.enabled)).toBe(true);

      const runner = dataSource.createQueryRunner();
      try {
        await new CreateRsvpTables1789003000000().down(runner);
        const [gone] = await dataSource.query<{ exists: boolean }[]>(
          `SELECT to_regclass('rsvps') IS NOT NULL AS exists`,
        );
        expect(gone?.exists).toBe(false);
        await new CreateRsvpTables1789003000000().up(runner);
      } finally {
        await runner.release();
      }
    });
  });
});
