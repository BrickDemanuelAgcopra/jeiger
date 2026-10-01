/**
 * P48 · TASK-048 — responding to an event (`RSVP-1`; feature map §14 row 1).
 *
 * The acceptance criteria are the first three `describe`s:
 *
 * - **capacity enforcement** — a Yes counts `1 + guests`, a Maybe counts
 *   nothing, the last place goes to one person, an organizer cannot overfill,
 *   and capacity cannot be lowered below the people already coming;
 * - **deadline** — refused before RSVPs open and from the deadline on, a
 *   started event refuses everything, and cancelling still works past the
 *   deadline;
 * - **plus-one limit** — the event's `max_guests`, the platform ceiling
 *   `rsvp.max_guests_per_rsvp`, and an organizer's guest edit bound by both.
 *
 * Then the status moves, answers and the after-commit side effects. The
 * database half — the advisory lock racing two last-place RSVPs — is
 * `test/integration/rsvp.integration.test.ts`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  actor,
  ALICE,
  BOB,
  CAROL,
  EVENT,
  harness,
  NOW,
  ORGANIZER,
  person,
  refusal,
  STARTS,
  STRANGER,
  type Harness,
} from './support/rsvp-fakes.js';

let h: Harness;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  h = harness();
});

const yes = (guests = 0) => ({ response: 'going' as const, guests, answers: [] });
const maybe = (guests = 0) => ({ response: 'maybe' as const, guests, answers: [] });

describe('capacity enforcement', () => {
  it('counts a Yes as one plus its guests and refuses the Yes that would overfill', async () => {
    await h.open({ capacity: 4, maxGuests: 2 });
    await h.rsvps.respond(actor(ALICE), EVENT, yes(2), NOW);

    const full = await refusal(() => h.rsvps.respond(actor(BOB), EVENT, yes(1), NOW));
    expect(full.reason).toBe('capacity_reached');
    expect(full.details).toMatchObject({ capacity: 4, placesLeft: 1 });

    // One place is left, and one person takes it.
    await expect(h.rsvps.respond(actor(BOB), EVENT, yes(0), NOW)).resolves.toMatchObject({
      status: 'going',
    });
    expect((await refusal(() => h.rsvps.respond(actor(CAROL), EVENT, yes(), NOW))).reason).toBe(
      'capacity_reached',
    );
  });

  it('lets a Maybe through a full event, and refuses it turning into a Yes', async () => {
    await h.open({ capacity: 1 });
    await h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW);

    await expect(h.rsvps.respond(actor(BOB), EVENT, maybe(), NOW)).resolves.toMatchObject({
      status: 'maybe',
    });
    expect((await refusal(() => h.rsvps.respond(actor(BOB), EVENT, yes(), NOW))).reason).toBe(
      'capacity_reached',
    );
  });

  it('does not count a person against themselves when they change their guests', async () => {
    await h.open({ capacity: 3, maxGuests: 2 });
    await h.rsvps.respond(actor(ALICE), EVENT, yes(0), NOW);
    await expect(h.rsvps.respond(actor(ALICE), EVENT, yes(2), NOW)).resolves.toMatchObject({
      guests: 2,
    });
  });

  it('frees the place when somebody cancels', async () => {
    await h.open({ capacity: 1 });
    await h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW);
    await h.rsvps.cancel(ALICE, EVENT, NOW);
    await expect(h.rsvps.respond(actor(BOB), EVENT, yes(), NOW)).resolves.toMatchObject({
      status: 'going',
    });
  });

  it('holds an organizer to capacity too (the override is P86’s)', async () => {
    await h.open({ capacity: 1 });
    await h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW);
    expect(
      (await refusal(() => h.rsvps.add(actor(ORGANIZER), EVENT, { userId: BOB, guests: 0 }, NOW)))
        .reason,
    ).toBe('capacity_reached');
  });

  it('bounds an event with no capacity of its own by rsvp.max_capacity', async () => {
    h.config['rsvp.max_capacity'] = 2;
    await h.open({ capacity: null }, null);
    await h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW);
    await h.rsvps.respond(actor(BOB), EVENT, yes(), NOW);
    expect((await refusal(() => h.rsvps.respond(actor(CAROL), EVENT, yes(), NOW))).reason).toBe(
      'capacity_reached',
    );
  });

  it('refuses a capacity below the people already coming', async () => {
    await h.open({ capacity: 10, maxGuests: 2 });
    await h.rsvps.respond(actor(ALICE), EVENT, yes(2), NOW);
    const lowered = await refusal(() => h.open({ capacity: 2, maxGuests: 2 }));
    expect(lowered.reason).toBe('capacity_below_headcount');
    expect(lowered.details).toMatchObject({ headcount: 3 });
    await expect(h.open({ capacity: 3, maxGuests: 2 })).resolves.toMatchObject({ placesLeft: 0 });
  });

  it('takes the event lock before every write that can move the headcount', async () => {
    await h.open({ capacity: 5 });
    const before = h.store.locks;
    await h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW);
    await h.rsvps.setGuests(actor(ORGANIZER), EVENT, ALICE, 1, NOW);
    await h.rsvps.cancel(ALICE, EVENT, NOW);
    await h.rsvps.add(actor(ORGANIZER), EVENT, { userId: BOB, guests: 0 }, NOW);
    await h.rsvps.remove(actor(ORGANIZER), EVENT, BOB, NOW);
    expect(h.store.locks - before).toBe(5);
  });

  it('fills exactly to capacity with a crowd', async () => {
    await h.open({ capacity: 10, maxGuests: 0 });
    const outcomes = [];
    for (let n = 1; n <= 12; n += 1) {
      // Sequential on purpose: the fake store has no lock, so order is the race.
      // oxlint-disable-next-line no-await-in-loop
      const outcome = await h.rsvps.respond(actor(person(n)), EVENT, yes(), NOW).then(
        () => 'ok',
        (error: { reason: string }) => error.reason,
      );
      outcomes.push(outcome);
    }
    expect(outcomes.filter((outcome) => outcome === 'ok')).toHaveLength(10);
    expect(outcomes.slice(10)).toEqual(['capacity_reached', 'capacity_reached']);
    expect(await h.store.headcount(EVENT)).toBe(10);
  });
});

describe('deadline and window', () => {
  it('refuses an RSVP before RSVPs open', async () => {
    const opensAt = new Date(NOW.getTime() + 3_600_000).toISOString();
    await h.open({ opensAt });
    const early = await refusal(() => h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW));
    expect(early.reason).toBe('rsvp_not_yet_open');
    expect(early.details).toMatchObject({ opensAt });
  });

  it('accepts an RSVP up to the deadline and refuses it from the deadline on', async () => {
    const closesAt = new Date(NOW.getTime() + 60_000);
    await h.open({ closesAt: closesAt.toISOString() });

    await expect(
      h.rsvps.respond(actor(ALICE), EVENT, yes(), new Date(closesAt.getTime() - 1)),
    ).resolves.toMatchObject({ status: 'going' });
    expect((await refusal(() => h.rsvps.respond(actor(BOB), EVENT, yes(), closesAt))).reason).toBe(
      'rsvp_closed',
    );
    // A change of mind after the deadline is refused as well…
    expect(
      (await refusal(() => h.rsvps.respond(actor(ALICE), EVENT, maybe(), closesAt))).reason,
    ).toBe('rsvp_closed');
    // …but giving the place back is not (q261).
    await expect(h.rsvps.cancel(ALICE, EVENT, closesAt)).resolves.toMatchObject({
      status: 'not_going',
    });
  });

  it('defaults the deadline to the event’s start, and refuses one after it', async () => {
    const view = await h.open();
    expect(view.closesAt).toBe(STARTS.toISOString());
    expect(
      (await refusal(() => h.open({ closesAt: new Date(STARTS.getTime() + 1).toISOString() })))
        .reason,
    ).toBe('invalid');
  });

  it('refuses every attendee change once the event has started', async () => {
    await h.open();
    await h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW);
    expect((await refusal(() => h.rsvps.cancel(ALICE, EVENT, STARTS))).reason).toBe('rsvp_closed');
    expect(
      (
        await refusal(() =>
          h.rsvps.add(actor(ORGANIZER), EVENT, { userId: BOB, guests: 0 }, STARTS),
        )
      ).reason,
    ).toBe('rsvp_closed');
  });

  it('lets an organizer add somebody after the deadline (q262)', async () => {
    const closesAt = new Date(NOW.getTime() + 60_000);
    await h.open({ closesAt: closesAt.toISOString() });
    await expect(
      h.rsvps.add(
        actor(ORGANIZER),
        EVENT,
        { userId: BOB, guests: 0 },
        new Date(closesAt.getTime() + 1),
      ),
    ).resolves.toMatchObject({ status: 'going' });
  });

  it('takes no RSVP on an event that never opened them, or is not published', async () => {
    expect((await refusal(() => h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW))).reason).toBe(
      'rsvp_not_open',
    );
    await h.open();
    h.events.set({ status: 'cancelled' });
    expect((await refusal(() => h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW))).reason).toBe(
      'rsvp_not_open',
    );
  });
});

describe('plus-one limit', () => {
  it('refuses more guests than the event allows', async () => {
    await h.open({ maxGuests: 1 });
    const over = await refusal(() => h.rsvps.respond(actor(ALICE), EVENT, yes(2), NOW));
    expect(over.reason).toBe('too_many_guests');
    expect(over.details).toMatchObject({ limit: 1 });
    await expect(h.rsvps.respond(actor(ALICE), EVENT, yes(1), NOW)).resolves.toMatchObject({
      guests: 1,
    });
  });

  it('holds a Maybe to the same limit', async () => {
    await h.open({ maxGuests: 0 });
    expect((await refusal(() => h.rsvps.respond(actor(ALICE), EVENT, maybe(1), NOW))).reason).toBe(
      'too_many_guests',
    );
  });

  it('applies the platform ceiling even where settings allow more', async () => {
    await h.open({ maxGuests: 5 });
    h.config['rsvp.max_guests_per_rsvp'] = 2;
    const over = await refusal(() => h.rsvps.respond(actor(ALICE), EVENT, yes(3), NOW));
    expect(over).toMatchObject({ reason: 'too_many_guests', details: { limit: 2 } });
  });

  it('refuses settings whose guest limit is above the platform ceiling', async () => {
    h.config['rsvp.max_guests_per_rsvp'] = 3;
    expect((await refusal(() => h.open({ maxGuests: 4 }))).reason).toBe('too_many_guests');
  });

  it('bounds an organizer’s guest edit by the limit and by capacity', async () => {
    await h.open({ capacity: 3, maxGuests: 2 });
    await h.rsvps.respond(actor(ALICE), EVENT, yes(0), NOW);
    await h.rsvps.respond(actor(BOB), EVENT, yes(0), NOW);

    expect(
      (await refusal(() => h.rsvps.setGuests(actor(ORGANIZER), EVENT, ALICE, 3, NOW))).reason,
    ).toBe('too_many_guests');
    expect(
      (await refusal(() => h.rsvps.setGuests(actor(ORGANIZER), EVENT, ALICE, 2, NOW))).reason,
    ).toBe('capacity_reached');
    await expect(h.rsvps.setGuests(actor(ORGANIZER), EVENT, ALICE, 1, NOW)).resolves.toMatchObject({
      guests: 1,
    });
  });
});

describe('status moves and management', () => {
  it('creates one RSVP per person and changes it in place', async () => {
    await h.open();
    const first = await h.rsvps.respond(actor(ALICE), EVENT, maybe(), NOW);
    const second = await h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW);
    expect(second.id).toBe(first.id);
    expect(h.store.rows).toHaveLength(1);
    expect(await h.rsvps.mine(ALICE, EVENT)).toMatchObject({ status: 'going' });
  });

  it('keeps a removed attendee off, until an organizer adds them back', async () => {
    await h.open();
    await h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW);
    await h.rsvps.remove(actor(ORGANIZER), EVENT, ALICE, NOW);

    expect((await refusal(() => h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW))).reason).toBe(
      'illegal_transition',
    );
    expect((await refusal(() => h.rsvps.cancel(ALICE, EVENT, NOW))).reason).toBe(
      'illegal_transition',
    );
    await expect(
      h.rsvps.add(actor(ORGANIZER), EVENT, { userId: ALICE, guests: 0 }, NOW),
    ).resolves.toMatchObject({ status: 'going' });
    expect(h.store.rows[0]).toMatchObject({ addedBy: ORGANIZER, removedBy: null });
  });

  it('answers 404 to a person who cannot see the event, and to a non-editor managing it', async () => {
    await h.open();
    expect((await refusal(() => h.rsvps.respond(actor(STRANGER), EVENT, yes(), NOW))).reason).toBe(
      'not_found',
    );
    expect(
      (await refusal(() => h.rsvps.add(actor(ALICE), EVENT, { userId: BOB, guests: 0 }, NOW)))
        .reason,
    ).toBe('not_found');
    expect((await refusal(() => h.rsvps.remove(actor(BOB), EVENT, ALICE, NOW))).reason).toBe(
      'not_found',
    );
    expect((await refusal(() => h.rsvps.mine(ALICE, EVENT))).reason).toBe('not_found');
  });

  it('refuses to add an account that cannot see the event or has no profile', async () => {
    await h.open();
    expect(
      (
        await refusal(() =>
          h.rsvps.add(actor(ORGANIZER), EVENT, { userId: STRANGER, guests: 0 }, NOW),
        )
      ).details,
    ).toMatchObject({ field: 'userId' });
    expect(
      (
        await refusal(() =>
          h.rsvps.add(actor(ORGANIZER), EVENT, { userId: person(77), guests: 0 }, NOW),
        )
      ).reason,
    ).toBe('invalid');
  });

  it('refuses kinds attended by invitation (q258)', async () => {
    h.events.set({ type: 'meetup' });
    expect((await refusal(() => h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW))).reason).toBe(
      'event_not_rsvpable',
    );
  });

  it('writes an audit row for each organizer change, without the answers', async () => {
    await h.open();
    h.audit.record.mockClear();
    await h.rsvps.add(actor(ORGANIZER), EVENT, { userId: BOB, guests: 1 }, NOW);
    await h.rsvps.setGuests(actor(ORGANIZER), EVENT, BOB, 0, NOW);
    await h.rsvps.remove(actor(ORGANIZER), EVENT, BOB, NOW);
    expect(h.audit.record.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      expect.objectContaining({
        action: 'rsvp.attendee.add',
        after: { userId: BOB, status: 'going', guests: 1 },
      }),
      expect.objectContaining({ action: 'rsvp.attendee.guests' }),
      expect.objectContaining({ action: 'rsvp.attendee.remove' }),
    ]);
  });
});

describe('answers', () => {
  const questions = [
    { id: 'diet', type: 'text' as const, label: 'Dietary needs?', required: true },
    {
      id: 'size',
      type: 'dropdown' as const,
      label: 'Shirt',
      required: false,
      options: ['S', 'M'],
    },
    {
      id: 'photo',
      type: 'radio' as const,
      label: 'Photos ok?',
      required: false,
      options: ['yes', 'no'],
    },
  ];

  it('requires required answers and checks choices', async () => {
    await h.open({ questions });
    expect((await refusal(() => h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW))).reason).toBe(
      'answer_required',
    );
    const badChoice = {
      response: 'going' as const,
      guests: 0,
      answers: [
        { questionId: 'diet', value: 'none' },
        { questionId: 'size', value: 'XL' },
      ],
    };
    expect((await refusal(() => h.rsvps.respond(actor(ALICE), EVENT, badChoice, NOW))).reason).toBe(
      'invalid',
    );
    const unknown = { ...yes(), answers: [{ questionId: 'nope', value: 'x' }] };
    expect((await refusal(() => h.rsvps.respond(actor(ALICE), EVENT, unknown, NOW))).reason).toBe(
      'invalid',
    );
    const view = await h.rsvps.respond(
      actor(ALICE),
      EVENT,
      {
        response: 'going',
        guests: 0,
        answers: [
          { questionId: 'diet', value: '  vegan ' },
          { questionId: 'photo', value: 'yes' },
        ],
      },
      NOW,
    );
    expect(view.answers).toEqual([
      { questionId: 'diet', value: 'vegan' },
      { questionId: 'photo', value: 'yes' },
    ]);
  });

  it('bounds an answer by rsvp.answer_max_length', async () => {
    h.config['rsvp.answer_max_length'] = 20;
    await h.open({ questions: [{ ...questions[0]!, required: false }] });
    const long = { ...yes(), answers: [{ questionId: 'diet', value: 'x'.repeat(21) }] };
    expect(
      (await refusal(() => h.rsvps.respond(actor(ALICE), EVENT, long, NOW))).details,
    ).toMatchObject({ limit: 20 });
  });
});

describe('after commit', () => {
  it('publishes rsvp.updated, confirms a new status, and schedules reminders', async () => {
    await h.open();
    await h.rsvps.respond(actor(ALICE), EVENT, yes(1), NOW);

    expect(h.bus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'rsvp.updated',
        payload: { eventId: EVENT, userId: ALICE, status: 'going', guests: 1 },
      }),
    );
    expect(h.notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'events.rsvp_confirmed',
        recipients: [{ userId: ALICE }],
        variables: expect.objectContaining({
          response: 'Yes',
          guests: 1,
          eventUrl: `/events/${EVENT}`,
        }),
      }),
    );
    // A day and an hour before the start.
    expect(h.queues.add).toHaveBeenCalledTimes(2);
  });

  it('does not re-confirm a guest-count change, and confirms nothing on cancel', async () => {
    await h.open();
    await h.rsvps.respond(actor(ALICE), EVENT, yes(0), NOW);
    h.notifications.trigger.mockClear();
    await h.rsvps.respond(actor(ALICE), EVENT, yes(1), NOW);
    await h.rsvps.cancel(ALICE, EVENT, NOW);
    expect(h.notifications.trigger).not.toHaveBeenCalled();
  });

  it('still answers when the bus and the notification engine are down', async () => {
    await h.open();
    h.bus.publish.mockRejectedValue(new Error('redis down'));
    h.notifications.trigger.mockRejectedValue(new Error('queue down'));
    h.queues.add.mockRejectedValue(new Error('queue down'));
    await expect(h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW)).resolves.toMatchObject({
      status: 'going',
    });
  });

  it('cancelling twice is a no-op the second time', async () => {
    await h.open();
    await h.rsvps.respond(actor(ALICE), EVENT, yes(), NOW);
    await h.rsvps.cancel(ALICE, EVENT, NOW);
    h.bus.publish.mockClear();
    await expect(h.rsvps.cancel(ALICE, EVENT, NOW)).resolves.toMatchObject({ status: 'not_going' });
    expect(h.bus.publish).not.toHaveBeenCalled();
    expect((await refusal(() => h.rsvps.cancel(BOB, EVENT, NOW))).reason).toBe('not_found');
  });
});
