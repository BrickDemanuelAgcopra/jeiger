/**
 * Inbox automation — the rules (TASK-332 · `INB-2`, PRD §12 q1520).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { configKey } from '../src/config-keys.js';
import {
  EMPTY_INBOX_AUTOMATION,
  INBOX_BOOKING_EVENTS,
  INBOX_FOLLOW_UP_STOPS,
  INBOX_OPT_OUT_WORDS,
  InboxAutomationRulesSchema,
  InboxAutomationWriteSchema,
  automaticLine,
  awayAt,
  followUpDueAt,
  followUpVerdict,
  inboxAutomationProblems,
  inboxBookingOf,
  isInboxOptOut,
  type InboxAutomationWrite,
} from '../src/inbox-automation.js';
import { notificationTemplate } from '../src/notification-templates.js';

const RULES = {
  savedRepliesMax: 20,
  followUpsMax: 2,
  followUpMinHours: 4,
  followUpMaxHours: 168,
  bodyMax: 300,
};
const ANCHOR = new Date('2026-12-10T10:00:00Z');
const HOUR_MS = 3_600_000;

function settings(over: Partial<InboxAutomationWrite> = {}): InboxAutomationWrite {
  return { ...EMPTY_INBOX_AUTOMATION, ...over };
}

const paths = (problems: readonly { path: string; code: string }[]): string[] =>
  problems.map((problem) => `${problem.path}:${problem.code}`);

function verdict(over: Partial<Parameters<typeof followUpVerdict>[0]> = {}) {
  return followUpVerdict({
    anchorAt: ANCHOR,
    customerLastAt: null,
    customerBookedAt: null,
    businessLastAt: ANCHOR,
    optedOut: false,
    threadOpen: true,
    stillConfigured: true,
    ...over,
  });
}

describe('settings under the platform’s limits', () => {
  it('accepts everything off, and a sequence inside the limits', () => {
    expect(inboxAutomationProblems(EMPTY_INBOX_AUTOMATION, RULES)).toEqual([]);
    expect(
      inboxAutomationProblems(
        settings({
          instantReply: { enabled: true, body: 'Thanks — we will reply shortly.' },
          followUps: [
            { afterHours: 24, body: 'Still interested?' },
            { afterHours: 72, body: 'Last check before we close this.' },
          ],
        }),
        RULES,
      ),
    ).toEqual([]);
  });

  it('refuses a line switched on with no words, and one that is too long', () => {
    expect(
      paths(
        inboxAutomationProblems(
          settings({
            instantReply: { enabled: true, body: '  ' },
            away: { enabled: false, body: 'x'.repeat(301), until: null },
          }),
          RULES,
        ),
      ),
    ).toEqual(['instantReply.body:required', 'away.body:too_long']);
  });

  it('refuses too many steps, a step outside the hours, and one no later than the last', () => {
    expect(
      paths(
        inboxAutomationProblems(
          settings({
            followUps: [
              { afterHours: 2, body: 'Too soon.' },
              { afterHours: 24, body: 'Fine.' },
              { afterHours: 24, body: 'Same hour as the one before.' },
            ],
          }),
          RULES,
        ),
      ),
    ).toEqual([
      'followUps:too_many',
      'followUps.0.afterHours:out_of_range',
      'followUps.2.afterHours:not_later',
    ]);
    expect(
      paths(
        inboxAutomationProblems(settings({ followUps: [{ afterHours: 24, body: 'One.' }] }), {
          ...RULES,
          followUpsMax: 0,
        }),
      ),
    ).toEqual(['followUps:too_many']);
  });

  it('ships closed, with limits that must agree with each other', () => {
    expect(configKey('inbox.automation_rules')?.default).toBeUndefined();
    expect(InboxAutomationRulesSchema.safeParse(RULES).success).toBe(true);
    expect(InboxAutomationRulesSchema.safeParse({ ...RULES, followUpMinHours: 200 }).success).toBe(
      false,
    );
    expect(InboxAutomationWriteSchema.safeParse(EMPTY_INBOX_AUTOMATION).success).toBe(true);
    expect(
      InboxAutomationWriteSchema.safeParse({ ...EMPTY_INBOX_AUTOMATION, sms: true }).success,
    ).toBe(false);
  });
});

describe('opting out', () => {
  it('is one of the words on its own, however it is typed', () => {
    for (const word of INBOX_OPT_OUT_WORDS) {
      expect(isInboxOptOut(word)).toBe(true);
      expect(isInboxOptOut(`  ${word.toUpperCase()}!  `)).toBe(true);
    }
    expect(isInboxOptOut('Stop.')).toBe(true);
  });

  it('is not a sentence that happens to contain one', () => {
    for (const body of [
      'Please stop by tomorrow',
      'I had to cancel my trip',
      'stop it',
      '',
      'ok',
    ]) {
      expect(isInboxOptOut(body)).toBe(false);
    }
  });
});

describe('being away', () => {
  it('needs the switch and words, and ends when the business is back', () => {
    const away = { enabled: true, body: 'Back Monday.', until: '2026-12-14T09:00:00.000Z' };
    expect(awayAt(away, new Date('2026-12-12T12:00:00Z'))).toBe(true);
    expect(awayAt(away, new Date('2026-12-14T09:00:00Z'))).toBe(false);
    expect(awayAt({ ...away, until: null }, new Date('2030-01-01T00:00:00Z'))).toBe(true);
    expect(awayAt({ ...away, enabled: false }, new Date('2026-12-12T12:00:00Z'))).toBe(false);
    expect(awayAt({ ...away, body: ' ' }, new Date('2026-12-12T12:00:00Z'))).toBe(false);
  });
});

describe('a follow-up that has fallen due', () => {
  it('is sent when nothing has happened since the business wrote', () => {
    expect(verdict()).toBe('send');
    expect(followUpDueAt(ANCHOR, 24).toISOString()).toBe('2026-12-11T10:00:00.000Z');
  });

  it('is stopped by a reply, an opt-out, a closed thread, a newer message, or the switch', () => {
    const later = new Date(ANCHOR.getTime() + HOUR_MS);
    expect(verdict({ customerLastAt: later })).toBe('customer_replied');
    expect(verdict({ optedOut: true })).toBe('opted_out');
    expect(verdict({ threadOpen: false })).toBe('thread_closed');
    expect(verdict({ businessLastAt: later })).toBe('business_wrote_again');
    expect(verdict({ stillConfigured: false })).toBe('switched_off');
    // An opt-out is the reason given even when the customer also replied.
    expect(verdict({ optedOut: true, customerLastAt: later })).toBe('opted_out');
    // A message from before the business wrote is not a reply to it.
    expect(verdict({ customerLastAt: new Date(ANCHOR.getTime() - HOUR_MS) })).toBe('send');
  });

  it('is stopped by a booking made since the business wrote, and by no earlier one', () => {
    const later = new Date(ANCHOR.getTime() + HOUR_MS);
    expect(verdict({ customerBookedAt: later })).toBe('customer_booked');
    expect(verdict({ customerBookedAt: new Date(ANCHOR.getTime() - HOUR_MS) })).toBe('send');
    // A reply is the reason given when they did both; a booking comes before a closed thread.
    expect(verdict({ customerBookedAt: later, customerLastAt: later })).toBe('customer_replied');
    expect(verdict({ customerBookedAt: later, threadOpen: false })).toBe('customer_booked');
  });

  it('is never sent after the customer wrote or opted out, whatever else is true', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.option(fc.integer({ min: -48, max: 48 }), { nil: null }),
        fc.option(fc.integer({ min: 0, max: 48 }), { nil: null }),
        fc.boolean(),
        fc.boolean(),
        (optedOut, customerHours, businessHours, threadOpen, stillConfigured) => {
          const customerLastAt =
            customerHours === null ? null : new Date(ANCHOR.getTime() + customerHours * HOUR_MS);
          const result = verdict({
            optedOut,
            customerLastAt,
            businessLastAt:
              businessHours === null ? null : new Date(ANCHOR.getTime() + businessHours * HOUR_MS),
            threadOpen,
            stillConfigured,
          });
          const replied = customerLastAt !== null && customerLastAt.getTime() > ANCHOR.getTime();
          if (optedOut || replied) expect(result).not.toBe('send');
          expect(result === 'send' || INBOX_FOLLOW_UP_STOPS.includes(result as never)).toBe(true);
        },
      ),
    );
  });
});

describe('an automatic line', () => {
  it('says it is automatic before it says anything else', () => {
    expect(automaticLine('instant', '  Thanks! ')).toBe('Automatic reply: Thanks!');
    expect(automaticLine('away', 'Back Monday.')).toBe('Automatic away message: Back Monday.');
    expect(automaticLine('follow_up', 'Still interested?')).toBe(
      'Automatic follow-up: Still interested?',
    );
  });
});

describe('an event that says a customer booked', () => {
  const BUSINESS = '11111111-1111-4111-8111-111111111111';
  const CUSTOMER = '33333333-3333-4333-8333-333333333333';
  const booked = { businessId: BUSINESS, userId: CUSTOMER };

  it('is a confirmed reservation, never a hold or a cancellation', () => {
    const payload = { businessId: BUSINESS, userId: CUSTOMER, status: 'confirmed' };
    expect(
      inboxBookingOf('reservation.updated', { ...payload, change: 'confirmed' }, null),
    ).toEqual(booked);
    for (const change of ['held', 'modified', 'cancelled', 'expired', 'no_show']) {
      expect(inboxBookingOf('reservation.updated', { ...payload, change }, null)).toBeNull();
    }
    // A guest with no account is nobody's thread.
    expect(
      inboxBookingOf(
        'reservation.updated',
        { ...payload, userId: null, change: 'confirmed' },
        null,
      ),
    ).toBeNull();
  });

  it('is an appointment asked for or confirmed', () => {
    const payload = { businessId: BUSINESS, userId: CUSTOMER };
    for (const status of ['requested', 'confirmed']) {
      expect(inboxBookingOf('service_appointment.updated', { ...payload, status }, null)).toEqual(
        booked,
      );
    }
    for (const status of ['declined', 'cancelled', 'completed']) {
      expect(
        inboxBookingOf('service_appointment.updated', { ...payload, status }, null),
      ).toBeNull();
    }
  });

  it('is a venue booking asked for or accepted, booked by whoever acted', () => {
    const payload = { businessId: BUSINESS, eventId: 'e', bookingId: 'b' };
    for (const status of ['requested', 'accepted']) {
      expect(inboxBookingOf('venue.booking.updated', { ...payload, status }, CUSTOMER)).toEqual(
        booked,
      );
    }
    expect(
      inboxBookingOf('venue.booking.updated', { ...payload, status: 'declined' }, CUSTOMER),
    ).toBeNull();
    // The platform acted: there is nobody to name.
    expect(
      inboxBookingOf('venue.booking.updated', { ...payload, status: 'requested' }, null),
    ).toBeNull();
  });

  it('is nothing when the payload cannot be read', () => {
    for (const name of INBOX_BOOKING_EVENTS) {
      expect(inboxBookingOf(name, null, CUSTOMER)).toBeNull();
      expect(inboxBookingOf(name, 'confirmed', CUSTOMER)).toBeNull();
      expect(
        inboxBookingOf(name, { status: 'confirmed', change: 'confirmed' }, CUSTOMER),
      ).toBeNull();
    }
  });

  it('ships its notice to the customer with no copy, by email and push only', () => {
    expect(notificationTemplate('business.automatic_reply')).toMatchObject({
      category: 'business',
      channels: ['email', 'push'],
      placeholder: true,
      transactional: false,
    });
  });
});
