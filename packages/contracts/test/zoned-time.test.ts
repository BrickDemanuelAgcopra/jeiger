/**
 * `src/zoned-time.ts` — a wall-clock time in an IANA zone and the instant it
 * means (P52, moved here in P56).
 *
 * The property worth protecting: **a wall-clock start in a zone becomes the
 * right instant**, including across a DST change, because a Date Event at 19:00
 * in London that is sent as 18:00 is an evening two people spend at the wrong
 * table.
 *
 * P56 added the second concern. `zoneOffsetMs` no longer uses
 * `Intl.DateTimeFormat.prototype.formatToParts`, because Hermes does not
 * reliably have it — so there is a test here that computes the offset **both
 * ways** on a runtime that has both and asserts they agree. That is what keeps
 * the `format()`-only implementation honest: it is not a different answer that
 * happens to pass the DST cases, it is the same answer.
 */

import { describe, expect, it } from 'vitest';

import {
  eventZone,
  formatEventWhen,
  isTimeZone,
  isoToZonedLocal,
  utcStamp,
  zonedLocalToIso,
  zoneOffsetMs,
} from '../src/zoned-time.js';

/**
 * The implementation this file replaced, kept as the oracle.
 *
 * Node has `formatToParts`, so the two can be compared here; a phone may not,
 * which is the whole reason the shipped one does not use it.
 */
function offsetViaFormatToParts(instant: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const value = (type: string): number =>
    Number(parts.find((part) => part.type === type)?.value ?? '0');
  const asUtc = Date.UTC(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour'),
    value('minute'),
    value('second'),
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

describe('zoneOffsetMs', () => {
  const ZONES = [
    'UTC',
    'Europe/London',
    'Europe/Paris',
    'America/New_York',
    'America/Los_Angeles',
    'Asia/Kolkata',
    'Asia/Kathmandu',
    'Australia/Sydney',
    'Pacific/Chatham',
  ];

  it('agrees with the formatToParts implementation it replaced, hour by hour across a year', () => {
    const start = Date.parse('2026-01-01T00:00:00.000Z');
    for (const zone of ZONES) {
      for (let hour = 0; hour < 24 * 365; hour += 37) {
        const instant = start + hour * 3_600_000;
        expect(zoneOffsetMs(instant, zone), `${zone} @ ${new Date(instant).toISOString()}`).toBe(
          offsetViaFormatToParts(instant, zone),
        );
      }
    }
  });

  it('reads midnight as zero hours, not twenty-four', () => {
    // The one place an h24 fallback would show up: 14:30 UTC is 00:30 the next
    // day in Sydney, and an hour read as `24` would put it on the wrong date.
    expect(isoToZonedLocal('2026-06-30T14:30:00.000Z', 'Australia/Sydney')).toEqual({
      date: '2026-07-01',
      time: '00:30',
    });
  });

  it('handles a zone that is not a whole number of hours from UTC', () => {
    expect(zoneOffsetMs(Date.parse('2026-06-01T00:00:00.000Z'), 'Asia/Kathmandu')).toBe(
      (5 * 60 + 45) * 60_000,
    );
  });
});

describe('zonedLocalToIso', () => {
  it('converts a London evening in summer (BST, UTC+1)', () => {
    expect(zonedLocalToIso({ date: '2026-07-10', time: '19:00' }, 'Europe/London')).toBe(
      '2026-07-10T18:00:00.000Z',
    );
  });

  it('converts a London evening in winter (GMT)', () => {
    expect(zonedLocalToIso({ date: '2026-12-10', time: '19:00' }, 'Europe/London')).toBe(
      '2026-12-10T19:00:00.000Z',
    );
  });

  it('uses the offset in force at the answer on the day the clocks change', () => {
    // 25 October 2026: BST ends at 02:00 local. 12:00 that day is GMT.
    expect(zonedLocalToIso({ date: '2026-10-25', time: '12:00' }, 'Europe/London')).toBe(
      '2026-10-25T12:00:00.000Z',
    );
    // New York, west of UTC.
    expect(zonedLocalToIso({ date: '2026-03-08', time: '12:00' }, 'America/New_York')).toBe(
      '2026-03-08T16:00:00.000Z',
    );
  });

  it('resolves an hour that does not exist forward, the way a clock does', () => {
    // 29 March 2026, 01:00 → 02:00 in London: 01:30 never happens.
    expect(zonedLocalToIso({ date: '2026-03-29', time: '01:30' }, 'Europe/London')).toBe(
      '2026-03-29T01:30:00.000Z',
    );
  });

  it('refuses a malformed value, an impossible date and an unknown zone', () => {
    expect(zonedLocalToIso({ date: '2026-02-30', time: '10:00' }, 'UTC')).toBeUndefined();
    expect(zonedLocalToIso({ date: '2026-02-10', time: '25:00' }, 'UTC')).toBeUndefined();
    expect(zonedLocalToIso({ date: '10/02/2026', time: '10:00' }, 'UTC')).toBeUndefined();
    expect(zonedLocalToIso({ date: '2026-02-10', time: '10:00' }, 'Mars/Olympus')).toBeUndefined();
  });

  it('round-trips with isoToZonedLocal', () => {
    for (const zone of [
      'Europe/London',
      'America/Los_Angeles',
      'Asia/Kolkata',
      'Australia/Sydney',
    ]) {
      const local = { date: '2026-11-03', time: '08:30' };
      const iso = zonedLocalToIso(local, zone);
      expect(iso, zone).toBeDefined();
      expect(isoToZonedLocal(iso ?? '', zone), zone).toEqual(local);
    }
  });
});

describe('isTimeZone and eventZone', () => {
  it('knows a real zone from an invented one', () => {
    expect(isTimeZone('Europe/London')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
  });

  it('falls back to UTC for an event whose zone this runtime does not know', () => {
    expect(eventZone('Europe/Paris')).toBe('Europe/Paris');
    expect(eventZone('Mars/Olympus')).toBe('UTC');
    expect(eventZone(null)).toBe('UTC');
  });
});

describe('formatEventWhen', () => {
  it('says the start and end in the event zone, and the zone', () => {
    const text = formatEventWhen(
      { startsAt: '2026-07-10T18:00:00.000Z', durationMin: 120, timezone: 'Europe/London' },
      'en-GB',
    );
    expect(text).toContain('19:00');
    expect(text).toContain('21:00');
    expect(text).toContain('Europe/London');
  });

  it('has nothing to say without a start', () => {
    expect(
      formatEventWhen({ startsAt: null, durationMin: null, timezone: null }, 'en'),
    ).toBeUndefined();
  });
});

describe('utcStamp', () => {
  it('writes the basic-format UTC stamp Google takes', () => {
    expect(utcStamp(new Date('2026-10-03T18:00:00.000Z'))).toBe('20261003T180000Z');
  });
});
