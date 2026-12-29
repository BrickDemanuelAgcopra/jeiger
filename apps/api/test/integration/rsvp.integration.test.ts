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
 * 5. **P100d** — a row P48 wrote reads as the form builder's shape through the
 *    real entity and is not rewritten; an old `yes_no` answer is still
 *    accepted; and answer retention's SQL (candidates by deadline, keyset
 *    pages, one CTE-counted clear) against the real tables.
 */

import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreateRsvpTables1789003000000 } from '../../src/migrations/1789003000000-CreateRsvpTables.js';
import { CreateEventWaitlistAndCheckIns1789007100000 } from '../../src/migrations/1789007100000-CreateEventWaitlistAndCheckIns.js';
import { CreatePlansAndQuotas1789000700000 } from '../../src/migrations/1789000700000-CreatePlansAndQuotas.js';
import { ListingUserSubscriptions1789019300000 } from '../../src/migrations/1789019300000-ListingUserSubscriptions.js';
import { CreateCommerceTables1789001900000 } from '../../src/migrations/1789001900000-CreateCommerceTables.js';
import { CreateEventTickets1789007200000 } from '../../src/migrations/1789007200000-CreateEventTickets.js';
import { applyMeetupRsvpColumns } from './support/meetup-rsvp-columns.js';
import { RsvpNotifier } from '../../src/modules/rsvp/notifications/rsvp-notifier.service.js';
import { RsvpReminders } from '../../src/modules/rsvp/reminders/rsvp-reminders.service.js';
import { RsvpService } from '../../src/modules/rsvp/responding/rsvp.service.js';
import { RsvpEvents } from '../../src/modules/rsvp/rsvp.events.js';
import { WaitlistPromotion } from '../../src/modules/rsvp/waitlist/waitlist-promotion.service.js';
import { WaitlistTimers } from '../../src/modules/rsvp/waitlist/waitlist-timers.service.js';
import { RsvpStore } from '../../src/modules/rsvp/rsvp.store.js';
import { AnswerRetention } from '../../src/modules/rsvp/forms/answer-retention.service.js';
import { RegistrationFormPolicy } from '../../src/modules/rsvp/forms/registration-form-policy.service.js';
import { SENSITIVE_PROFILE_FIELD_KEYS } from '@jeiger/contracts';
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
      /*
       * P86b's ticket tables reference `fee_schedule` and `transactions`, so
       * commerce comes first and `plans` before that — the same prerequisite
       * list `tickets.integration.test.ts` already carries.
       */
      await new CreatePlansAndQuotas1789000700000().up(runner);
      await new ListingUserSubscriptions1789019300000().up(runner);
      await new CreateCommerceTables1789001900000().up(runner);
      await new CreateRsvpTables1789003000000().up(runner);
      // P86a · `RSVP-2`, `RSVP-3`.
      await new CreateEventWaitlistAndCheckIns1789007100000().up(runner);
      /*
       * P86b · `RSVP-4`, and **not optional** for this file (found at P86c).
       *
       * `RsvpStore.headcount` is three terms since P86b — Yes answers, live
       * waitlist offers and **live checkout holds** — so every capacity
       * assertion here reads `event_ticket_orders`. Without the migration the
       * whole file fails with "relation does not exist", and the two
       * concurrency tests fail as a deadlock and a pair of errors, which reads
       * like a broken lock rather than a missing table.
       *
       * This is P57's rule exactly: a suite that builds its schema from a
       * hand-listed subset of migrations drifts the first time another module
       * touches a table it borrows. P86b added the term and ran its own
       * integration file, not this one.
       */
      await new CreateEventTickets1789007200000().up(runner);
      // TASK-173/174/175 · the settings columns `RsvpSettingsRow` declares (run 45028008687).
      await applyMeetupRsvpColumns(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE rsvps, event_rsvp_settings, event_waitlist_entries, event_check_ins',
    );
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
          waitlistEnabled: false,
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
      new WaitlistPromotion(
        storeImpl,
        config as never,
        new WaitlistTimers(queues as never),
        notifier,
        new RsvpEvents({ publish: vi.fn(async () => ({})) } as never),
      ),
      // P100d: every sensitive field offered, the builder on.
      new RegistrationFormPolicy(config as never, { isOn: vi.fn(async () => true) } as never, {
        offeredIn: async () => new Set(SENSITIVE_PROFILE_FIELD_KEYS),
      }),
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

  /*
   * ---------------------------------------------------------------------------
   * P86a · `RSVP-2`, `RSVP-3`
   * ---------------------------------------------------------------------------
   */

  describe('the waitlist against a real database', () => {
    /**
     * Open RSVPs with a queue, and put `filler + 1` people in the room.
     *
     * `filler` is explicit because these tests are about how many places are
     * *free*, and a helper that quietly filled the event would make every
     * expectation below a guess about what it did.
     */
    async function full(capacity: number, filler = capacity - 1): Promise<void> {
      await dataSource.transaction((manager) =>
        store.saveSettings(
          {
            eventId: EVENT,
            capacity,
            opensAt: new Date(NOW.getTime() - DAY),
            closesAt: STARTS,
            maxGuests: 2,
            questions: [],
            waitlistEnabled: true,
            updatedBy: ORGANIZER,
          },
          manager,
        ),
      );
      await seed(CAT, 'going', { guests: filler });
    }

    const queue = (userId: string, overrides: Record<string, unknown> = {}) =>
      dataSource.transaction((manager) =>
        store.insertWaitlistEntry(
          {
            eventId: EVENT,
            groupId: GROUP,
            userId,
            status: 'waiting',
            guests: 0,
            priority: false,
            joinedAt: NOW,
            ...overrides,
          } as never,
          manager,
        ),
      );

    it('counts a live offer against capacity and a lapsed one against nothing', async () => {
      // One place taken, one free — and the offer takes the free one.
      await full(2, 0);
      const entry = await queue(ANA);
      await dataSource.transaction((manager) =>
        store.updateWaitlistEntry(
          entry.id,
          {
            status: 'offered',
            offeredAt: NOW,
            claimExpiresAt: new Date(NOW.getTime() + 3_600_000),
          },
          manager,
        ),
      );

      // CAT holds one place, ANA's offer holds the other.
      expect(await store.headcount(EVENT, undefined, undefined, NOW)).toBe(2);
      // ANA claiming spends the place she is holding rather than a second one.
      expect(await store.headcount(EVENT, undefined, ANA, NOW)).toBe(1);
      // An hour and a second later the hold is spent, whether or not a job ran.
      expect(
        await store.headcount(EVENT, undefined, undefined, new Date(NOW.getTime() + 3_600_001)),
      ).toBe(1);
    });

    it('takes exactly one live entry per person, and lets a lapsed one re-join', async () => {
      await full(2, 0);
      await queue(ANA);
      expect(await sqlState(() => queue(ANA))).toBe('23505');

      const [live] = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM event_waitlist_entries WHERE user_id = '${ANA}'`,
      );
      await dataSource.query(
        `UPDATE event_waitlist_entries SET status = 'expired', resolved_at = now() WHERE id = '${live?.id ?? ''}'`,
      );
      expect(await sqlState(() => queue(ANA))).toBe('');
    });

    it('offers the freed place to the head of the queue, under the lock', async () => {
      // The one place is taken, so cancelling it frees exactly one: the head of
      // the queue is offered and the second stays waiting.
      await full(1, 0);
      const first = await queue(BEN, { joinedAt: new Date(NOW.getTime() - 60_000) });
      await queue(ANA);

      const rsvps = service(store);
      await rsvps.cancel(CAT, EVENT, NOW);

      const rows = await dataSource.query<{ id: string; status: string }[]>(
        `SELECT id, status FROM event_waitlist_entries ORDER BY joined_at`,
      );
      expect(rows.map((row) => row.status)).toEqual(['offered', 'waiting']);
      expect(rows[0]?.id).toBe(first.id);
    });

    it('never offers one place twice, however two cancellations interleave', async () => {
      // The invariant, not the scheduler (the P57 rule): whatever order the two
      // transactions take, the number of places held can never exceed the
      // number that freed.
      // Three places, all taken: the two cancellations free three between them.
      await full(3, 1);
      await seed(ANA, 'going');
      await queue(BEN);
      await queue(ORGANIZER);

      const rsvps = service(new PausingStore(dataSource));
      await Promise.all([rsvps.cancel(CAT, EVENT, NOW), rsvps.cancel(ANA, EVENT, NOW)]);

      const [held] = await dataSource.query<{ offers: number }[]>(
        `SELECT count(*)::int AS offers FROM event_waitlist_entries WHERE status = 'offered'`,
      );
      expect(held?.offers).toBeLessThanOrEqual(2);
      expect(await store.headcount(EVENT, undefined, undefined, NOW)).toBeLessThanOrEqual(3);
    });

    it('holds the migration’s invariants over the queue and the history', async () => {
      const entry = (values: string) =>
        dataSource.query(
          `INSERT INTO event_waitlist_entries (event_id, user_id, status, guests, resolved_at, offered_at, claim_expires_at)
           VALUES ('${OTHER_EVENT}', ${values})`,
        );
      // An unknown status; a terminal row with no `resolved_at`; an `offered`
      // row with no deadline; negative guests.
      expect(await sqlState(() => entry(`'${ANA}', 'queued', 0, NULL, NULL, NULL`))).toBe('23514');
      expect(await sqlState(() => entry(`'${ANA}', 'expired', 0, NULL, NULL, NULL`))).toBe('23514');
      expect(await sqlState(() => entry(`'${ANA}', 'offered', 0, NULL, now(), NULL`))).toBe(
        '23514',
      );
      expect(await sqlState(() => entry(`'${ANA}', 'waiting', -1, NULL, NULL, NULL`))).toBe(
        '23514',
      );
      // A claimed row with both instants is fine: property 3 is an implication.
      expect(await sqlState(() => entry(`'${ANA}', 'claimed', 0, now(), now(), now()`))).toBe('');

      const checkIn = (values: string) =>
        dataSource.query(
          `INSERT INTO event_check_ins (event_id, rsvp_id, user_id, action, method)
           VALUES ('${OTHER_EVENT}', '${EVENT}', ${values})`,
        );
      expect(await sqlState(() => checkIn(`'${ANA}', 'checked_in', 'qr'`))).toBe('');
      expect(await sqlState(() => checkIn(`'${ANA}', 'arrived', 'qr'`))).toBe('23514');
      expect(await sqlState(() => checkIn(`'${ANA}', 'checked_in', 'nfc'`))).toBe('23514');
    });

    it('holds the attendance columns together, and one code across the platform', async () => {
      await seed(ANA, 'going');
      const [row] = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM rsvps WHERE user_id = '${ANA}'`,
      );
      const id = row?.id ?? '';

      // `attendance IS NULL` must mean all three columns are.
      expect(
        await sqlState(() =>
          dataSource.query(`UPDATE rsvps SET attendance = 'checked_in' WHERE id = '${id}'`),
        ),
      ).toBe('23514');
      expect(
        await sqlState(() =>
          dataSource.query(
            `UPDATE rsvps SET attendance = 'checked_in', attendance_at = now(), attendance_method = 'qr' WHERE id = '${id}'`,
          ),
        ),
      ).toBe('');
      expect(
        await sqlState(() =>
          dataSource.query(`UPDATE rsvps SET attendance = 'arrived' WHERE id = '${id}'`),
        ),
      ).toBe('23514');

      await seed(BEN, 'going');
      await dataSource.query(`UPDATE rsvps SET qr_token_hash = 'abc' WHERE user_id = '${ANA}'`);
      expect(
        await sqlState(() =>
          dataSource.query(`UPDATE rsvps SET qr_token_hash = 'abc' WHERE user_id = '${BEN}'`),
        ),
      ).toBe('23505');
    });

    it('deletes only history older than the cutoff, in batches', async () => {
      await seed(ANA, 'going');
      const [row] = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM rsvps WHERE user_id = '${ANA}'`,
      );
      for (const days of [1, 40, 90]) {
        // Sequential on purpose: three inserts whose `recorded_at` differ, and
        // the cutoff this test is about is the only thing they are for.
        // oxlint-disable-next-line no-await-in-loop
        await dataSource.query(
          `INSERT INTO event_check_ins (event_id, rsvp_id, user_id, action, method, recorded_at)
           VALUES ('${EVENT}', '${row?.id ?? ''}', '${ANA}', 'checked_in', 'qr', now() - interval '${days} days')`,
        );
      }
      const deleted = await store.deleteCheckInsBefore(new Date(Date.now() - 30 * DAY), 10);
      expect(deleted).toBe(2);
      const [left] = await dataSource.query<{ total: number }[]>(
        `SELECT count(*)::int AS total FROM event_check_ins`,
      );
      expect(left?.total).toBe(1);
    });
  });

  /*
   * P100d · `NET-1`: what the form builder needs a real database to prove.
   */
  describe('registration forms (P100d)', () => {
    const LEGACY_QUESTIONS = [
      { id: 'diet', type: 'short_text', label: 'Diet?', required: false },
      { id: 'size', type: 'single_select', label: 'Shirt', required: true, options: ['S', 'M'] },
      { id: 'photo', type: 'yes_no', label: 'Photos ok?', required: false },
    ];

    async function legacySettings(eventId: string, closesAt: Date): Promise<void> {
      // Raw SQL: the JSON exactly as P48's release wrote it, not through the entity.
      await dataSource.query(
        `INSERT INTO event_rsvp_settings (event_id, capacity, opens_at, closes_at, max_guests, questions_json)
         VALUES ($1, 10, $2, $3, 1, $4::jsonb)`,
        [
          eventId,
          new Date(closesAt.getTime() - 30 * DAY),
          closesAt,
          JSON.stringify(LEGACY_QUESTIONS),
        ],
      );
    }

    async function answered(userId: string, eventId: string, answers: unknown[]): Promise<void> {
      await dataSource.query(
        `INSERT INTO rsvps (event_id, group_id, user_id, status, guests, answers_json, responded_at)
         VALUES ($1, $2, $3, 'going', 0, $4::jsonb, $5)`,
        [eventId, GROUP, userId, JSON.stringify(answers), NOW],
      );
    }

    it('reads a P48 row as the new shape and leaves the stored JSON as it was', async () => {
      await legacySettings(EVENT, STARTS);
      await answered(ANA, EVENT, [
        { questionId: 'size', value: 'M' },
        { questionId: 'photo', value: 'no' },
      ]);

      const settings = await store.settingsFor(EVENT);
      expect(
        settings?.questions.map((question) => [question.id, question.type, question.options]),
      ).toEqual([
        ['diet', 'text', undefined],
        ['size', 'dropdown', ['S', 'M']],
        ['photo', 'radio', ['yes', 'no']],
      ]);
      expect((await store.find(EVENT, ANA))?.answers).toEqual([
        { questionId: 'size', value: 'M' },
        { questionId: 'photo', value: 'no' },
      ]);
      // A rollback to the release before still reads its own four types.
      const [raw] = await dataSource.query<{ types: string[] }[]>(
        `SELECT array(SELECT q->>'type' FROM jsonb_array_elements(questions_json) q) AS types
           FROM event_rsvp_settings WHERE event_id = $1`,
        [EVENT],
      );
      expect(raw?.types).toEqual(['short_text', 'single_select', 'yes_no']);
    });

    it('writes a form P48 could have asked in P48’s names, so a rollback can still read it', async () => {
      await dataSource.transaction((manager) =>
        store.saveSettings(
          {
            eventId: EVENT,
            capacity: 10,
            opensAt: new Date(NOW.getTime() - DAY),
            closesAt: STARTS,
            maxGuests: 0,
            questions: [
              { id: 'a', type: 'text', label: 'A', required: false },
              { id: 'b', type: 'dropdown', label: 'B', required: true, options: ['x', 'y'] },
              { id: 'c', type: 'radio', label: 'C', required: false, options: ['yes', 'no'] },
              { id: 'd', type: 'email', label: 'D', required: false },
            ],
            waitlistEnabled: false,
            updatedBy: ORGANIZER,
          },
          manager,
        ),
      );
      const [raw] = await dataSource.query<{ types: string[] }[]>(
        `SELECT array(SELECT q->>'type' FROM jsonb_array_elements(questions_json) q) AS types
           FROM event_rsvp_settings WHERE event_id = $1`,
        [EVENT],
      );
      expect(raw?.types).toEqual(['short_text', 'single_select', 'yes_no', 'email']);
      expect((await store.settingsFor(EVENT))?.questions.map((question) => question.type)).toEqual([
        'text',
        'dropdown',
        'radio',
        'email',
      ]);
    });

    it('takes a new RSVP against a P48 form, yes/no answer and all', async () => {
      await legacySettings(EVENT, STARTS);
      const view = await service(store).respond(
        actor(BEN),
        EVENT,
        {
          response: 'going',
          guests: 0,
          answers: [
            { questionId: 'photo', value: 'yes' },
            { questionId: 'size', value: 'S' },
          ],
        },
        NOW,
      );
      expect(view.answers).toEqual([
        { questionId: 'size', value: 'S' },
        { questionId: 'photo', value: 'yes' },
      ]);
      await expect(
        service(store).respond(
          actor(CAT),
          EVENT,
          { response: 'going', guests: 0, answers: [] },
          NOW,
        ),
      ).rejects.toMatchObject({ reason: 'answer_required', details: { questionId: 'size' } });
    });

    it('stores a tick and a list as JSON values, not as text', async () => {
      await openRsvps(10);
      await dataSource.query(
        `UPDATE event_rsvp_settings SET questions_json = $2::jsonb WHERE event_id = $1`,
        [
          EVENT,
          JSON.stringify([
            { id: 'terms', type: 'consent', label: 'I agree', required: true },
            {
              id: 'topics',
              type: 'multi_select',
              label: 'Topics',
              required: false,
              options: ['a', 'b'],
            },
          ]),
        ],
      );
      await service(store).respond(
        actor(ANA),
        EVENT,
        {
          response: 'going',
          guests: 0,
          answers: [
            { questionId: 'terms', value: true },
            { questionId: 'topics', value: ['b'] },
          ],
        },
        NOW,
      );
      const [row] = await dataSource.query<{ kinds: string[] }[]>(
        `SELECT array(SELECT jsonb_typeof(a->'value') FROM jsonb_array_elements(answers_json) a) AS kinds
           FROM rsvps WHERE user_id = $1`,
        [ANA],
      );
      expect(row?.kinds).toEqual(['boolean', 'array']);
    });

    it('finds candidates by deadline, pages them, and clears one event in one statement', async () => {
      const cutoff = new Date(NOW.getTime() - 30 * DAY);
      const old = new Date(cutoff.getTime() - 10 * DAY);
      await legacySettings(EVENT, old);
      await legacySettings(OTHER_EVENT, old);
      // Closed after the cut-off: not a candidate whatever its answers.
      await legacySettings(STANDALONE, new Date(cutoff.getTime() + DAY));
      await answered(ANA, EVENT, [{ questionId: 'diet', value: 'vegan' }]);
      await answered(BEN, EVENT, [{ questionId: 'diet', value: 'none' }]);
      await answered(CAT, EVENT, []);
      await answered(ANA, OTHER_EVENT, [{ questionId: 'diet', value: 'halal' }]);
      await answered(ANA, STANDALONE, [{ questionId: 'diet', value: 'kept' }]);

      const all = await store.answerRetentionCandidates(cutoff, undefined, 10);
      expect(all.map((candidate) => candidate.eventId)).toEqual([EVENT, OTHER_EVENT].toSorted());
      const [first] = await store.answerRetentionCandidates(cutoff, undefined, 1);
      const rest = await store.answerRetentionCandidates(cutoff, first, 10);
      expect(rest.map((candidate) => candidate.eventId)).toEqual(
        all.slice(1).map((candidate) => candidate.eventId),
      );

      expect(await store.clearAnswers(EVENT)).toBe(2);
      expect(await store.clearAnswers(EVENT)).toBe(0);
      const left = await dataSource.query<{ event_id: string }[]>(
        `SELECT event_id FROM rsvps WHERE jsonb_array_length(answers_json) > 0`,
      );
      expect(left.map((row) => row.event_id).toSorted()).toEqual(
        [OTHER_EVENT, STANDALONE].toSorted(),
      );
      // An event with nothing left to clear is no longer a candidate.
      expect(
        (await store.answerRetentionCandidates(cutoff, undefined, 10)).map((c) => c.eventId),
      ).toEqual([OTHER_EVENT]);
    });

    it('runs the real sweep: an ended event cleared, an upcoming one kept, the RSVPs untouched', async () => {
      const old = new Date(NOW.getTime() - 60 * DAY);
      await legacySettings(EVENT, old);
      await legacySettings(OTHER_EVENT, old);
      await answered(ANA, EVENT, [{ questionId: 'diet', value: 'vegan' }]);
      await answered(ANA, OTHER_EVENT, [{ questionId: 'diet', value: 'halal' }]);
      const events = new FakeEventRsvps();
      events.events.set(EVENT, facts({ eventId: EVENT, startsAt: new Date(old.getTime() + DAY) }));
      events.events.set(OTHER_EVENT, facts({ eventId: OTHER_EVENT, startsAt: STARTS }));
      const retention = new AnswerRetention(
        store,
        { get: vi.fn(async () => 30) } as never,
        events,
        { add: vi.fn() } as never,
      );

      await expect(retention.sweep(NOW)).resolves.toMatchObject({
        events: 1,
        rows: 1,
        more: false,
      });
      expect((await store.find(EVENT, ANA))?.answers).toEqual([]);
      expect((await store.find(EVENT, ANA))?.status).toBe('going');
      expect((await store.find(OTHER_EVENT, ANA))?.answers).toHaveLength(1);
    });
  });

  /*
   * P88a · `NOT-1`: the reads `EventBroadcastAudience` pages an event's
   * broadcast audiences with. Each audience is a predicate, so every status it
   * must leave out is constructed beside the ones it must keep.
   */
  describe('the broadcast audience reads', () => {
    const DAN = 'aaaaaaaa-0000-4000-8000-00000000c004';
    const EVE = 'aaaaaaaa-0000-4000-8000-00000000c005';
    const FAY = 'aaaaaaaa-0000-4000-8000-00000000c006';
    const GUS = 'aaaaaaaa-0000-4000-8000-00000000c007';

    beforeEach(async () => {
      await dataSource.query(
        `INSERT INTO rsvps (event_id, user_id, status, guests) VALUES
           ($1, $2, 'going', 1), ($1, $3, 'maybe', 0), ($1, $4, 'not_going', 0),
           ($1, $5, 'removed', 0), ($6, $7, 'going', 0)`,
        [EVENT, ANA, BEN, CAT, DAN, OTHER_EVENT, EVE],
      );
      await dataSource.query(
        `INSERT INTO event_waitlist_entries
           (event_id, user_id, status, offered_at, claim_expires_at, resolved_at)
         VALUES ($1, $2, 'waiting', NULL, NULL, NULL),
                ($1, $3, 'offered', now(), now() + interval '1 hour', NULL),
                ($1, $4, 'expired', now() - interval '2 hours', now() - interval '1 hour', now())`,
        [EVENT, FAY, GUS, EVE],
      );
    });

    it('reads Going, Maybe and the attendee list at their statuses only', async () => {
      expect(await store.rsvpCountWith(EVENT, ['going', 'maybe'])).toBe(2);
      expect(await store.rsvpPageWith(EVENT, ['going', 'maybe'], null, 10)).toEqual([ANA, BEN]);
      expect(await store.rsvpPageWith(EVENT, ['going'], null, 10)).toEqual([ANA]);
      expect(await store.rsvpPageWith(EVENT, ['maybe'], null, 10)).toEqual([BEN]);
      expect(await store.rsvpPageWith(EVENT, ['going', 'maybe'], ANA, 10)).toEqual([BEN]);
      expect(await store.rsvpPageWith(EVENT, ['going', 'maybe'], null, 1)).toEqual([ANA]);
    });

    it('reads the live queue only — waiting or offered, never expired', async () => {
      expect(await store.activeWaitlistCount(EVENT)).toBe(2);
      expect(await store.activeWaitlistPage(EVENT, null, 10)).toEqual([FAY, GUS]);
      expect(await store.activeWaitlistPage(EVENT, FAY, 10)).toEqual([GUS]);
    });

    it('describes the population: the attendee list and the live queue, nobody else', async () => {
      const population = await store.broadcastFactsAmong(EVENT, [
        ANA,
        BEN,
        CAT,
        DAN,
        EVE,
        FAY,
        GUS,
      ]);
      expect(Object.fromEntries(population.map((row) => [row.userId, row.status]))).toEqual({
        [ANA]: 'going',
        [BEN]: 'maybe',
        [FAY]: 'waitlist',
        [GUS]: 'waitlist',
      });
      expect(population.find((row) => row.userId === ANA)?.guests).toBe(1);
      expect(await store.broadcastFactsAmong(EVENT, [])).toEqual([]);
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

    it('filled the four templates and P86a’s two, and goes back down', async () => {
      const rows = await dataSource.query<{ enabled: boolean }[]>(
        `SELECT enabled FROM notification_templates
          WHERE key IN ('events.rsvp_confirmed', 'events.reminder', 'events.updated', 'events.cancelled')`,
      );
      expect(rows.length).toBe(11);
      expect(rows.every((row) => row.enabled)).toBe(true);

      const runner = dataSource.createQueryRunner();
      try {
        // Newest first, as a rollback runs them: P86b's tables reference
        // `rsvps` and P86a's migration ALTERs it, so P48's cannot drop the
        // table until both have gone back down.
        await new CreateEventTickets1789007200000().down(runner);
        await new CreateEventWaitlistAndCheckIns1789007100000().down(runner);
        const [queueGone] = await dataSource.query<{ exists: boolean }[]>(
          `SELECT to_regclass('event_waitlist_entries') IS NOT NULL AS exists`,
        );
        expect(queueGone?.exists).toBe(false);

        await new CreateRsvpTables1789003000000().down(runner);
        const [gone] = await dataSource.query<{ exists: boolean }[]>(
          `SELECT to_regclass('rsvps') IS NOT NULL AS exists`,
        );
        expect(gone?.exists).toBe(false);

        await new CreateRsvpTables1789003000000().up(runner);
        await new CreateEventWaitlistAndCheckIns1789007100000().up(runner);
        await new CreateEventTickets1789007200000().up(runner);
      } finally {
        await runner.release();
      }
    });
  });
});
