/**
 * P97b · `RST-2` — the rules around the Guest Manager's floor (ADR-131): the
 * daily report and the calendar recomputed from rows (property-tested against
 * a naive count), the to-go machine, the text window, auto-remove, the kiosk's
 * floor summary, and the wire schemas' cross-field rules.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  BookCalendarQuerySchema,
  DEFAULT_GUEST_TEXTING_RULES,
  GuestEmailCaptureSchema,
  GuestProfileWriteSchema,
  KioskCheckInSchema,
  KioskWaitlistJoinSchema,
  KioskWriteSchema,
  RESERVATION_STATUSES,
  ShiftCopySchema,
  TO_GO_ACTIONS,
  TO_GO_ACTION_STATUS,
  TO_GO_STATUSES,
  WaitlistJoinSchema,
  autoNoShowDue,
  bookCalendar,
  calendarSpanDays,
  canTransitionToGo,
  guestManagerDailyReport,
  isOpenToGo,
  kioskFloorOf,
  textWindowOpen,
  type DailyReportInput,
  type ReservationStatus,
} from '../src/index.js';

const T0 = new Date('2026-06-16T17:00:00Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

describe('the to-go machine', () => {
  it('closes from either open status, and a closed order never moves', () => {
    expect(canTransitionToGo('placed', 'ready')).toBe(true);
    expect(canTransitionToGo('placed', 'picked_up')).toBe(true);
    expect(canTransitionToGo('ready', 'cancelled')).toBe(true);
    expect(canTransitionToGo('ready', 'placed')).toBe(false);
    for (const closed of ['picked_up', 'cancelled'] as const) {
      expect(isOpenToGo(closed)).toBe(false);
      for (const to of TO_GO_STATUSES) expect(canTransitionToGo(closed, to)).toBe(false);
    }
    // Every action names a status the machine can reach.
    for (const action of TO_GO_ACTIONS) {
      expect(TO_GO_STATUSES).toContain(TO_GO_ACTION_STATUS[action]);
    }
  });
});

describe('the text window and auto-remove', () => {
  it('keeps a thread open while the subject is, and for the window after it closes', () => {
    const rules = DEFAULT_GUEST_TEXTING_RULES;
    expect(textWindowOpen(null, minutes(10_000), rules)).toBe(true);
    expect(textWindowOpen(T0, minutes(12 * 60), rules)).toBe(true);
    expect(textWindowOpen(T0, minutes(12 * 60 + 1), rules)).toBe(false);
  });

  it('is due exactly at start plus the minutes, and never when off', () => {
    expect(autoNoShowDue(T0, minutes(29), 30)).toBe(false);
    expect(autoNoShowDue(T0, minutes(30), 30)).toBe(true);
    expect(autoNoShowDue(T0, minutes(10_000), null)).toBe(false);
  });
});

describe('the kiosk’s floor', () => {
  const tables = [
    { id: 'a', status: 'available', maxCovers: 2 },
    { id: 'b', status: 'available', maxCovers: 6 },
    { id: 'c', status: 'seated', maxCovers: 8 },
    { id: 'd', status: 'blocked', maxCovers: 10 },
  ];

  it('counts free tables not set aside within the horizon — and says nothing with no floor', () => {
    expect(kioskFloorOf([], [], T0, 30)).toBeNull();
    expect(kioskFloorOf(tables, [], T0, 30)).toEqual({ tablesFree: 2, largestFreeCovers: 6 });
    const soon = { tableId: 'b', start: minutes(20), end: minutes(110) };
    expect(kioskFloorOf(tables, [soon], T0, 30)).toEqual({ tablesFree: 1, largestFreeCovers: 2 });
    // A booking after the horizon, or one already over, does not take the table.
    const later = { tableId: 'b', start: minutes(31), end: minutes(120) };
    const over = { tableId: 'b', start: minutes(-120), end: T0 };
    expect(kioskFloorOf(tables, [later, over], T0, 30)).toEqual({
      tablesFree: 2,
      largestFreeCovers: 6,
    });
    const both = { tableId: 'a', start: minutes(-5), end: minutes(60) };
    expect(kioskFloorOf(tables, [soon, both], T0, 30)).toEqual({
      tablesFree: 0,
      largestFreeCovers: null,
    });
  });
});

describe('the calendar', () => {
  it('lays every day of the span, empty ones as zeros, and counts no hold as a booking', () => {
    const days = bookCalendar(
      '2026-06-15',
      '2026-06-17',
      [
        { date: '2026-06-16', status: 'confirmed', count: 2, covers: 5 },
        { date: '2026-06-16', status: 'held', count: 1, covers: 4 },
        { date: '2026-06-16', status: 'expired', count: 3, covers: 6 },
        { date: '2026-06-16', status: 'cancelled', count: 1, covers: 2 },
        { date: '2026-06-17', status: 'completed', count: 1, covers: 3 },
      ],
      new Map([['2026-06-17', 1]]),
    );
    expect(days).toEqual([
      { date: '2026-06-15', reservations: 0, covers: 0, byStatus: {}, venueBookings: 0 },
      {
        date: '2026-06-16',
        reservations: 3,
        covers: 5,
        byStatus: { confirmed: 2, held: 1, cancelled: 1 },
        venueBookings: 0,
      },
      {
        date: '2026-06-17',
        reservations: 1,
        covers: 3,
        byStatus: { completed: 1 },
        venueBookings: 1,
      },
    ]);
    expect(calendarSpanDays('2026-06-15', '2026-06-17')).toBe(3);
    expect(calendarSpanDays('2026-02-27', '2026-03-02')).toBe(4);
    expect(bookCalendar('2026-12-31', '2027-01-01', [], new Map()).map((day) => day.date)).toEqual([
      '2026-12-31',
      '2027-01-01',
    ]);
  });

  it('refuses a span that runs backwards', () => {
    expect(
      BookCalendarQuerySchema.safeParse({ from: '2026-06-17', to: '2026-06-15' }).success,
    ).toBe(false);
  });
});

describe('the daily report', () => {
  const EMPTY: DailyReportInput = {
    date: '2026-06-16',
    timezone: 'Europe/London',
    reservations: [],
    waitlist: [],
    seatings: [],
    sections: new Map(),
    toGo: [],
    texts: [],
  };

  it('says null, never zero, for an average over nothing', () => {
    const report = guestManagerDailyReport(EMPTY);
    expect(report.waitlist).toEqual({
      joined: 0,
      byStatus: {},
      averageQuotedMinutes: null,
      averageWaitedMinutes: null,
    });
    expect(report.seatings.averageTurnMinutes).toBeNull();
  });

  it('counts a seating at two sections in each, and waits and turns from the rows', () => {
    const report = guestManagerDailyReport({
      ...EMPTY,
      reservations: [
        { status: 'completed', partySize: 4 },
        { status: 'no_show', partySize: 2 },
        { status: 'held', partySize: 6 },
        { status: 'expired', partySize: 8 },
      ],
      waitlist: [
        { status: 'seated', quotedWaitMinutes: 20, joinedAt: T0, seatedAt: minutes(25) },
        { status: 'no_show', quotedWaitMinutes: 10, joinedAt: T0, seatedAt: null },
        { status: 'waiting', quotedWaitMinutes: null, joinedAt: T0, seatedAt: null },
      ],
      seatings: [
        {
          partyKind: 'walk_in',
          partySize: 6,
          seatedAt: T0,
          clearedAt: minutes(90),
          sectionIds: ['window', 'bar'],
        },
        {
          partyKind: 'reservation',
          partySize: 4,
          seatedAt: T0,
          clearedAt: minutes(60),
          sectionIds: ['window', 'window'],
        },
        { partyKind: 'waitlist', partySize: 2, seatedAt: T0, clearedAt: null, sectionIds: [null] },
      ],
      sections: new Map([
        ['window', 'Window'],
        ['bar', 'Bar'],
      ]),
      toGo: [{ status: 'picked_up' }, { status: 'cancelled' }],
      texts: [{ direction: 'out' }, { direction: 'out' }, { direction: 'in' }],
    });
    expect(report.reservations).toEqual({
      booked: 2,
      covers: 4,
      byStatus: { completed: 1, no_show: 1, held: 1 },
    });
    expect(report.waitlist).toMatchObject({
      joined: 3,
      averageQuotedMinutes: 15,
      averageWaitedMinutes: 25,
    });
    expect(report.seatings).toEqual({
      count: 3,
      covers: 12,
      byKind: { walk_in: 1, reservation: 1, waitlist: 1 },
      averageTurnMinutes: 75,
      bySection: [
        { sectionId: 'window', name: 'Window', seatings: 2, covers: 10 },
        { sectionId: 'bar', name: 'Bar', seatings: 1, covers: 6 },
        { sectionId: null, name: null, seatings: 1, covers: 2 },
      ],
    });
    expect(report.toGo).toEqual({ orders: 2, byStatus: { picked_up: 1, cancelled: 1 } });
    expect(report.texts).toEqual({ sent: 2, received: 1 });
  });

  it('agrees with a naive count for any book', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            status: fc.constantFrom(...RESERVATION_STATUSES),
            partySize: fc.integer({ min: 1, max: 12 }),
          }),
          { maxLength: 40 },
        ),
        (reservations) => {
          const report = guestManagerDailyReport({ ...EMPTY, reservations });
          const counted = (status: ReservationStatus) =>
            reservations.filter((row) => row.status === status).length;
          expect(report.reservations.booked).toBe(
            reservations.length - counted('held') - counted('expired'),
          );
          expect(report.reservations.covers).toBe(
            reservations
              .filter((row) => ['confirmed', 'arrived', 'seated', 'completed'].includes(row.status))
              .reduce((sum, row) => sum + row.partySize, 0),
          );
          for (const status of RESERVATION_STATUSES) {
            if (status === 'expired') continue;
            expect(report.reservations.byStatus[status] ?? 0).toBe(counted(status));
          }
        },
      ),
    );
  });
});

describe('the wire schemas', () => {
  it('takes a profile’s tags once each, whatever their case', () => {
    expect(GuestProfileWriteSchema.parse({})).toEqual({ tags: [], note: null });
    expect(GuestProfileWriteSchema.safeParse({ tags: ['VIP', 'vip'] }).success).toBe(false);
  });

  it('keeps an address only with consent', () => {
    expect(GuestEmailCaptureSchema.safeParse({ email: 'a@b.test', consent: true }).success).toBe(
      true,
    );
    expect(GuestEmailCaptureSchema.safeParse({ email: 'a@b.test', consent: false }).success).toBe(
      false,
    );
    expect(GuestEmailCaptureSchema.safeParse({ email: 'a@b.test' }).success).toBe(false);
  });

  it('joins at a kiosk with a language, requests and — with consent and a number — an address', () => {
    const join = { partySize: 2, guestName: 'Ada' };
    expect(KioskWaitlistJoinSchema.parse(join)).toMatchObject({
      locale: null,
      email: null,
      emailConsent: false,
      requests: [],
    });
    expect(
      KioskWaitlistJoinSchema.safeParse({
        ...join,
        phone: '+447700900777',
        email: 'a@b.test',
        emailConsent: true,
      }).success,
    ).toBe(true);
    for (const refused of [
      { ...join, email: 'a@b.test', emailConsent: true },
      { ...join, phone: '+447700900777', email: 'a@b.test' },
      { ...join, requests: ['high_chair', 'high_chair'] },
      { ...join, locale: 'Spanish' },
    ]) {
      expect(KioskWaitlistJoinSchema.safeParse(refused).success).toBe(false);
    }
    // The app's join takes requests too, and nothing kiosk-only.
    expect(WaitlistJoinSchema.parse(join).requests).toEqual([]);
    expect(WaitlistJoinSchema.safeParse({ ...join, locale: 'es' }).success).toBe(false);
    expect(KioskCheckInSchema.parse({ code: 'ABC2D3' }).requests).toEqual([]);
  });

  it('gives a kiosk further languages, never its own twice', () => {
    expect(KioskWriteSchema.parse({ name: 'Door' })).toEqual({
      name: 'Door',
      locale: 'en',
      languages: [],
    });
    expect(KioskWriteSchema.safeParse({ name: 'Door', languages: ['en'] }).success).toBe(false);
    expect(KioskWriteSchema.safeParse({ name: 'Door', languages: ['es', 'es'] }).success).toBe(
      false,
    );
    expect(
      KioskWriteSchema.safeParse({ name: 'Door', languages: ['es', 'fr', 'de', 'it', 'pt', 'nl'] })
        .success,
    ).toBe(false);
  });

  it('names a copied shift', () => {
    expect(ShiftCopySchema.safeParse({ name: ' ' }).success).toBe(false);
    expect(ShiftCopySchema.parse({ name: 'Late dinner' })).toEqual({ name: 'Late dinner' });
  });
});
