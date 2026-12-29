/**
 * Inbox automation (TASK-332 · `INB-2`, PRD §12 q1520): what a message in a
 * business thread sets off, and what the sweep sends.
 *
 * The rules are contracts functions with their own tests, and the SQL (the
 * claim, the unique schedule, "only a pending row moves") runs against
 * PostgreSQL in `inbox-automation.integration.test.ts`. Here the store is a small fake
 * that keeps the same promises, and what is under test is the order of
 * things: record, stop, claim, then write — and never write twice. A line
 * that was written is announced to the customer once, and a booking heard
 * from another module's event stops what was waiting.
 */

import { describe, expect, it } from 'vitest';
import {
  EMPTY_INBOX_AUTOMATION,
  type InboxAutomationWrite,
  type InboxFollowUpStop,
} from '@jeiger/contracts';

import {
  InboxAutomationRejectedError,
  InboxAutomationService,
} from '../../../src/modules/social/inbox/automation/inbox-automation.service.js';
import { InboxAutomationListener } from '../../../src/modules/social/inbox/automation/inbox-automation.listener.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const THREAD = '22222222-2222-4222-8222-222222222222';
const CUSTOMER = '33333333-3333-4333-8333-333333333333';
const STAFF = '44444444-4444-4444-8444-444444444444';
const RULES = {
  savedRepliesMax: 2,
  followUpsMax: 2,
  followUpMinHours: 4,
  followUpMaxHours: 168,
  bodyMax: 300,
};
const T0 = new Date('2026-12-10T10:00:00Z');
const hours = (n: number): Date => new Date(T0.getTime() + n * 3_600_000);

interface Activity {
  conversationId: string;
  businessId: string;
  customerLastAt: Date | null;
  businessLastAt: Date | null;
  customerBookedAt: Date | null;
  optedOutAt: Date | null;
  instantSentAt: Date | null;
  awaySentAt: Date | null;
}

interface Notice {
  templateKey: string;
  recipients: { userId: string }[];
  variables: Record<string, unknown>;
  idempotencyKey: string;
}

interface FollowUp {
  id: string;
  conversationId: string;
  businessId: string;
  step: number;
  body: string;
  anchorAt: Date;
  dueAt: Date;
  status: 'pending' | 'sent' | 'stopped';
  stopReason: InboxFollowUpStop | null;
}

function build(
  options: {
    rules?: typeof RULES | null;
    settings?: Partial<InboxAutomationWrite>;
    status?: string | null;
    bodies?: Record<string, string>;
    /** The customer muted the thread until then. */
    mutedUntil?: Date | null;
    /** The thread cannot be written into: `appendSystem` throws. */
    unwritable?: boolean;
    /** The notification queue is down: `trigger` throws. */
    queueDown?: boolean;
  } = {},
) {
  const lines: string[] = [];
  const notices: Notice[] = [];
  const state = {
    settings: { ...EMPTY_INBOX_AUTOMATION, ...options.settings } as InboxAutomationWrite,
    activity: new Map<string, Activity>(),
    followUps: [] as FollowUp[],
    replies: [] as { id: string; title: string; body: string; updatedAt: Date }[],
    threadStatus: options.status === undefined ? 'open' : options.status,
  };
  const store = {
    settingsOf: async () => state.settings,
    saveSettings: async (_business: string, settings: InboxAutomationWrite) => {
      state.settings = settings;
    },
    listReplies: async () => state.replies,
    countReplies: async () => state.replies.length,
    insertReply: async (_business: string, reply: { title: string; body: string }) => {
      const row = { id: `reply-${String(state.replies.length + 1)}`, updatedAt: T0, ...reply };
      state.replies.push(row);
      return row;
    },
    updateReply: async (_business: string, id: string, reply: { title: string; body: string }) => {
      const row = state.replies.find((entry) => entry.id === id);
      if (row === undefined) return null;
      Object.assign(row, reply);
      return row;
    },
    deleteReply: async (_business: string, id: string) => {
      const before = state.replies.length;
      state.replies = state.replies.filter((entry) => entry.id !== id);
      return state.replies.length < before;
    },
    recordMessage: async (input: {
      conversationId: string;
      businessId: string;
      side: 'customer' | 'business';
      at: Date;
      optOut: boolean;
    }) => {
      const before = state.activity.get(input.conversationId) ?? null;
      const snapshot = before === null ? null : { ...before };
      const next: Activity = before ?? {
        conversationId: input.conversationId,
        businessId: input.businessId,
        customerLastAt: null,
        businessLastAt: null,
        customerBookedAt: null,
        optedOutAt: null,
        instantSentAt: null,
        awaySentAt: null,
      };
      if (input.side === 'customer') next.customerLastAt = input.at;
      else next.businessLastAt = input.at;
      if (input.optOut) next.optedOutAt ??= input.at;
      state.activity.set(input.conversationId, next);
      return snapshot;
    },
    recordBooking: async (ids: readonly string[], at: Date) => {
      for (const id of ids) {
        const row = state.activity.get(id);
        if (row === undefined) continue;
        if (row.customerBookedAt === null || row.customerBookedAt.getTime() < at.getTime()) {
          row.customerBookedAt = at;
        }
      }
    },
    activityOf: async (id: string) => state.activity.get(id) ?? null,
    claimLine: async (id: string, line: 'instant' | 'away', at: Date, notSince: Date | null) => {
      const row = state.activity.get(id);
      if (row === undefined) return false;
      const key = line === 'instant' ? 'instantSentAt' : 'awaySentAt';
      const sent = row[key];
      if (sent !== null && !(notSince !== null && sent.getTime() < notSince.getTime()))
        return false;
      row[key] = at;
      return true;
    },
    scheduleFollowUps: async (rows: Omit<FollowUp, 'id' | 'status' | 'stopReason'>[]) => {
      for (const row of rows) {
        const exists = state.followUps.some(
          (entry) =>
            entry.conversationId === row.conversationId &&
            entry.anchorAt.getTime() === row.anchorAt.getTime() &&
            entry.step === row.step,
        );
        if (!exists) {
          state.followUps.push({
            ...row,
            id: `fu-${String(state.followUps.length + 1)}`,
            status: 'pending',
            stopReason: null,
          });
        }
      }
    },
    stopPending: async (id: string, reason: InboxFollowUpStop, before?: Date) => {
      for (const row of state.followUps) {
        if (
          row.conversationId === id &&
          row.status === 'pending' &&
          (before === undefined || row.anchorAt.getTime() < before.getTime())
        ) {
          row.status = 'stopped';
          row.stopReason = reason;
        }
      }
    },
    due: async (now: Date) =>
      state.followUps.filter((row) => row.status === 'pending' && row.dueAt <= now),
    settleFollowUp: async (id: string, outcome: 'sent' | InboxFollowUpStop) => {
      const row = state.followUps.find((entry) => entry.id === id);
      if (row === undefined || row.status !== 'pending') return false;
      row.status = outcome === 'sent' ? 'sent' : 'stopped';
      row.stopReason = outcome === 'sent' ? null : outcome;
      return true;
    },
  };
  const service = new InboxAutomationService(
    store as never,
    {
      get: async () => {
        if (options.rules === null) throw new Error('unset');
        return options.rules ?? RULES;
      },
    } as never,
    { teamOf: async () => [STAFF] } as never,
    {
      find: async (id: string) =>
        id === THREAD
          ? {
              id: THREAD,
              kind: 'user_business',
              businessId: BUSINESS,
              status: state.threadStatus,
              createdAt: T0,
            }
          : null,
      businessThreadIdsOf: async (businessId: string, customerId: string) =>
        businessId === BUSINESS && customerId === CUSTOMER ? [THREAD] : [],
      activeParticipantsOf: async () => [
        { userId: CUSTOMER, role: 'member', mutedUntil: options.mutedUntil ?? null },
        { userId: STAFF, role: 'business', mutedUntil: null },
      ],
    } as never,
    {
      appendSystem: async (_id: string, body: string) => {
        if (options.unwritable === true) throw new Error('cassandra is down');
        lines.push(body);
      },
    } as never,
    {
      page: async () => Object.entries(options.bodies ?? {}).map(([id, body]) => ({ id, body })),
    } as never,
    {
      trigger: async (notice: Notice) => {
        if (options.queueDown === true) throw new Error('redis is down');
        // The queue's promise, kept: one idempotency key enqueues once.
        if (!notices.some((entry) => entry.idempotencyKey === notice.idempotencyKey)) {
          notices.push(notice);
        }
      },
    } as never,
  );
  const from = (senderId: string, at: Date, messageId = `m-${String(at.getTime())}`) =>
    service.onMessage({ conversationId: THREAD, messageId, senderId, at });
  return { service, state, lines, notices, from };
}

const INSTANT = { instantReply: { enabled: true, body: 'Thanks — we will reply shortly.' } };
const SEQUENCE = {
  followUps: [
    { afterHours: 24, body: 'Still interested?' },
    { afterHours: 72, body: 'Last check.' },
  ],
};

describe('an instant reply', () => {
  it('answers a customer’s first message, once, and says it is automatic', async () => {
    const h = build({ settings: INSTANT });
    expect(await h.from(CUSTOMER, T0)).toBe('customer');
    expect(h.lines).toEqual(['Automatic reply: Thanks — we will reply shortly.']);

    await h.from(CUSTOMER, hours(1));
    // The same event delivered again changes nothing either.
    await h.from(CUSTOMER, T0);
    expect(h.lines).toHaveLength(1);
  });

  it('is not sent to a customer the business has already been talking to', async () => {
    const h = build({ settings: INSTANT });
    await h.from(STAFF, T0);
    await h.from(CUSTOMER, hours(1));
    await h.from(CUSTOMER, hours(2));
    // Their first message does get it; nothing after.
    expect(h.lines).toHaveLength(1);
  });

  it('sends nothing while the feature is closed, switched off, or in another kind of thread', async () => {
    const closed = build({ rules: null, settings: INSTANT });
    await closed.from(CUSTOMER, T0);
    expect(closed.lines).toEqual([]);

    const off = build();
    await off.from(CUSTOMER, T0);
    expect(off.lines).toEqual([]);

    const h = build({ settings: INSTANT });
    expect(
      await h.service.onMessage({
        conversationId: '99999999-9999-4999-8999-999999999999',
        messageId: 'm',
        senderId: CUSTOMER,
        at: T0,
      }),
    ).toBe('ignored');
  });
});

describe('an away message', () => {
  const AWAY = { away: { enabled: true, body: 'Back Monday.', until: null } };

  it('answers while the business is away, once, instead of the instant reply', async () => {
    const h = build({ settings: { ...INSTANT, ...AWAY } });
    await h.from(CUSTOMER, T0);
    await h.from(CUSTOMER, hours(1));
    expect(h.lines).toEqual(['Automatic away message: Back Monday.']);
  });

  it('is said again only after the business has been back and gone', async () => {
    const h = build({ settings: AWAY });
    await h.from(CUSTOMER, T0);
    await h.from(STAFF, hours(2));
    await h.from(CUSTOMER, hours(3));
    expect(h.lines).toHaveLength(2);
  });

  it('is not sent once the business is back', async () => {
    const h = build({
      settings: { away: { enabled: true, body: 'Back at noon.', until: hours(2).toISOString() } },
    });
    await h.from(CUSTOMER, hours(3));
    expect(h.lines).toEqual([]);
  });
});

describe('a follow-up sequence', () => {
  it('is scheduled after the business writes, with the words it had then', async () => {
    const h = build({ settings: SEQUENCE });
    expect(await h.from(STAFF, T0)).toBe('business');
    expect(h.state.followUps.map((row) => [row.step, row.dueAt.toISOString(), row.status])).toEqual(
      [
        [0, hours(24).toISOString(), 'pending'],
        [1, hours(72).toISOString(), 'pending'],
      ],
    );
    // Delivered twice, scheduled once.
    await h.from(STAFF, T0);
    expect(h.state.followUps).toHaveLength(2);
  });

  it('is sent when it falls due and nothing has happened, one step at a time', async () => {
    const h = build({ settings: SEQUENCE });
    await h.from(STAFF, T0);
    expect(await h.service.sweep(hours(23))).toEqual({ sent: 0, stopped: 0 });
    expect(await h.service.sweep(hours(25))).toEqual({ sent: 1, stopped: 0 });
    expect(h.lines).toEqual(['Automatic follow-up: Still interested?']);
    // The same sweep run again sends nothing more.
    expect(await h.service.sweep(hours(25))).toEqual({ sent: 0, stopped: 0 });
    expect(await h.service.sweep(hours(73))).toEqual({ sent: 1, stopped: 0 });
    expect(h.lines).toHaveLength(2);
  });

  it('is not sent after the customer replies', async () => {
    const h = build({ settings: SEQUENCE });
    await h.from(STAFF, T0);
    await h.from(CUSTOMER, hours(3));
    expect(h.state.followUps.map((row) => [row.status, row.stopReason])).toEqual([
      ['stopped', 'customer_replied'],
      ['stopped', 'customer_replied'],
    ]);
    expect(await h.service.sweep(hours(100))).toEqual({ sent: 0, stopped: 0 });
    expect(h.lines).toEqual([]);
  });

  it('is not sent after the customer opts out, then or ever again in that thread', async () => {
    const h = build({ settings: { ...INSTANT, ...SEQUENCE }, bodies: { stop: 'STOP' } });
    await h.from(STAFF, T0);
    await h.from(CUSTOMER, hours(1), 'stop');
    expect(h.state.followUps.every((row) => row.stopReason === 'opted_out')).toBe(true);

    // The business writes again: nothing new is scheduled for somebody who said stop.
    await h.from(STAFF, hours(2));
    expect(h.state.followUps.filter((row) => row.status === 'pending')).toEqual([]);
    expect(await h.service.sweep(hours(200))).toEqual({ sent: 0, stopped: 0 });
    expect(h.lines).toEqual([]);
  });

  it('is judged again when due: a closed thread or a removed step stops it then', async () => {
    const closed = build({ settings: SEQUENCE });
    await closed.from(STAFF, T0);
    closed.state.threadStatus = 'archived';
    expect(await closed.service.sweep(hours(25))).toEqual({ sent: 0, stopped: 1 });
    expect(closed.state.followUps[0]?.stopReason).toBe('thread_closed');

    const removed = build({ settings: SEQUENCE });
    await removed.from(STAFF, T0);
    removed.state.settings = { ...EMPTY_INBOX_AUTOMATION };
    expect(await removed.service.sweep(hours(25))).toEqual({ sent: 0, stopped: 1 });
    expect(removed.state.followUps[0]?.stopReason).toBe('switched_off');
    expect(closed.lines.concat(removed.lines)).toEqual([]);
  });

  it('starts over when the business writes again, and ends the older one', async () => {
    const h = build({ settings: SEQUENCE });
    await h.from(STAFF, T0);
    await h.from(STAFF, hours(10));
    expect(
      h.state.followUps.map((row) => [row.anchorAt.toISOString(), row.status, row.stopReason]),
    ).toEqual([
      [T0.toISOString(), 'stopped', 'business_wrote_again'],
      [T0.toISOString(), 'stopped', 'business_wrote_again'],
      [hours(10).toISOString(), 'pending', null],
      [hours(10).toISOString(), 'pending', null],
    ]);
  });

  it('is not scheduled while the feature is closed', async () => {
    const h = build({ rules: null, settings: SEQUENCE });
    await h.from(STAFF, T0);
    expect(h.state.followUps).toEqual([]);
  });
});

const booked = (h: ReturnType<typeof build>, at: Date, userId = CUSTOMER) =>
  h.service.onBooking({ businessId: BUSINESS, userId, at });

describe('a booking', () => {
  it('stops the follow-ups that were waiting, and says why', async () => {
    const h = build({ settings: SEQUENCE });
    await h.from(STAFF, T0);
    expect(await booked(h, hours(3))).toBe('recorded');
    expect(h.state.followUps.map((row) => [row.status, row.stopReason])).toEqual([
      ['stopped', 'customer_booked'],
      ['stopped', 'customer_booked'],
    ]);
    expect(await h.service.sweep(hours(100))).toEqual({ sent: 0, stopped: 0 });
    expect(h.lines).toEqual([]);
  });

  it('is judged again when a line is due, from what the thread remembers', async () => {
    const h = build({ settings: SEQUENCE });
    await h.from(STAFF, T0);
    // The booking was recorded, but the rows were not stopped (a crash between the two).
    const activity = h.state.activity.get(THREAD);
    if (activity !== undefined) activity.customerBookedAt = hours(3);
    expect(await h.service.sweep(hours(25))).toEqual({ sent: 0, stopped: 1 });
    expect(h.state.followUps[0]?.stopReason).toBe('customer_booked');
    expect(h.lines).toEqual([]);
  });

  it('does not stop a sequence the business began after it', async () => {
    const h = build({ settings: SEQUENCE });
    await h.from(STAFF, T0);
    await booked(h, hours(3));
    await h.from(STAFF, hours(10));
    // The same booking heard again, late.
    await booked(h, hours(3));
    expect(await h.service.sweep(hours(35))).toEqual({ sent: 1, stopped: 0 });
    expect(h.lines).toEqual(['Automatic follow-up: Still interested?']);
  });

  it('is nobody’s when a team member made it, or the person has no thread here', async () => {
    const h = build({ settings: SEQUENCE });
    await h.from(STAFF, T0);
    // The venue's own "accepted" names whoever pressed it.
    expect(await booked(h, hours(3), STAFF)).toBe('ignored');
    expect(await booked(h, hours(3), '99999999-9999-4999-8999-999999999999')).toBe('ignored');
    expect(h.state.followUps.every((row) => row.status === 'pending')).toBe(true);
    expect(h.state.activity.get(THREAD)?.customerBookedAt).toBeNull();
  });
});

describe('the notice to the customer', () => {
  it('follows each automatic line, to the customer alone, with ids and never the words', async () => {
    const h = build({ settings: { ...INSTANT, ...SEQUENCE } });
    await h.from(CUSTOMER, T0);
    await h.from(STAFF, hours(1));
    await h.service.sweep(hours(26));

    expect(h.lines).toHaveLength(2);
    expect(h.notices).toEqual([
      {
        templateKey: 'business.automatic_reply',
        recipients: [{ userId: CUSTOMER }],
        variables: { businessId: BUSINESS, conversationId: THREAD, line: 'instant' },
        idempotencyKey: `inbox-automatic:instant:${THREAD}`,
      },
      {
        templateKey: 'business.automatic_reply',
        recipients: [{ userId: CUSTOMER }],
        variables: { businessId: BUSINESS, conversationId: THREAD, line: 'follow_up' },
        idempotencyKey: 'inbox-automatic:follow-up:fu-1',
      },
    ]);
    expect(JSON.stringify(h.notices)).not.toContain('Still interested?');
  });

  it('is sent once however often the message or the sweep is delivered', async () => {
    const h = build({
      settings: { ...SEQUENCE, away: { enabled: true, body: 'Back Monday.', until: null } },
    });
    await h.from(CUSTOMER, T0);
    await h.from(CUSTOMER, T0);
    await h.from(STAFF, hours(1));
    await h.service.sweep(hours(26));
    await h.service.sweep(hours(26));
    expect(h.notices.map((notice) => notice.variables['line'])).toEqual(['away', 'follow_up']);
    expect(h.notices[0]?.idempotencyKey).toBe(
      `inbox-automatic:away:${THREAD}:${String(T0.getTime())}`,
    );
  });

  it('is not sent to somebody who muted the thread, until the mute has passed', async () => {
    const muted = build({ settings: INSTANT, mutedUntil: new Date(Date.now() + 3_600_000) });
    await muted.from(CUSTOMER, T0);
    expect(muted.lines).toHaveLength(1);
    expect(muted.notices).toEqual([]);

    const lapsed = build({ settings: INSTANT, mutedUntil: new Date(Date.now() - 3_600_000) });
    await lapsed.from(CUSTOMER, T0);
    expect(lapsed.notices).toHaveLength(1);
  });

  it('is not sent for a line that could not be written', async () => {
    const h = build({ settings: INSTANT, unwritable: true });
    expect(await h.from(CUSTOMER, T0)).toBe('customer');
    expect(h.lines).toEqual([]);
    expect(h.notices).toEqual([]);
  });

  it('never fails the line when the notice cannot be enqueued', async () => {
    const h = build({ settings: { ...INSTANT, ...SEQUENCE }, queueDown: true });
    expect(await h.from(CUSTOMER, T0)).toBe('customer');
    await h.from(STAFF, hours(1));
    expect(await h.service.sweep(hours(26))).toEqual({ sent: 1, stopped: 0 });
    expect(h.lines).toHaveLength(2);
  });
});

describe('settings and saved replies', () => {
  it('saves what passes the limits, and names each box that does not', async () => {
    const h = build();
    await expect(
      h.service.save(BUSINESS, { ...EMPTY_INBOX_AUTOMATION, ...SEQUENCE }, STAFF),
    ).resolves.toMatchObject({ rules: RULES });

    const error = await h.service
      .save(
        BUSINESS,
        { ...EMPTY_INBOX_AUTOMATION, followUps: [{ afterHours: 1, body: 'Too soon.' }] },
        STAFF,
      )
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InboxAutomationRejectedError);
    expect((error as InboxAutomationRejectedError).fieldErrors[0]).toMatchObject({
      path: 'followUps.0.afterHours',
    });
  });

  it('is closed until the limits are set: the read says so and the writes refuse', async () => {
    const h = build({ rules: null });
    expect(await h.service.view(BUSINESS)).toEqual({
      rules: null,
      settings: EMPTY_INBOX_AUTOMATION,
    });
    await expect(h.service.save(BUSINESS, EMPTY_INBOX_AUTOMATION, STAFF)).rejects.toMatchObject({
      reason: 'not_open',
    });
    await expect(
      h.service.addReply(BUSINESS, { title: 'Hours', body: 'We open at nine.' }, STAFF),
    ).rejects.toMatchObject({ reason: 'not_open' });
  });

  it('keeps saved replies up to the limit, and lets one always be removed', async () => {
    const h = build();
    const first = await h.service.addReply(
      BUSINESS,
      { title: 'Hours', body: 'Nine to five.' },
      STAFF,
    );
    await h.service.addReply(BUSINESS, { title: 'Parking', body: 'Behind the building.' }, STAFF);
    await expect(
      h.service.addReply(BUSINESS, { title: 'Third', body: 'One too many.' }, STAFF),
    ).rejects.toMatchObject({ reason: 'limit' });

    expect(
      await h.service.editReply(BUSINESS, first.id, { title: 'Hours', body: 'Nine to six.' }),
    ).toMatchObject({ body: 'Nine to six.' });
    await expect(
      h.service.editReply(BUSINESS, 'nope', { title: 'x', body: 'y' }),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await h.service.removeReply(BUSINESS, first.id);
    expect((await h.service.replies(BUSINESS)).map((reply) => reply.title)).toEqual(['Parking']);
    await expect(h.service.removeReply(BUSINESS, first.id)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('the listener', () => {
  function envelope(payload: Record<string, unknown>) {
    return { id: 'evt', occurredAt: T0.toISOString(), payload } as never;
  }

  it('acts on a person’s message in a business thread, and on nothing else', async () => {
    const h = build({ settings: INSTANT });
    const listener = new InboxAutomationListener(h.service);
    const base = { conversationId: THREAD, messageId: 'm1', kind: 'user_business' };

    expect(await listener.handle(envelope({ ...base, senderId: CUSTOMER }))).toBe('customer');
    // A system line has no sender, which is what keeps an automatic line from answering itself.
    expect(await listener.handle(envelope({ ...base, senderId: null }))).toBe('ignored');
    expect(await listener.handle(envelope({ ...base, kind: 'match', senderId: CUSTOMER }))).toBe(
      'ignored',
    );
    expect(h.lines).toHaveLength(1);
  });

  it('hears a booking from each of the three events, and nothing else in them', async () => {
    const h = build({ settings: SEQUENCE });
    const listener = new InboxAutomationListener(h.service);
    const at = hours(3).toISOString();
    const heard = (
      name: Parameters<InboxAutomationListener['booked']>[0],
      payload: Record<string, unknown>,
      actor: Record<string, unknown> = { type: 'system' },
    ) => listener.booked(name, { id: 'evt', occurredAt: at, actor, payload } as never);
    const who = { businessId: BUSINESS, userId: CUSTOMER };

    await h.from(STAFF, T0);
    expect(await heard('reservation.updated', { ...who, change: 'held' })).toBe('ignored');
    expect(await heard('service_appointment.updated', { ...who, status: 'declined' })).toBe(
      'ignored',
    );
    expect(
      await heard(
        'venue.booking.updated',
        { businessId: BUSINESS, status: 'accepted' },
        { type: 'user', id: STAFF },
      ),
    ).toBe('ignored');
    expect(h.state.followUps.every((row) => row.status === 'pending')).toBe(true);

    expect(await heard('reservation.updated', { ...who, change: 'confirmed' })).toBe('recorded');
    expect(h.state.followUps.every((row) => row.stopReason === 'customer_booked')).toBe(true);

    await h.from(STAFF, hours(4));
    expect(
      await listener.booked('venue.booking.updated', {
        id: 'evt',
        occurredAt: hours(5).toISOString(),
        actor: { type: 'user', id: CUSTOMER },
        payload: { businessId: BUSINESS, status: 'requested' },
      } as never),
    ).toBe('recorded');
    await h.from(STAFF, hours(6));
    expect(
      await listener.booked('service_appointment.updated', {
        id: 'evt',
        occurredAt: hours(7).toISOString(),
        actor: { type: 'user', id: CUSTOMER },
        payload: { ...who, status: 'requested' },
      } as never),
    ).toBe('recorded');
    expect(h.state.followUps.filter((row) => row.status === 'pending')).toEqual([]);
  });

  it('fails a booking event it could not record, so the bus delivers it again', async () => {
    const listener = new InboxAutomationListener({
      onBooking: async () => {
        throw new Error('postgres is down');
      },
    } as never);
    await expect(
      listener.booked('reservation.updated', {
        id: 'evt',
        occurredAt: T0.toISOString(),
        actor: { type: 'system' },
        payload: { businessId: BUSINESS, userId: CUSTOMER, change: 'confirmed' },
      } as never),
    ).rejects.toThrow('postgres is down');
  });

  it('does not fail the event when the automation cannot be worked out', async () => {
    const listener = new InboxAutomationListener({
      onMessage: async () => {
        throw new Error('postgres is down');
      },
    } as never);
    expect(
      await listener.handle(
        envelope({
          conversationId: THREAD,
          messageId: 'm',
          kind: 'user_business',
          senderId: CUSTOMER,
        }),
      ),
    ).toBe('ignored');
  });
});
