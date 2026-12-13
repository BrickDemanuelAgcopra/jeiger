/* oxlint-disable no-await-in-loop -- each round resets the row, then races ten scans; rounds run in order. */
/**
 * A Meetup's door against PostgreSQL (TASK-223 · `RSVP-3` for `event_guests`;
 * PRD §12 q1343).
 *
 * The real migrations, `RsvpStore`, `MeetupGuestStore` (its row lock and the
 * QR lookup), the real `MeetupGuestService` to make the guests and the real
 * `MeetupCheckInService`; the event's facts, flags and config are small fakes.
 * What it proves:
 *
 *  1. a Going guest's code is stored as its SHA-256 only, scans once, and a
 *     second scan keeps the first instant;
 *  2. ten scans of one code at once leave one check-in, every answer agreeing;
 *  3. a visitor with a guest pass gets a code the same way;
 *  4. the migration's rules: a check-in is recorded whole, the method is from
 *     `CHECK_IN_METHODS`, and a code names one guest per event.
 */

import { createHash, randomUUID } from 'node:crypto';

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { CreateEventWaitlistAndCheckIns1789007100000 } from '../../src/migrations/1789007100000-CreateEventWaitlistAndCheckIns.js';
import { CreateMeetupGuests1789012530000 } from '../../src/migrations/1789012530000-CreateMeetupGuests.js';
import { MeetupInvitations1789012540000 } from '../../src/migrations/1789012540000-MeetupInvitations.js';
import { MeetupGuestUploads1789012550000 } from '../../src/migrations/1789012550000-MeetupGuestUploads.js';
import { MeetupGuestCheckIns1789012800000 } from '../../src/migrations/1789012800000-MeetupGuestCheckIns.js';
import { CreateOrganizerBroadcasts1789007700000 } from '../../src/migrations/1789007700000-CreateOrganizerBroadcasts.js';
import { BroadcastSegments1789009800000 } from '../../src/migrations/1789009800000-BroadcastSegments.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreateRsvpTables1789003000000 } from '../../src/migrations/1789003000000-CreateRsvpTables.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { MeetupCheckInService } from '../../src/modules/rsvp/meetup/meetup-check-in.service.js';
import { MeetupGuestService } from '../../src/modules/rsvp/meetup/meetup-guest.service.js';
import { MeetupGuestStore } from '../../src/modules/rsvp/meetup/meetup-guest.store.js';
import { RsvpStore } from '../../src/modules/rsvp/rsvp.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 12,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MINUTE = 60_000;
const CODE = '123456';
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const going = { answer: 'going' as const, plusOnes: 1, plusOneNames: ['Friend'], answers: [] };

describe('a Meetup’s door (RSVP-3, q1343)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateEventDrafts1789001600000().up(runner);
      await new CreateEventTables1789002500000().up(runner);
      await new EventVisibility1789016900000().up(runner);
      await new EventThemeQuantity1789012860000().up(runner);
      await new EventThemeVariant1789018240000().up(runner);
      await new NetworkEvents1789009500000().up(runner);
      await new SuggestADate1789004600000().up(runner);
      await new EventRecurrenceOnlineCalendar1789003100000().up(runner);
      await new CreateRsvpTables1789003000000().up(runner);
      await new CreateEventWaitlistAndCheckIns1789007100000().up(runner);
      await new CreateMeetupGuests1789012530000().up(runner);
      await new CreateOrganizerBroadcasts1789007700000().up(runner);
      await new BroadcastSegments1789009800000().up(runner);
      await new MeetupInvitations1789012540000().up(runner);
      await new MeetupGuestUploads1789012550000().up(runner);
      await new MeetupGuestCheckIns1789012800000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE events CASCADE');
    await dataSource.query('TRUNCATE event_rsvp_settings CASCADE');
  });

  /** A published Meetup starting in half an hour: the door is open now. */
  async function world() {
    const organizer = randomUUID();
    const startsAt = new Date(Date.now() + 30 * MINUTE);
    const [event] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO events (type, status, organizer_user_id, title, starts_at, duration_min,
                           timezone, currency, published_at, address)
       VALUES ('meetup', 'published', $1, 'Picnic', $2, 120, 'Europe/Berlin', 'EUR', now(),
               'Tiergarten')
       RETURNING id`,
      [organizer, startsAt],
    );
    const eventId = event!.id;
    const facts = () => ({
      eventId,
      type: 'meetup' as const,
      status: 'published' as const,
      groupId: null,
      organizerUserId: organizer,
      title: 'Picnic',
      startsAt,
      durationMin: 120,
      timezone: 'Europe/Berlin',
      cancelReason: null,
      isPaid: false,
      currency: 'EUR',
    });
    const events = {
      factsFor: async (id: string) => (id === eventId ? facts() : undefined),
      visibleTo: async (_viewer: string | null, id: string) =>
        id === eventId ? facts() : undefined,
      roleOf: async (userId: string) => (userId === organizer ? 'editor' : 'none'),
    };
    const flags = { isOn: async () => true };
    const config: Record<string, unknown> = {
      'rsvp.plus_ones_max': 2,
      'rsvp.max_guests_per_rsvp': 5,
      'event.share_link_rsvp': true,
      'rsvp.guest_pass_days': 30,
      'rsvp.guest_retention_days': 30,
      'rsvp.max_capacity': 1000,
      'rsvp.answer_max_length': 500,
      'rsvp.checkin_opens_before_minutes': 60,
      'rsvp.checkin_closes_after_minutes': 1440,
    };
    const configStore = { get: async (key: string) => config[key] };
    const guests = new MeetupGuestStore(dataSource);
    const guestService = new MeetupGuestService(
      dataSource,
      new RsvpStore(dataSource),
      guests,
      events as never,
      { meetupParticipants: async () => [] } as never,
      flags as never,
      configStore as never,
      {
        restrictedFor: async () => new Set(),
        formRules: async () => ({
          maxFields: 20,
          labelMaxLength: 120,
          fieldTypes: ['short_answer', 'dropdown', 'socials'],
          sensitive: [],
          regionRefused: [],
          builder: true,
        }),
      } as never,
      { record: async () => undefined } as never,
      {
        seal: (_field: string, value: string) => ({
          envelope: Buffer.from(value),
          index: value.trim().toLowerCase(),
        }),
        open: (_field: string, envelope: Buffer) => envelope.toString(),
      } as never,
      {
        start: async () => ({ kind: 'sent' as const, expiresInMinutes: 10 }),
        verify: async (input: { code: string }) => (input.code === CODE ? 'ok' : 'wrong'),
      } as never,
      {
        displayNamesOf: async (ids: readonly string[]) =>
          new Map(ids.map((id) => [id, `Person ${id.slice(0, 4)}`])),
      } as never,
      { can: async () => ({ allowed: true }) } as never,
      {
        seal: (_field: string, value: string) => Buffer.from(value),
        open: (_field: string, envelope: Buffer) => envelope.toString(),
      } as never,
      { reasonsFor: async () => new Map() } as never,
    );
    const checkIns = new MeetupCheckInService(
      dataSource,
      guests,
      events as never,
      flags as never,
      configStore as never,
    );
    const host = { userId: organizer, entitlement: {} as never, flags: {} };
    return { eventId, guestService, checkIns, host };
  }

  async function stored(eventId: string) {
    return dataSource.query<
      {
        id: string;
        qr_token_hash: string | null;
        checked_in_at: Date | null;
        check_in_method: string | null;
      }[]
    >(
      `SELECT id, qr_token_hash, checked_in_at, check_in_method
         FROM event_guests WHERE event_id = $1 ORDER BY first_rsvp_at`,
      [eventId],
    );
  }

  it('stores the code’s hash only, scans once, and keeps the first instant', async () => {
    const w = await world();
    const ana = randomUUID();
    await w.guestService.answerAsUser(ana, w.eventId, going, {});
    const qr = await w.checkIns.mintQr({ kind: 'user', userId: ana }, w.eventId, {}, {});
    const [row] = await stored(w.eventId);
    expect(row?.qr_token_hash).toBe(sha256(qr.token));

    const first = await w.checkIns.scan(w.host, w.eventId, qr.token);
    expect(first.alreadyCheckedIn).toBe(false);
    const second = await w.checkIns.scan(w.host, w.eventId, qr.token);
    expect(second.alreadyCheckedIn).toBe(true);
    expect(second.guest.checkedInAt).toBe(first.guest.checkedInAt);
    expect(second.guest.plusOnes).toBe(1);

    const [after] = await stored(w.eventId);
    expect(after?.check_in_method).toBe('qr');
    expect(after?.checked_in_at?.toISOString()).toBe(first.guest.checkedInAt);
  });

  it('ten scans of one code at once leave one check-in', async () => {
    const w = await world();
    const ana = randomUUID();
    await w.guestService.answerAsUser(ana, w.eventId, going, {});
    const qr = await w.checkIns.mintQr({ kind: 'user', userId: ana }, w.eventId, {}, {});
    for (let round = 0; round < 3; round += 1) {
      await dataSource.query(
        `UPDATE event_guests SET checked_in_at = NULL, check_in_method = NULL WHERE event_id = $1`,
        [w.eventId],
      );
      const results = await Promise.all(
        Array.from({ length: 10 }, async () => w.checkIns.scan(w.host, w.eventId, qr.token)),
      );
      // The invariant, not the scheduler: one fresh check-in, and everybody saw its instant.
      expect(results.filter((result) => !result.alreadyCheckedIn)).toHaveLength(1);
      expect(new Set(results.map((result) => result.guest.checkedInAt)).size).toBe(1);
    }
  });

  it('gives a visitor with a guest pass a code the same way, and undoes by hand', async () => {
    const w = await world();
    await w.guestService.startEmailCode(
      w.eventId,
      { email: 'bea@example.test', name: 'Bea' },
      '203.0.113.7',
    );
    const pass = await w.guestService.verifyEmailCode(
      w.eventId,
      { email: 'bea@example.test', name: 'Bea', code: CODE, answer: going },
      {},
    );
    const qr = await w.checkIns.mintQr({ kind: 'pass', pass: pass.pass }, w.eventId, {}, {});
    const scanned = await w.checkIns.scan(w.host, w.eventId, qr.token);
    expect(scanned.guest.name).toBe('Bea');
    const undone = await w.checkIns.undo(w.host, w.eventId, scanned.guest.id);
    expect(undone.guest.checkedInAt).toBeNull();
    const [row] = await stored(w.eventId);
    expect(row?.checked_in_at).toBeNull();
    expect(row?.check_in_method).toBeNull();
  });

  it('holds the migration’s rules', async () => {
    const w = await world();
    const [ana, ben] = [randomUUID(), randomUUID()];
    await w.guestService.answerAsUser(ana, w.eventId, going, {});
    await w.guestService.answerAsUser(ben, w.eventId, going, {});
    const [first, second] = await stored(w.eventId);

    // A check-in is recorded whole.
    await expect(
      dataSource.query(`UPDATE event_guests SET checked_in_at = now() WHERE id = $1`, [first!.id]),
    ).rejects.toMatchObject({ code: '23514' });
    // The method is from the catalogue.
    await expect(
      dataSource.query(
        `UPDATE event_guests SET checked_in_at = now(), check_in_method = 'guessed' WHERE id = $1`,
        [first!.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    // A code names one guest per event.
    await dataSource.query(`UPDATE event_guests SET qr_token_hash = 'same' WHERE id = $1`, [
      first!.id,
    ]);
    await expect(
      dataSource.query(`UPDATE event_guests SET qr_token_hash = 'same' WHERE id = $1`, [
        second!.id,
      ]),
    ).rejects.toMatchObject({ code: '23505' });
  });
});
