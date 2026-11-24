/**
 * Quotes on a booking request — TASK-243e (`RST-4`, `RST-6`, `RST-7`;
 * ADR-181 §4): what a quote comes to, what falls due on acceptance, and what a
 * cancellation gives back by the schedule.
 */

import { describe, expect, it } from 'vitest';

import {
  VenueQuoteWriteSchema,
  venueQuoteDue,
  venueQuoteRefundAmount,
  venueQuoteRefundPercent,
  venueQuoteTotal,
} from '../src/index.js';

const DAY = 86_400_000;
const START = new Date(Date.UTC(2027, 5, 1, 8));
const daysBefore = (days: number): Date => new Date(START.getTime() - days * DAY);

const SCHEDULE = [
  { daysBefore: 14, refundPercent: 100 },
  { daysBefore: 7, refundPercent: 50 },
];

describe('a quote’s money', () => {
  it('adds its lines, and asks the deposit or else the whole', () => {
    const lines = [
      { quantity: 40, unitPriceMinor: 250_000 },
      { quantity: 1, unitPriceMinor: 1_500_000 },
    ];
    expect(venueQuoteTotal(lines)).toBe(11_500_000);
    expect(venueQuoteDue({ depositMinor: 3_000_000, totalMinor: 11_500_000 })).toBe(3_000_000);
    expect(venueQuoteDue({ depositMinor: 0, totalMinor: 11_500_000 })).toBe(11_500_000);
  });

  it('refunds by the step still that far from the start', () => {
    expect(venueQuoteRefundPercent(SCHEDULE, START, daysBefore(20))).toBe(100);
    expect(venueQuoteRefundPercent(SCHEDULE, START, daysBefore(14))).toBe(100);
    expect(venueQuoteRefundPercent(SCHEDULE, START, daysBefore(10))).toBe(50);
    expect(venueQuoteRefundPercent(SCHEDULE, START, daysBefore(3))).toBe(0);
    expect(venueQuoteRefundPercent([], START, daysBefore(1))).toBe(100);
    expect(venueQuoteRefundAmount(3_000_001, 50)).toBe(1_500_000);
  });
});

describe('the quote schema', () => {
  const quote = {
    lines: [
      { label: 'Green fees', quantity: 40, unitPriceMinor: 250_000, startsAt: null, endsAt: null },
    ],
    depositMinor: 0,
    depositDueAt: null,
    balanceDueAt: null,
    finalHeadcountAt: null,
    cancellation: SCHEDULE,
    expiresAt: '2027-05-01T00:00:00.000Z',
    note: null,
  };

  it('accepts a quote and refuses a deposit larger than it', () => {
    expect(VenueQuoteWriteSchema.safeParse(quote).success).toBe(true);
    expect(VenueQuoteWriteSchema.safeParse({ ...quote, depositMinor: 10_000_001 }).success).toBe(
      false,
    );
  });

  it('wants a line’s interval whole and in order', () => {
    const line = quote.lines[0];
    expect(
      VenueQuoteWriteSchema.safeParse({
        ...quote,
        lines: [{ ...line, startsAt: '2027-06-01T13:00:00.000Z', endsAt: null }],
      }).success,
    ).toBe(false);
    expect(
      VenueQuoteWriteSchema.safeParse({
        ...quote,
        lines: [
          { ...line, startsAt: '2027-06-01T13:00:00.000Z', endsAt: '2027-06-01T12:00:00.000Z' },
        ],
      }).success,
    ).toBe(false);
  });

  it('refuses two steps with the same days', () => {
    expect(
      VenueQuoteWriteSchema.safeParse({
        ...quote,
        cancellation: [
          { daysBefore: 7, refundPercent: 50 },
          { daysBefore: 7, refundPercent: 20 },
        ],
      }).success,
    ).toBe(false);
  });
});
