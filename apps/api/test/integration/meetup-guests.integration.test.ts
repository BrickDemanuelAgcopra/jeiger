/* oxlint-disable no-await-in-loop -- answers arrive one at a time, in order, as people make them. */
/**
 * A Meetup's RSVPs against PostgreSQL (TASK-173 · `RSVP-6`–`RSVP-9`; PRD §12
 * q1262, q1274–q1276).
 *
 * The real migrations, `RsvpStore` (its advisory lock and settings) and
 * `MeetupGuestStore`, the real `MeetupGuestService` and its pure policy; the
 * edges — the event's facts, its mirrored participants, flags, config, the
 * contact vault and the email challenge — are small fakes. What it proves:
 *
 *  1. answers fill capacity, then queue; a decline promotes the queue FIFO;
 *  2. a visitor proves an email, gets a guest pass, and changes their answer
 *     with it; the same address twice is one guest, not two;
 *  3. approval: Going waits for the hosts, holding a place; approve, decline,
 *     and the hosts' admit over capacity;
 *  4. settings: a raised capacity lets the queue in; a capacity below the
 *     places taken is refused; Maybe can be switched off; +1 names required;
 *     the deadline closes answers;
 *  5. accepted cost-share participants count against capacity;
 *  6. the address shows to those who answered, and to nobody else;
 *  7. concurrent answers for the last place: exactly one gets it;
 *  8. retention erases visitors after the event ended, and keeps accounts.
 */

import { randomUUID } from 'node:crypto';

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
import type { MeetupParticipantGuest } from '../../src/modules/event/rsvps/event-rsvps.port.js';
import { MeetupGuestRetention } from '../../src/modules/rsvp/meetup/meetup-guest-retention.service.js';
import { MeetupGuestService } from '../../src/modules/rsvp/meetup/meetup-guest.service.js';
import { MeetupMediaGateContributor } from '../../src/modules/rsvp/meetup/meetup-media.gate.js';
import { MeetupMediaGateRegistry } from '../../src/modules/event/access/meetup-media-gate.registry.js';
import { MeetupGuestStore } from '../../src/modules/rsvp/meetup/meetup-guest.store.js';
import { RsvpStore } from '../../src/modules/rsvp/rsvp.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 8,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const HOUR = 3_600_000;
const CODE = '123456';

const answer = (
  value: 'going' | 'maybe' | 'declined',
  plusOnes = 0,
  plusOneNames: string[] = [],
) => ({
  answer: value,
  plusOnes,
  plusOneNames,
  answers: [],
});

describe('a Meetup’s RSVPs (RSVP-6 – RSVP-9)', () => {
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
      // TASK-174: the columns the store now reads, and the broadcast CHECK it rebuilds.
      await new CreateOrganizerBroadcasts1789007700000().up(runner);
      await new BroadcastSegments1789009800000().up(runner);
      await new MeetupInvitations1789012540000().up(runner);
      await new MeetupGuestUploads1789012550000().up(runner);
      // TASK-223: the check-in columns the entity now selects.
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

  async function seedMeetup(
    startsInHours = 96,
  ): Promise<{ eventId: string; organizer: string; startsAt: Date }> {
    const organizer = randomUUID();
    const startsAt = new Date(Date.now() + startsInHours * HOUR);
    const [event] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO events (type, status, organizer_user_id, title, starts_at, duration_min,
                           timezone, currency, published_at, address, directions)
       VALUES ('meetup', 'published', $1, 'Supper', $2, 90, 'Europe/Berlin', 'EUR', now(),
               '1 Queen St W', 'By the fountain')
       RETURNING id`,
      [organizer, startsAt],
    );
    return { eventId: event!.id, organizer, startsAt };
  }

  function world(event: { eventId: string; organizer: string; startsAt: Date }) {
    const participants: MeetupParticipantGuest[] = [];
    const flags: Record<string, boolean> = { meetup_rsvp: true };
    // TASK-258c: a paid Meetup, for the tests that turn it on.
    const paid = { value: false };
    const facts = () => ({
      eventId: event.eventId,
      type: 'meetup' as const,
      status: 'published' as const,
      groupId: null,
      organizerUserId: event.organizer,
      title: 'Supper',
      startsAt: event.startsAt,
      durationMin: 90,
      timezone: 'Europe/Berlin',
      cancelReason: null,
      isPaid: paid.value,
      currency: 'EUR',
    });
    const events = {
      factsFor: vi.fn(async (id: string) => (id === event.eventId ? facts() : undefined)),
      visibleTo: vi.fn(async (_viewer: string | null, id: string) =>
        id === event.eventId ? facts() : undefined,
      ),
      roleOf: vi.fn(async (userId: string) => (userId === event.organizer ? 'editor' : 'none')),
    };
    const config: Record<string, unknown> = {
      'rsvp.plus_ones_max': 2,
      'rsvp.max_guests_per_rsvp': 5,
      'event.share_link_rsvp': true,
      'rsvp.guest_pass_days': 30,
      'rsvp.guest_retention_days': 30,
      'rsvp.max_capacity': 1000,
      'rsvp.answer_max_length': 500,
    };
    const audit = { record: vi.fn(async (_entry: { action: string }, _m?: unknown) => undefined) };
    const sent: string[] = [];
    const challenges = {
      start: vi.fn(async (input: { email: string }) => {
        sent.push(input.email);
        return { kind: 'sent' as const, expiresInMinutes: 10 };
      }),
      verify: vi.fn(async (input: { code: string }) => (input.code === CODE ? 'ok' : 'wrong')),
    };
    const rsvps = new RsvpStore(dataSource);
    const guests = new MeetupGuestStore(dataSource);
    const service = new MeetupGuestService(
      dataSource,
      rsvps,
      guests,
      events as never,
      { meetupParticipants: async () => participants } as never,
      { isOn: async (key: string) => flags[key] ?? false } as never,
      { get: async (key: string) => config[key] } as never,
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
      audit as never,
      {
        seal: (_field: string, value: string) => ({
          envelope: Buffer.from(value),
          index: value.trim().toLowerCase(),
        }),
        open: (_field: string, envelope: Buffer) => envelope.toString(),
      } as never,
      challenges as never,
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
    const retention = new MeetupGuestRetention(
      guests,
      events as never,
      { get: async (key: string) => config[key] } as never,
    );
    const host = { userId: event.organizer, entitlement: {} as never, flags: {} };
    const setSettings = async (overrides: Record<string, unknown>) =>
      service.setSettings(host as never, event.eventId, {
        capacity: null,
        maxGuests: 2,
        questions: [],
        options: {
          allowMaybe: true,
          approvalRequired: false,
          plusOneNamesRequired: false,
          shareLinkRsvp: true,
          hideGuestList: false,
          hideGuestCount: false,
          remindersEnabled: true,
          guestUploads: true,
        },
        ...overrides,
      } as never);
    return {
      service,
      guests,
      participants,
      flags,
      paid,
      config,
      audit,
      challenges,
      sent,
      setSettings,
      retention,
    };
  }

  it('takes Going on a paid Meetup only as a ticket, and places the buyer (TASK-258c)', async () => {
    const event = await seedMeetup();
    const w = world(event);
    w.paid.value = true;
    w.flags['meetup_tickets'] = true;
    const buyer = randomUUID();
    await expect(
      w.service.answerAsUser(buyer, event.eventId, answer('going'), {}),
    ).rejects.toMatchObject({ reason: 'ticket_required' });
    // Maybe is still free to say.
    expect((await w.service.answerAsUser(buyer, event.eventId, answer('maybe'), {})).status).toBe(
      'maybe',
    );
    // A settled order of three places the buyer and two plus-ones.
    await dataSource.transaction(async (manager) =>
      w.service.placeTicketHolder(manager, event.eventId, buyer, 3, new Date()),
    );
    const placed = await w.guests.byUser(event.eventId, buyer);
    expect(placed).toMatchObject({ status: 'going', plusOnes: 2 });
    // A full refund takes them off.
    await dataSource.transaction(async (manager) =>
      w.service.placeTicketHolder(manager, event.eventId, buyer, 0, new Date()),
    );
    expect((await w.guests.byUser(event.eventId, buyer))?.status).toBe('declined');
    // Off, a paid Meetup answers as before.
    w.flags['meetup_tickets'] = false;
    const free = randomUUID();
    expect((await w.service.answerAsUser(free, event.eventId, answer('going'), {})).status).toBe(
      'going',
    );
  });

  it('asks for approval before a paid Meetup ticket, and refunds a guest who leaves (TASK-264)', async () => {
    const event = await seedMeetup();
    const w = world(event);
    w.paid.value = true;
    w.flags['meetup_tickets'] = true;
    await w.setSettings({
      options: {
        allowMaybe: true,
        approvalRequired: true,
        plusOneNamesRequired: false,
        shareLinkRsvp: true,
        hideGuestList: false,
        hideGuestCount: false,
      },
    });
    const left: string[] = [];
    w.service.onPaidPlaceLeft(async (_eventId, userId) => {
      left.push(userId);
    });
    const buyer = randomUUID();
    // With approval on, Going asks the hosts first rather than demanding a ticket.
    expect((await w.service.answerAsUser(buyer, event.eventId, answer('going'), {})).status).toBe(
      'pending_approval',
    );
    expect(await w.service.mayBuyTicket(event.eventId, buyer)).toBe(false);
    const row = await w.guests.byUser(event.eventId, buyer);
    await w.service.decide(event.organizer, event.eventId, row!.id, 'approve');
    expect(await w.service.mayBuyTicket(event.eventId, buyer)).toBe(true);
    // The settled order makes them Going; Can't go then refunds them.
    await dataSource.transaction(async (manager) =>
      w.service.placeTicketHolder(manager, event.eventId, buyer, 1, new Date()),
    );
    await w.service.answerAsUser(buyer, event.eventId, answer('declined'), {});
    expect(left).toEqual([buyer]);
    // A stranger who never asked cannot buy.
    expect(await w.service.mayBuyTicket(event.eventId, randomUUID())).toBe(false);
  });

  it('fills capacity, queues the rest, and promotes FIFO when a place frees', async () => {
    const event = await seedMeetup();
    const w = world(event);
    await w.setSettings({ capacity: 2 });
    const people = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const statuses: string[] = [];
    for (const person of people) {
      statuses.push(
        (await w.service.answerAsUser(person, event.eventId, answer('going'), {})).status,
      );
    }
    expect(statuses).toEqual(['going', 'going', 'waitlist', 'waitlist']);
    expect(
      (await w.service.mine({ kind: 'user', userId: people[3]! }, event.eventId))?.waitlistPosition,
    ).toBe(2);

    await w.service.answerAsUser(people[0]!, event.eventId, answer('declined'), {});
    expect(
      (await w.service.mine({ kind: 'user', userId: people[2]! }, event.eventId))?.status,
    ).toBe('going');
    expect(
      (await w.service.mine({ kind: 'user', userId: people[3]! }, event.eventId))?.waitlistPosition,
    ).toBe(1);
  });

  it('lets a visitor prove an email, answer, and change it with the guest pass — one guest per address', async () => {
    const event = await seedMeetup();
    const w = world(event);
    expect(
      await w.service.startEmailCode(
        event.eventId,
        { email: 'ana@example.com', name: 'Ana' },
        '203.0.113.7',
      ),
    ).toEqual({ sent: true });
    await expect(
      w.service.verifyEmailCode(
        event.eventId,
        { email: 'ana@example.com', code: '000000', name: 'Ana', answer: answer('going') },
        {},
      ),
    ).rejects.toMatchObject({ reason: 'invalid' });
    const first = await w.service.verifyEmailCode(
      event.eventId,
      { email: 'ana@example.com', code: CODE, name: 'Ana', answer: answer('maybe') },
      {},
    );
    expect(first.guest.status).toBe('maybe');
    expect(first.pass.length).toBeGreaterThanOrEqual(32);

    const changed = await w.service.answerWithPass(
      first.pass,
      event.eventId,
      answer('going', 1),
      {},
    );
    expect(changed).toMatchObject({ guestId: first.guest.guestId, status: 'going', plusOnes: 1 });

    // The same address, verified again in another browser: the same guest, a new pass.
    const again = await w.service.verifyEmailCode(
      event.eventId,
      { email: ' ANA@example.com', code: CODE, name: 'Ana L.', answer: answer('going', 1) },
      {},
    );
    expect(again.guest.guestId).toBe(first.guest.guestId);
    const [row] = await dataSource.query<{ count: string; pass_hash: string }[]>(
      `SELECT count(*) OVER () AS count, pass_hash FROM event_guests WHERE event_id = $1`,
      [event.eventId],
    );
    expect(row?.count).toBe('1');
    expect(row?.pass_hash).toMatch(/^[0-9a-f]{64}$/u);
    // The pass is stored hashed: the plaintext is nowhere in the row.
    expect(row?.pass_hash).not.toContain(again.pass);
    await expect(
      w.service.answerWithPass(first.pass, event.eventId, answer('declined'), {}),
    ).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('holds a place for a guest awaiting approval; approve, decline, admit', async () => {
    const event = await seedMeetup();
    const w = world(event);
    await w.setSettings({
      capacity: 1,
      options: {
        allowMaybe: true,
        approvalRequired: true,
        plusOneNamesRequired: false,
        shareLinkRsvp: true,
        hideGuestList: false,
        hideGuestCount: false,
      },
    });
    const [a, b] = [randomUUID(), randomUUID()];
    expect((await w.service.answerAsUser(a, event.eventId, answer('going'), {})).status).toBe(
      'pending_approval',
    );
    expect((await w.service.answerAsUser(b, event.eventId, answer('going'), {})).status).toBe(
      'waitlist',
    );

    const list = await w.service.hostList(event.organizer, event.eventId);
    const pending = list.items.find((item) => item.status === 'pending_approval');
    expect(list.counts).toMatchObject({
      pendingApproval: 1,
      waitlist: 1,
      placesTaken: 1,
      capacity: 1,
    });

    await w.service.decide(event.organizer, event.eventId, pending!.id, 'decline');
    // b is promoted — and, never approved, waits for the hosts holding the place.
    const bRow = (await w.service.hostList(event.organizer, event.eventId)).items.find((item) =>
      item.name.startsWith(`Person ${b.slice(0, 4)}`),
    );
    expect(bRow?.status).toBe('pending_approval');
    await w.service.decide(event.organizer, event.eventId, bRow!.id, 'approve');
    expect((await w.service.mine({ kind: 'user', userId: b }, event.eventId))?.status).toBe(
      'approved',
    );

    const c = randomUUID();
    await w.service.answerAsUser(c, event.eventId, answer('going'), {});
    const cRow = (await w.service.hostList(event.organizer, event.eventId)).items.find(
      (item) => item.status === 'waitlist',
    );
    await w.service.decide(event.organizer, event.eventId, cRow!.id, 'admit');
    const after = await w.service.hostList(event.organizer, event.eventId);
    expect(after.counts.placesTaken).toBe(2);
    expect(w.audit.record.mock.calls.map(([entry]) => entry.action)).toEqual(
      expect.arrayContaining([
        'rsvp.meetup_guest.decline',
        'rsvp.meetup_guest.approve',
        'rsvp.meetup_guest.admit',
      ]),
    );
    // Only the hosts decide.
    await expect(
      w.service.decide(randomUUID(), event.eventId, cRow!.id, 'decline'),
    ).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('applies the settings: a raised capacity, a refused lowering, Maybe off, +1 names, the deadline', async () => {
    const event = await seedMeetup();
    const w = world(event);
    await w.setSettings({ capacity: 1 });
    const [a, b] = [randomUUID(), randomUUID()];
    await w.service.answerAsUser(a, event.eventId, answer('going', 1), {}).catch(() => undefined);
    await w.service.answerAsUser(a, event.eventId, answer('going'), {});
    expect((await w.service.answerAsUser(b, event.eventId, answer('going'), {})).status).toBe(
      'waitlist',
    );
    await w.setSettings({ capacity: 2 });
    expect((await w.service.mine({ kind: 'user', userId: b }, event.eventId))?.status).toBe(
      'going',
    );
    await expect(w.setSettings({ capacity: 1 })).rejects.toMatchObject({
      reason: 'capacity_below_headcount',
    });

    await w.setSettings({
      capacity: 5,
      options: {
        allowMaybe: false,
        approvalRequired: false,
        plusOneNamesRequired: true,
        shareLinkRsvp: true,
        hideGuestList: false,
        hideGuestCount: false,
      },
    });
    const c = randomUUID();
    await expect(
      w.service.answerAsUser(c, event.eventId, answer('maybe'), {}),
    ).rejects.toMatchObject({ reason: 'invalid' });
    await expect(
      w.service.answerAsUser(c, event.eventId, answer('going', 1), {}),
    ).rejects.toMatchObject({ reason: 'invalid' });
    expect(
      (await w.service.answerAsUser(c, event.eventId, answer('going', 1, ['Femi']), {}))
        .plusOneNames,
    ).toEqual(['Femi']);
    await expect(
      w.service.answerAsUser(c, event.eventId, answer('going', 3, ['x', 'y', 'z']), {}),
    ).rejects.toMatchObject({
      reason: 'invalid',
    });

    // A deadline before the window opened is refused, not a database error.
    await expect(
      w.setSettings({ capacity: 5, closesAt: new Date(Date.now() - HOUR).toISOString() }),
    ).rejects.toMatchObject({ reason: 'invalid' });
    // Time passes: the window moves into the past.
    await dataSource.query(
      `UPDATE event_rsvp_settings SET opens_at = now() - interval '2 hours',
                                      closes_at = now() - interval '1 hour' WHERE event_id = $1`,
      [event.eventId],
    );
    await expect(
      w.service.answerAsUser(randomUUID(), event.eventId, answer('going'), {}),
    ).rejects.toMatchObject({
      reason: 'rsvp_closed',
    });
  });

  it('counts accepted cost-share participants against capacity', async () => {
    const event = await seedMeetup();
    const w = world(event);
    w.participants.push(
      { participantId: randomUUID(), userId: null, name: 'Ola', status: 'going' },
      { participantId: randomUUID(), userId: null, name: 'Pat', status: 'sent' },
    );
    await w.setSettings({ capacity: 2 });
    expect(
      (await w.service.answerAsUser(randomUUID(), event.eventId, answer('going'), {})).status,
    ).toBe('going');
    expect(
      (await w.service.answerAsUser(randomUUID(), event.eventId, answer('going'), {})).status,
    ).toBe('waitlist');
    const list = await w.service.hostList(event.organizer, event.eventId);
    expect(
      list.items.filter((item) => item.source === 'participant').map((item) => item.status),
    ).toEqual(['going', 'sent']);
  });

  it('shows the address to those who answered, and to nobody else', async () => {
    const event = await seedMeetup();
    const w = world(event);
    const guest = randomUUID();
    expect(await w.service.seesAddress(event.eventId, { kind: 'user', userId: guest })).toBe(false);
    await w.service.answerAsUser(guest, event.eventId, answer('maybe'), {});
    expect(await w.service.seesAddress(event.eventId, { kind: 'user', userId: guest })).toBe(true);
    await w.service.answerAsUser(guest, event.eventId, answer('declined'), {});
    expect(await w.service.seesAddress(event.eventId, { kind: 'user', userId: guest })).toBe(false);
    expect(
      await w.service.seesAddress(event.eventId, { kind: 'user', userId: event.organizer }),
    ).toBe(true);
    expect(await w.service.seesAddress(event.eventId, null)).toBe(false);
    const visitor = await w.service.verifyEmailCode(
      event.eventId,
      { email: 'ben@example.com', code: CODE, name: 'Ben', answer: answer('going') },
      {},
    );
    expect(await w.service.seesAddress(event.eventId, { kind: 'pass', pass: visitor.pass })).toBe(
      true,
    );
    expect(await w.service.seesAddress(event.eventId, { kind: 'pass', pass: 'x'.repeat(43) })).toBe(
      false,
    );
  });

  it('gives the last place to exactly one of many concurrent answers', async () => {
    // Three rounds of ten, each a fresh Meetup with one place: a race that
    // slips through once in a while is still caught.
    for (let round = 0; round < 3; round += 1) {
      const event = await seedMeetup();
      const w = world(event);
      await w.setSettings({ capacity: 1 });
      const results = await Promise.all(
        Array.from({ length: 10 }, async () =>
          w.service.answerAsUser(randomUUID(), event.eventId, answer('going'), {}),
        ),
      );
      expect(
        results.filter((result) => result.status === 'going'),
        `round ${round}`,
      ).toHaveLength(1);
      expect(results.filter((result) => result.status === 'waitlist')).toHaveLength(9);
    }
  });

  it('erases visitors after the event ended, keeps accounts, and is a 404 while the flag is off', async () => {
    const event = await seedMeetup(-24 * 40);
    const w = world(event);
    // Answer while open: the deadline is in the past for this event, so write the rows directly.
    await dataSource.query(
      `INSERT INTO event_guests (event_id, user_id, name, email_encrypted, email_index, status)
       VALUES ($1, NULL, 'Ana', 'x', 'ana@example.com', 'going'),
              ($1, $2, 'Ben', NULL, NULL, 'going')`,
      [event.eventId, randomUUID()],
    );
    const swept = await w.retention.sweep(new Date());
    expect(swept).toMatchObject({ events: 1, guests: 1 });
    const [left] = await dataSource.query<{ count: string }[]>(
      `SELECT count(*) FROM event_guests WHERE event_id = $1`,
      [event.eventId],
    );
    expect(left?.count).toBe('1');

    const open = await seedMeetup();
    const closed = world(open);
    closed.flags.meetup_rsvp = false;
    await expect(
      closed.service.answerAsUser(randomUUID(), open.eventId, answer('going'), {}),
    ).rejects.toMatchObject({
      reason: 'not_found',
    });
    expect((await closed.service.publicView(null, open.eventId)).open).toBe(false);
  });

  it('keeps the hosts’ photo switch, and lets only guests who answered add photos (TASK-175)', async () => {
    const event = await seedMeetup();
    const w = world(event);
    const going = randomUUID();
    const declined = randomUUID();
    await w.service.answerAsUser(going, event.eventId, answer('going'), {});
    await w.service.answerAsUser(declined, event.eventId, answer('declined'), {});
    const gate = new MeetupMediaGateContributor(
      new MeetupMediaGateRegistry(),
      { factsFor: async () => ({ type: 'meetup' }) } as never,
      { meetupParticipants: async () => w.participants } as never,
      { isOn: async () => true } as never,
      new RsvpStore(dataSource),
      w.guests,
    );
    expect(await gate.decide(going, event.eventId)).toBe('allow');
    expect(await gate.decide(declined, event.eventId)).toBe('deny');
    expect(await gate.decide(randomUUID(), event.eventId)).toBe('deny');

    const saved = await w.setSettings({
      options: {
        allowMaybe: true,
        approvalRequired: false,
        plusOneNamesRequired: false,
        shareLinkRsvp: true,
        hideGuestList: false,
        hideGuestCount: false,
        remindersEnabled: true,
        guestUploads: false,
      },
    });
    expect(saved.options.guestUploads).toBe(false);
    expect(
      (await w.service.settingsView(event.organizer, event.eventId)).options.guestUploads,
    ).toBe(false);
    expect(await gate.decide(going, event.eventId)).toBe('deny');
  });
});
