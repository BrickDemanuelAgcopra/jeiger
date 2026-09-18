/**
 * P69 · `DATE-6` — Share Date's pure rules and the Suggest a Date draft shape.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DateShareContactWriteSchema,
  DateShareViewSchema,
  DateShareWriteSchema,
  EventDraftSchema,
  EventDraftWriteSchema,
  formatShareAddress,
  isDater,
  shareDateChangeText,
  shareDateCounterpart,
  shareDateEligibility,
  shareDateEndsAt,
  shareDateExpiresAt,
  type ShareDateFacts,
} from '../src/index.js';

const ORGANIZER = '11111111-0000-4000-8000-000000000001';
const INVITEE = '11111111-0000-4000-8000-000000000002';
const STRANGER = '11111111-0000-4000-8000-000000000003';
const START = new Date('2026-10-02T19:00:00Z');

function facts(overrides: Partial<ShareDateFacts> = {}): ShareDateFacts {
  return {
    eventId: '22222222-0000-4000-8000-000000000001',
    type: 'date',
    status: 'published',
    state: 'Confirmed',
    title: 'Dinner',
    organizerUserId: ORGANIZER,
    participants: [{ userId: INVITEE, name: 'Sam', status: 'Accepted' }],
    startsAt: START,
    durationMin: 120,
    timezone: 'Europe/Berlin',
    online: false,
    address: null,
    venue: null,
    updatedAt: START,
    ...overrides,
  };
}

describe('shareDateEligibility', () => {
  it('lets either dater share a confirmed, scheduled Date Event', () => {
    expect(shareDateEligibility(facts(), ORGANIZER)).toEqual({ allowed: true });
    expect(shareDateEligibility(facts(), INVITEE)).toEqual({ allowed: true });
  });

  it.each([
    ['a Meetup Event', facts({ type: 'standard' }), ORGANIZER, 'not_a_date'],
    ['somebody not on the date', facts(), STRANGER, 'not_a_dater'],
    [
      'an invitee who has not accepted',
      facts({ participants: [{ userId: INVITEE, name: 'Sam', status: 'Invited' }] }),
      INVITEE,
      'not_a_dater',
    ],
    ['a date still negotiating', facts({ state: 'Sent' }), ORGANIZER, 'not_confirmed'],
    ['a cancelled date', facts({ status: 'cancelled' }), ORGANIZER, 'not_confirmed'],
    ['an archived date', facts({ status: 'archived' }), ORGANIZER, 'not_confirmed'],
    ['a date with no start', facts({ startsAt: null }), ORGANIZER, 'unscheduled'],
  ] as const)('refuses %s', (_label, input, userId, reason) => {
    expect(shareDateEligibility(input, userId)).toEqual({ allowed: false, reason });
  });

  it('asks "not a date" before "not a dater", so a stranger learns nothing more of a Meetup', () => {
    expect(shareDateEligibility(facts({ type: 'standard' }), STRANGER)).toEqual({
      allowed: false,
      reason: 'not_a_date',
    });
  });
});

describe('shareDateCounterpart', () => {
  it('is the other dater from either side', () => {
    expect(shareDateCounterpart(facts(), ORGANIZER)).toBe(INVITEE);
    expect(shareDateCounterpart(facts(), INVITEE)).toBe(ORGANIZER);
  });

  it('is nobody when the other seat is empty', () => {
    expect(shareDateCounterpart(facts({ participants: [] }), ORGANIZER)).toBeNull();
    expect(shareDateCounterpart(facts({ organizerUserId: null }), INVITEE)).toBeNull();
    expect(isDater(facts({ organizerUserId: null }), INVITEE)).toBe(true);
  });
});

describe('shareDateExpiresAt', () => {
  it('runs the configured hours past the date’s end', () => {
    expect(shareDateEndsAt(START, 120).toISOString()).toBe('2026-10-02T21:00:00.000Z');
    expect(shareDateExpiresAt(START, 120, 24)?.toISOString()).toBe('2026-10-03T21:00:00.000Z');
    expect(shareDateExpiresAt(START, null, 1)?.toISOString()).toBe('2026-10-02T20:00:00.000Z');
    expect(shareDateExpiresAt(null, 120, 24)).toBeNull();
  });

  it('moves with the date: a later start or a longer date never expires sooner', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 1, max: 720 }),
        (shiftMinutes, duration, extra, hours) => {
          const later = new Date(START.getTime() + shiftMinutes * 60_000);
          const base = shareDateExpiresAt(START, duration, hours);
          expect(shareDateExpiresAt(later, duration, hours)!.getTime()).toBeGreaterThanOrEqual(
            base!.getTime(),
          );
          expect(
            shareDateExpiresAt(START, duration + extra, hours)!.getTime(),
          ).toBeGreaterThanOrEqual(base!.getTime());
          expect(base!.getTime()).toBeGreaterThan(shareDateEndsAt(START, duration).getTime());
        },
      ),
    );
  });
});

describe('shareDateChangeText', () => {
  it('says cancelled over anything else, and names a reschedule', () => {
    expect(shareDateChangeText({ cancelled: true, change: 'schedule' })).toMatch(/cancelled/);
    expect(shareDateChangeText({ cancelled: false, change: 'schedule' })).toMatch(/time or place/);
    expect(shareDateChangeText({ cancelled: false, change: 'details' })).toMatch(/details/);
    expect(shareDateChangeText({ cancelled: false, change: null })).toMatch(/details/);
  });
});

describe('formatShareAddress', () => {
  it('reads one line, skipping what the listing left out', () => {
    expect(
      formatShareAddress({
        line1: 'Torstraße 1',
        line2: null,
        locality: 'Berlin',
        region: null,
        postalCode: '10119',
        country: 'DE',
      }),
    ).toBe('Torstraße 1, 10119 Berlin, DE');
    expect(formatShareAddress(null)).toBeNull();
  });
});

describe('Share Date wire', () => {
  it('takes a contact as an address or a number, never both or neither', () => {
    expect(
      DateShareContactWriteSchema.safeParse({ name: 'Kim', email: 'kim@example.com' }).success,
    ).toBe(true);
    expect(
      DateShareContactWriteSchema.safeParse({ name: 'Kim', phone: '+4915112345678' }).success,
    ).toBe(true);
    expect(
      DateShareContactWriteSchema.safeParse({
        name: 'Kim',
        email: 'kim@example.com',
        phone: '+4915112345678',
      }).success,
    ).toBe(false);
    expect(DateShareContactWriteSchema.safeParse({ name: 'Kim' }).success).toBe(false);
    expect(DateShareWriteSchema.safeParse({}).success).toBe(true);
    expect(DateShareWriteSchema.safeParse({ token: 'x' }).success).toBe(false);
  });

  it('refuses a view that carries anything a profile would add', () => {
    const view = {
      status: 'confirmed',
      title: null,
      sharerName: 'Alex',
      matchName: 'Sam',
      startsAt: START.toISOString(),
      durationMin: 120,
      timezone: 'Europe/Berlin',
      online: false,
      venue: { name: 'Café', address: null },
      address: null,
      updatedAt: START.toISOString(),
      expiresAt: START.toISOString(),
    };
    expect(DateShareViewSchema.safeParse(view).success).toBe(true);
    expect(DateShareViewSchema.safeParse({ ...view, onlineUrl: 'https://x' }).success).toBe(false);
  });
});

describe('EventDraftWriteSchema (P69 Suggest a Date)', () => {
  const MATCH = '33333333-0000-4000-8000-000000000001';
  const PRODUCT = '44444444-0000-4000-8000-000000000001';

  it('takes a match alone, a product alone, or both', () => {
    expect(EventDraftWriteSchema.safeParse({ type: 'date', matchId: MATCH }).success).toBe(true);
    expect(
      EventDraftWriteSchema.safeParse({ type: 'meetup', fromProductId: PRODUCT }).success,
    ).toBe(true);
    expect(
      EventDraftWriteSchema.safeParse({ type: 'date', matchId: MATCH, fromProductId: PRODUCT })
        .success,
    ).toBe(true);
  });

  it('refuses neither, and a match on anything but a Date Event', () => {
    expect(EventDraftWriteSchema.safeParse({ type: 'date' }).success).toBe(false);
    expect(EventDraftWriteSchema.safeParse({ type: 'meetup', matchId: MATCH }).success).toBe(false);
  });

  it('reads a match-only draft back', () => {
    expect(
      EventDraftSchema.safeParse({
        id: '55555555-0000-4000-8000-000000000001',
        type: 'date',
        fromProductId: null,
        themeProductIds: [],
        venueBusinessId: null,
        categoryId: null,
        currency: 'EUR',
        match: { id: MATCH, userId: INVITEE, displayName: null },
        createdAt: START.toISOString(),
      }).success,
    ).toBe(true);
  });
});
