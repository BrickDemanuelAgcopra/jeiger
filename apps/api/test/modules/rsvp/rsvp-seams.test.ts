/**
 * P48 · TASK-048 — opening RSVPs, reminders, the event-change consumer, the
 * registry contributors, the error mapping and the controllers (`RSVP-1`).
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configKey, deny, type DomainEventEnvelope } from '@jeiger/contracts';
import { UnrecoverableError } from 'bullmq';

import { collect } from '../../../src/modules/profile/directory/profile-attributes.service.js';
import {
  RsvpAttendanceContributor,
  RsvpAttendedStatContributor,
  RsvpDataRightsContributor,
  RsvpProfileStatContributor,
} from '../../../src/modules/rsvp/contributors/rsvp-registrations.js';
import { RsvpEventChangeListener } from '../../../src/modules/rsvp/notifications/event-change.listener.js';
import { RsvpReminderProcessor } from '../../../src/modules/rsvp/reminders/rsvp-reminder.processor.js';
import {
  AttendeesController,
  RsvpController,
  RsvpSettingsController,
} from '../../../src/modules/rsvp/rsvp.controller.js';
import { RsvpRejectedError, translateRsvpError } from '../../../src/modules/rsvp/rsvp-errors.js';
import {
  actor,
  ALICE,
  BOB,
  EVENT,
  harness,
  NOW,
  ORGANIZER,
  refusal,
  STARTS,
  STRANGER,
  type Harness,
} from './support/rsvp-fakes.js';

let h: Harness;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  h = harness();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('opening RSVPs (attendees.max, registration.forms)', () => {
  it('bounds capacity by the plan’s limit and by rsvp.max_capacity', async () => {
    expect(await refusal(() => h.open({ capacity: 51 }, 50))).toMatchObject({
      reason: 'invalid',
      details: { field: 'capacity', limit: 50 },
    });
    h.config['rsvp.max_capacity'] = 40;
    expect(await refusal(() => h.open({ capacity: 45 }, null))).toMatchObject({
      details: { limit: 40 },
    });
    await expect(h.open({ capacity: 40 }, 50)).resolves.toMatchObject({
      capacity: 40,
      headcount: 0,
    });
  });

  it('allows no capacity only under an unmetered grant', async () => {
    expect((await refusal(() => h.open({ capacity: null }, 50))).reason).toBe('invalid');
    await expect(h.open({ capacity: null }, null)).resolves.toMatchObject({
      capacity: null,
      placesLeft: null,
    });
  });

  it('gives everyone one optional free-text question and gates a form', async () => {
    const one = [{ id: 'note', type: 'text' as const, label: 'Anything?', required: false }];
    await expect(h.open({ questions: one })).resolves.toMatchObject({ questions: one });
    expect(h.resolver.can).not.toHaveBeenCalledWith(
      expect.anything(),
      'registration.forms',
      expect.anything(),
    );

    h.denied.set('registration.forms', deny('plan', { upgradePath: '/plans/organizer-pro' }));
    const form = [{ ...one[0]!, required: true }];
    expect(await refusal(() => h.open({ questions: form }))).toMatchObject({
      reason: 'capability',
      details: {
        featureKey: 'registration.forms',
        reason: 'plan',
        upgradePath: '/plans/organizer-pro',
      },
    });
  });

  it('applies the question count and length rules', async () => {
    h.config['rsvp.max_questions'] = 1;
    const two = [
      { id: 'a', type: 'text' as const, label: 'A', required: false },
      { id: 'b', type: 'text' as const, label: 'B', required: false },
    ];
    expect((await refusal(() => h.open({ questions: two }))).details).toMatchObject({ limit: 1 });
    h.config['rsvp.question_max_length'] = 20;
    const long = [{ id: 'a', type: 'text' as const, label: 'x'.repeat(21), required: false }];
    expect((await refusal(() => h.open({ questions: long }))).details).toMatchObject({
      questionId: 'a',
    });
  });

  it('refuses a kind attended by invitation, a cancelled event, and a non-editor', async () => {
    h.events.set({ type: 'date' });
    expect((await refusal(() => h.open())).reason).toBe('event_not_rsvpable');
    h.events.set({ status: 'cancelled' });
    expect((await refusal(() => h.open())).reason).toBe('illegal_transition');
    h.events.set({});
    expect(
      (
        await refusal(() =>
          h.settings.set(
            actor(ALICE),
            EVENT,
            { capacity: 5, maxGuests: 0, questions: [], waitlistEnabled: false },
            10,
            NOW,
          ),
        )
      ).reason,
    ).toBe('not_found');
  });

  it('needs a deadline on a draft with no start, and a window that runs forwards', async () => {
    h.events.set({ status: 'draft', startsAt: null });
    expect((await refusal(() => h.open())).details).toMatchObject({ field: 'closesAt' });
    // Before it opens. A deadline already past but after the opening is allowed:
    // it is how an organizer closes RSVPs early.
    const closesAt = new Date(NOW.getTime() - 2 * 86_400_000).toISOString();
    expect((await refusal(() => h.open({ closesAt }))).details).toMatchObject({
      field: 'closesAt',
    });
    await expect(
      h.open({ closesAt: new Date(NOW.getTime() + 3_600_000).toISOString() }),
    ).resolves.toBeDefined();
  });

  it('keeps the earlier window when an edit leaves it out, and audits without question text', async () => {
    await h.open({ closesAt: new Date(NOW.getTime() + 3_600_000).toISOString() });
    const edited = await h.settings.set(
      actor(ORGANIZER),
      EVENT,
      { capacity: 12, maxGuests: 1, questions: [], waitlistEnabled: false },
      100,
      NOW,
    );
    expect(edited.closesAt).toBe(new Date(NOW.getTime() + 3_600_000).toISOString());
    expect(h.audit.record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'rsvp.settings.set',
        after: expect.objectContaining({ capacity: 12, questionCount: 0 }),
      }),
      expect.anything(),
    );
  });

  it('shows the settings to a viewer, and 404s one who cannot see or an unopened event', async () => {
    expect((await refusal(() => h.settings.view(null, EVENT))).reason).toBe('not_found');
    await h.open({ capacity: 5 });
    h.store.seed(ALICE, 'going', 1);
    await expect(h.settings.view(null, EVENT)).resolves.toMatchObject({
      headcount: 2,
      placesLeft: 3,
    });
    expect((await refusal(() => h.settings.view(STRANGER, EVENT))).reason).toBe('not_found');
  });
});

describe('reminders', () => {
  it('schedules one job per future offset, keyed on the start instant', async () => {
    const facts = (await h.events.factsFor(EVENT))!;
    expect(await h.reminders.schedule(facts, NOW)).toBe(2);
    expect(h.queues.add).toHaveBeenCalledWith(
      'reminder',
      'rsvp-reminder',
      { eventId: EVENT, startsAt: STARTS.toISOString(), offsetMinutes: 60 },
      expect.objectContaining({
        idempotencyKey: `rsvp-reminder:${EVENT}:${STARTS.getTime()}:60`,
        delay: STARTS.getTime() - 3_600_000 - NOW.getTime(),
      }),
    );

    // Thirty minutes before the start, neither offset is still in the future.
    h.queues.add.mockClear();
    expect(await h.reminders.schedule(facts, new Date(STARTS.getTime() - 1_800_000))).toBe(0);
    expect(await h.reminders.schedule({ ...facts, status: 'draft' }, NOW)).toBe(0);
  });

  it('runs a due job through the real processor, and a superseded job does nothing', async () => {
    const processor = new RsvpReminderProcessor({ deadLetter: vi.fn() } as never, h.reminders, {
      send: vi.fn(),
    } as never);
    h.store.seed(ALICE, 'going');
    h.store.seed(BOB, 'maybe');
    const job = { eventId: EVENT, startsAt: STARTS.toISOString(), offsetMinutes: 60 };

    await processor.process({
      name: 'rsvp-reminder',
      data: job,
      attemptsMade: 0,
      opts: {},
    } as never);
    expect(h.notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({ templateKey: 'events.reminder', recipients: [{ userId: ALICE }] }),
    );

    // Maybe answers too, when an administrator asks for it.
    h.notifications.trigger.mockClear();
    h.config['rsvp.remind_maybe'] = true;
    await h.reminders.send(job);
    expect(h.notifications.trigger.mock.calls[0]?.[0]).toMatchObject({
      recipients: [{ userId: ALICE }, { userId: BOB }],
    });

    // The event moved: the job for the old start is stale.
    h.notifications.trigger.mockClear();
    h.events.set({ startsAt: new Date(STARTS.getTime() + 86_400_000) });
    expect(await h.reminders.send(job)).toBe(false);
    h.events.set({ status: 'cancelled' });
    expect(await h.reminders.send(job)).toBe(false);
    expect(h.notifications.trigger).not.toHaveBeenCalled();

    await expect(
      processor.process({ name: 'rps-countdown', data: job, attemptsMade: 0, opts: {} } as never),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('delivers a job at its due instant with a setTimeout queue and a fake clock', async () => {
    h.store.seed(ALICE, 'going');
    h.queues.add.mockImplementation((async (
      _queue: string,
      _name: string,
      data: never,
      options: { delay: number },
    ) => {
      setTimeout(() => void h.reminders.send(data), options.delay);
      return { id: 'job' };
    }) as never);
    await h.reminders.schedule((await h.events.factsFor(EVENT))!, NOW);

    await vi.advanceTimersByTimeAsync(STARTS.getTime() - 86_400_000 - NOW.getTime() - 1);
    expect(h.notifications.trigger).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.notifications.trigger).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(86_400_000 - 3_600_000);
    expect(h.notifications.trigger).toHaveBeenCalledTimes(2);
  });
});

const envelope = (name: string, payload: unknown): DomainEventEnvelope =>
  ({
    id: '11111111-0000-4000-8000-000000000001',
    name,
    version: 1,
    occurredAt: NOW.toISOString(),
    actor: { type: 'user', id: ORGANIZER },
    subject: { type: 'event', id: EVENT },
    payload,
  }) as DomainEventEnvelope;

describe('the event.updated / event.cancelled consumer', () => {
  it('tells Yes and Maybe about a schedule change and reschedules, but not about a theme', async () => {
    const listener = new RsvpEventChangeListener(
      h.events,
      h.store as never,
      h.notifier,
      h.reminders,
    );
    h.store.seed(ALICE, 'going');
    h.store.seed(BOB, 'maybe');
    h.store.seed(STRANGER, 'not_going');

    await listener.onUpdated(envelope('event.updated', { eventId: EVENT, change: 'schedule' }));
    expect(h.notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'events.updated',
        recipients: [{ userId: ALICE }, { userId: BOB }],
        idempotencyKey: 'rsvp-event-updated:11111111-0000-4000-8000-000000000001',
      }),
    );
    expect(h.queues.add).toHaveBeenCalled();

    h.notifications.trigger.mockClear();
    await listener.onUpdated(envelope('event.updated', { eventId: EVENT, change: 'themes' }));
    expect(h.notifications.trigger).not.toHaveBeenCalled();
  });

  it('tells attendees about a cancellation with the reason, and never throws', async () => {
    const listener = new RsvpEventChangeListener(
      h.events,
      h.store as never,
      h.notifier,
      h.reminders,
    );
    h.store.seed(ALICE, 'going');
    h.events.set({ status: 'cancelled', cancelReason: 'The venue flooded.' });

    await listener.onCancelled(envelope('event.cancelled', { eventId: EVENT }));
    expect(h.notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'events.cancelled',
        variables: expect.objectContaining({ reason: 'The venue flooded.' }),
      }),
    );

    vi.spyOn(h.store, 'userIdsWith').mockRejectedValue(new Error('db down'));
    await expect(listener.onCancelled(envelope('event.cancelled', {}))).resolves.toBeUndefined();
    await expect(
      listener.onCancelled({
        ...envelope('event.cancelled', {}),
        subject: { type: 'x', id: EVENT },
      }),
    ).resolves.toBeUndefined();
  });
});

describe('registry contributors', () => {
  it('registers erasure, export, rsvp_count and calendar attendance', async () => {
    const store = {
      erase: vi.fn(async () => ({ deleted: 3, forgotten: 2 })),
      ofUser: vi.fn(async () => [
        {
          eventId: EVENT,
          status: 'going',
          guests: 1,
          answers: [{ questionId: 'diet', value: 'vegan' }],
          respondedAt: NOW,
        },
      ]),
      goingCountOf: vi.fn(async () => 4),
      attendingEventIds: vi.fn(async () => [EVENT]),
      // P86a: the two tables erasure and export must not forget.
      waitlistEntriesOfUser: vi.fn(async () => [
        {
          eventId: EVENT,
          status: 'expired',
          guests: 0,
          joinedAt: NOW,
          offeredAt: NOW,
          resolvedAt: NOW,
        },
      ]),
      checkInsOfUser: vi.fn(async () => [
        { eventId: EVENT, action: 'checked_in', method: 'qr', recordedAt: NOW },
      ]),
      attendedCountOf: vi.fn(async () => 2),
    };
    const dataRights = { register: vi.fn() };
    const dataSource = { transaction: async <T>(run: (m: unknown) => Promise<T>) => run({}) };
    const rights = new RsvpDataRightsContributor(
      dataRights as never,
      dataSource as never,
      store as never,
      { deleteForUser: async () => 0, ofUser: async () => [] } as never,
    );
    rights.onModuleInit();
    expect(dataRights.register).toHaveBeenCalledWith(expect.objectContaining({ name: 'rsvp' }));
    expect(await rights.erase(ALICE)).toEqual({
      removed: { postgres: 3 },
      retained: { postgres: 2 },
    });
    expect(await rights.exportFor(ALICE)).toEqual({
      // TASK-173: no Meetup answered as herself in this fixture.
      meetupGuests: [],
      rsvps: [
        {
          eventId: EVENT,
          status: 'going',
          guests: 1,
          answers: [{ questionId: 'diet', value: 'vegan' }],
          respondedAt: NOW.toISOString(),
        },
      ],
      // P86a. No `position`: a place in a queue is a fact about everybody else
      // in it, and it is not this account's to receive.
      waitlistEntries: [
        {
          eventId: EVENT,
          status: 'expired',
          guests: 0,
          joinedAt: NOW.toISOString(),
          offeredAt: NOW.toISOString(),
          resolvedAt: NOW.toISOString(),
        },
      ],
      checkIns: [
        {
          eventId: EVENT,
          action: 'checked_in',
          method: 'qr',
          recordedAt: NOW.toISOString(),
        },
      ],
    });

    const stats = { register: vi.fn() };
    const stat = new RsvpProfileStatContributor(stats as never, store as never);
    stat.onModuleInit();
    expect(stats.register).toHaveBeenCalledWith(stat);
    expect(stat.key).toBe('rsvp_count');
    expect(await stat.valueFor(ALICE)).toBe('4');

    // P86a · q267: `rsvp_count` keeps its meaning and attendance is a second
    // statistic. Neither is shown until `profile.visible_stats` names it, and
    // `events_attended` is deliberately absent from that default.
    const attended = new RsvpAttendedStatContributor(stats as never, store as never);
    attended.onModuleInit();
    expect(attended.key).toBe('events_attended');
    expect(await attended.valueFor(ALICE)).toBe('2');
    expect(configKey('profile.visible_stats')?.default).not.toContain('events_attended');

    const attendance = { register: vi.fn() };
    const attending = new RsvpAttendanceContributor(attendance as never, store as never);
    attending.onModuleInit();
    expect(attendance.register).toHaveBeenCalledWith(attending);
    expect(await attending.eventIdsFor(ALICE)).toEqual([EVENT]);
  });

  it('folds public profile answers into ages, genders and interests', () => {
    const map = collect(
      [
        { user_id: ALICE, key: 'birthdate', value: '1996-09-21' },
        { user_id: ALICE, key: 'gender', value: 'woman' },
        { user_id: ALICE, key: 'interests', value: ['chess', 7, 'go'] },
        { user_id: BOB, key: 'birthdate', value: 'not a date' },
      ],
      NOW,
    );
    expect(map.get(ALICE)).toEqual({ ageYears: 29, gender: 'woman', interests: ['chess', 'go'] });
    expect(map.get(BOB)).toEqual({ interests: [] });
  });
});

describe('translateRsvpError', () => {
  it.each([
    ['not_found', NotFoundException],
    ['invalid', BadRequestException],
    ['too_many_guests', BadRequestException],
    ['answer_required', BadRequestException],
    ['capability', ForbiddenException],
    ['rsvp_not_open', ConflictException],
    ['rsvp_not_yet_open', ConflictException],
    ['rsvp_closed', ConflictException],
    ['event_not_rsvpable', ConflictException],
    ['capacity_reached', ConflictException],
    ['capacity_below_headcount', ConflictException],
    ['illegal_transition', ConflictException],
  ] as const)('maps %s', async (reason, type) => {
    await expect(
      translateRsvpError(async () => {
        throw new RsvpRejectedError(reason, 'x');
      }),
    ).rejects.toBeInstanceOf(type);
  });

  it('rethrows anything else untouched', async () => {
    const error = new Error('boom');
    await expect(
      translateRsvpError(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
  });
});

describe('controllers', () => {
  const principal = { id: ORGANIZER, userType: 'organizer' } as never;
  const request = { user: principal, geo: { country: 'DE' } } as never;

  it('passes the plan limit from the guard’s decision and parses the settings contract', async () => {
    const settings = { set: vi.fn(async () => ({})), view: vi.fn(async () => ({})) };
    const controller = new RsvpSettingsController(settings as never);
    await controller.set(
      principal,
      request,
      { allowed: true, entitlement: { granted: true, limit: 25 } } as never,
      { eventId: EVENT },
      { capacity: 20, maxGuests: 1 } as never,
    );
    expect(settings.set).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: ORGANIZER,
        entitlement: expect.objectContaining({ country: 'DE' }),
      }),
      EVENT,
      { capacity: 20, maxGuests: 1, questions: [], waitlistEnabled: false },
      25,
    );
    await expect(
      controller.set(principal, request, { allowed: true } as never, { eventId: EVENT }, {
        maxGuests: 1,
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    await controller.read({} as never, { eventId: EVENT });
    expect(settings.view).toHaveBeenCalledWith(null, EVENT, undefined);
    // P100d: the viewer's country, for the questions their region does not ask.
    await controller.read({ geo: { country: 'DE' } } as never, { eventId: EVENT });
    expect(settings.view).toHaveBeenLastCalledWith(null, EVENT, 'DE');
  });

  it('routes the attendee and organizer calls to the services', async () => {
    const rsvps = {
      mine: vi.fn(async () => ({})),
      respond: vi.fn(async () => ({})),
      cancel: vi.fn(async () => ({})),
      add: vi.fn(async () => ({})),
      setGuests: vi.fn(async () => ({})),
      remove: vi.fn(async () => undefined),
    };
    const lists = { list: vi.fn(async () => ({})) };
    const insights = { insights: vi.fn(async () => ({})) };
    const attendanceService = { mintQr: vi.fn(async () => ({})) };
    const mine = new RsvpController(rsvps as never, attendanceService as never);
    const attendees = new AttendeesController(
      rsvps as never,
      lists as never,
      insights as never,
      {} as never,
    );
    const params = { eventId: EVENT };

    await mine.mine(principal, params);
    await mine.respond(principal, request, params, { response: 'maybe' } as never);
    expect(rsvps.respond).toHaveBeenCalledWith(expect.anything(), EVENT, {
      response: 'maybe',
      guests: 0,
      answers: [],
    });
    await expect(
      mine.respond(principal, request, params, { response: 'yes' } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    await mine.cancel(principal, params);
    await attendees.list(principal, request, params);
    await attendees.insights(principal, request, params);
    await attendees.add(principal, request, params, { userId: ALICE });
    expect(rsvps.add).toHaveBeenCalledWith(expect.anything(), EVENT, {
      userId: ALICE,
      guests: 0,
      // P86a · q262: absent from the body is the ordinary add, not an override.
      override: false,
    });
    await attendees.updateGuests(
      principal,
      request,
      { eventId: EVENT, userId: ALICE },
      { guests: 2 },
    );
    await attendees.remove(principal, request, { eventId: EVENT, userId: ALICE });
    expect(rsvps.remove).toHaveBeenCalledWith(expect.anything(), EVENT, ALICE);
  });
});
