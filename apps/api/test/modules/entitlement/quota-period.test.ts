/**
 * Quota period boundaries (`PLAN-2`, PDD §6).
 *
 * The arithmetic here decides when an allowance refills, and it is the half of
 * "credit expiry" that has to be right: the period start is what names the
 * Redis key, so a boundary computed an hour early hands somebody a second
 * week's SuperSwipes on a Sunday evening.
 *
 * The DST cases are the reason this is a separate pure module. A day on which
 * the clocks change is 23 or 25 hours long, so a boundary computed by
 * subtracting a fixed 24 hours lands in the wrong day exactly twice a year, in
 * exactly the markets JEIGER launches in.
 */

import { describe, expect, it } from 'vitest';

import { periodBounds } from '../../../src/modules/entitlement/quota/quota-period.js';

/** 2026-09-10 is a Thursday. */
const THURSDAY = new Date('2026-09-10T13:45:00.000Z');

describe('periodBounds — daily', () => {
  it('runs from midnight to midnight in the configured zone', () => {
    const bounds = periodBounds('daily', THURSDAY, 'UTC');

    expect(bounds.startsAt.toISOString()).toBe('2026-09-10T00:00:00.000Z');
    expect(bounds.endsAt.toISOString()).toBe('2026-09-11T00:00:00.000Z');
    expect(bounds.key).toBe('d2026-09-10');
  });

  it('uses the zone’s midnight, not UTC’s', () => {
    // 13:45 UTC on the 10th is 09:45 in New York, so the day is still the 10th
    // locally — but it began at 04:00 UTC.
    const bounds = periodBounds('daily', THURSDAY, 'America/New_York');

    expect(bounds.startsAt.toISOString()).toBe('2026-09-10T04:00:00.000Z');
    expect(bounds.endsAt.toISOString()).toBe('2026-09-11T04:00:00.000Z');
  });

  it('puts a caller past the zone’s midnight into the next local day', () => {
    // 03:00 UTC on the 11th is 12:00 on the 11th in Tokyo.
    const bounds = periodBounds('daily', new Date('2026-09-11T03:00:00.000Z'), 'Asia/Tokyo');
    expect(bounds.key).toBe('d2026-09-11');

    // The same instant is still the 10th in New York.
    const newYork = periodBounds('daily', new Date('2026-09-11T03:00:00.000Z'), 'America/New_York');
    expect(newYork.key).toBe('d2026-09-10');
  });
});

describe('periodBounds — weekly', () => {
  it('starts on Monday by default', () => {
    const bounds = periodBounds('weekly', THURSDAY, 'UTC');

    // 2026-09-07 is the Monday of that week.
    expect(bounds.startsAt.toISOString()).toBe('2026-09-07T00:00:00.000Z');
    expect(bounds.endsAt.toISOString()).toBe('2026-09-14T00:00:00.000Z');
    expect(bounds.key).toBe('w2026-09-07');
  });

  it('starts on Sunday when the region says so', () => {
    const bounds = periodBounds('weekly', THURSDAY, 'UTC', 'sunday');

    expect(bounds.startsAt.toISOString()).toBe('2026-09-06T00:00:00.000Z');
    expect(bounds.endsAt.toISOString()).toBe('2026-09-13T00:00:00.000Z');
  });

  it('puts Sunday in the week that began the previous Monday', () => {
    // The modulo that would otherwise go negative: weekday 0 with a Monday start.
    const sunday = new Date('2026-09-13T12:00:00.000Z');
    const bounds = periodBounds('weekly', sunday, 'UTC');

    expect(bounds.startsAt.toISOString()).toBe('2026-09-07T00:00:00.000Z');
    expect(bounds.endsAt.toISOString()).toBe('2026-09-14T00:00:00.000Z');
  });

  it('puts Monday at the start of its own week, not the previous one', () => {
    const monday = new Date('2026-09-07T00:00:01.000Z');
    expect(periodBounds('weekly', monday, 'UTC').key).toBe('w2026-09-07');
  });
});

describe('periodBounds — monthly', () => {
  it('runs from the first to the first', () => {
    const bounds = periodBounds('monthly', THURSDAY, 'UTC');

    expect(bounds.startsAt.toISOString()).toBe('2026-09-01T00:00:00.000Z');
    expect(bounds.endsAt.toISOString()).toBe('2026-10-01T00:00:00.000Z');
    expect(bounds.key).toBe('m2026-09-01');
  });

  it('rolls December into January of the next year', () => {
    const bounds = periodBounds('monthly', new Date('2026-12-20T00:00:00.000Z'), 'UTC');

    expect(bounds.startsAt.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(bounds.endsAt.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('handles a month that is 28 days long', () => {
    const bounds = periodBounds('monthly', new Date('2027-02-15T00:00:00.000Z'), 'UTC');

    expect(bounds.startsAt.toISOString()).toBe('2027-02-01T00:00:00.000Z');
    expect(bounds.endsAt.toISOString()).toBe('2027-03-01T00:00:00.000Z');
  });

  it('takes the last instant of a month as belonging to that month', () => {
    const bounds = periodBounds('monthly', new Date('2026-09-30T23:59:59.999Z'), 'UTC');
    expect(bounds.key).toBe('m2026-09-01');
  });
});

describe('periodBounds — daylight saving', () => {
  it('gives a 23-hour day the right boundaries when the clocks go forward', () => {
    // Europe/Berlin springs forward at 02:00 local on 2026-03-29.
    const bounds = periodBounds('daily', new Date('2026-03-29T12:00:00.000Z'), 'Europe/Berlin');

    // Midnight local was 23:00 UTC the previous day (CET, +01:00); the next
    // midnight is 22:00 UTC (CEST, +02:00). Twenty-three hours apart.
    expect(bounds.startsAt.toISOString()).toBe('2026-03-28T23:00:00.000Z');
    expect(bounds.endsAt.toISOString()).toBe('2026-03-29T22:00:00.000Z');
    expect(bounds.endsAt.getTime() - bounds.startsAt.getTime()).toBe(23 * 3_600_000);
  });

  it('gives a 25-hour day the right boundaries when the clocks go back', () => {
    // Europe/Berlin falls back at 03:00 local on 2026-10-25.
    const bounds = periodBounds('daily', new Date('2026-10-25T12:00:00.000Z'), 'Europe/Berlin');

    expect(bounds.startsAt.toISOString()).toBe('2026-10-24T22:00:00.000Z');
    expect(bounds.endsAt.toISOString()).toBe('2026-10-25T23:00:00.000Z');
    expect(bounds.endsAt.getTime() - bounds.startsAt.getTime()).toBe(25 * 3_600_000);
  });

  it('keeps a week containing a transition seven local days long', () => {
    const bounds = periodBounds('weekly', new Date('2026-03-29T12:00:00.000Z'), 'Europe/Berlin');

    expect(bounds.startsAt.toISOString()).toBe('2026-03-22T23:00:00.000Z');
    expect(bounds.endsAt.toISOString()).toBe('2026-03-29T22:00:00.000Z');
  });
});

describe('periodBounds — the key', () => {
  it('tags the cadence, so changing a grant from weekly to monthly starts fresh', () => {
    const at = new Date('2026-09-07T00:00:00.000Z');

    // Both periods begin on the same date; only the tag tells them apart, which
    // is what stops a count taken against seven days being read as a count
    // against thirty.
    expect(periodBounds('weekly', at, 'UTC').key).toBe('w2026-09-07');
    expect(periodBounds('daily', at, 'UTC').key).toBe('d2026-09-07');
  });

  it('pads the month and day, so keys sort chronologically', () => {
    expect(periodBounds('daily', new Date('2026-01-05T12:00:00.000Z'), 'UTC').key).toBe(
      'd2026-01-05',
    );
  });
});
