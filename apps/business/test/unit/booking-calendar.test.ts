/**
 * The bookings calendar's week arithmetic (`RST-4`; P54).
 *
 * Every date here is a **local** date in the venue's zone, which is the whole
 * point: a booking is for a table in a building, and which day it is on is
 * decided by the clock on that building's wall. So the cases that matter are
 * the ones where "local" and "UTC" disagree — a London evening in summer, a Los
 * Angeles evening that is already tomorrow in UTC, and the two DST weeks where
 * a day is 23 or 25 hours long.
 *
 * `now` is a parameter rather than a clock, which is what makes those testable
 * at all.
 */

import { describe, expect, it } from 'vitest';

import {
  daysCovered,
  layOutWeek,
  startOfWeek,
  weekFromParam,
  windowOfWeek,
  type PlaceableBooking,
} from '@/lib/booking-calendar';

const LONDON = 'Europe/London';
const LOS_ANGELES = 'America/Los_Angeles';

function booking(id: string, start: string, end: string): PlaceableBooking {
  return { id, slotStart: start, slotEnd: end };
}

describe('startOfWeek', () => {
  it('takes a Wednesday back to its Monday', () => {
    expect(startOfWeek('2026-09-16')).toBe('2026-09-14');
  });

  it('leaves a Monday alone, and takes a Sunday back six days', () => {
    expect(startOfWeek('2026-09-14')).toBe('2026-09-14');
    expect(startOfWeek('2026-09-20')).toBe('2026-09-14');
  });

  it('crosses a month and a year boundary', () => {
    expect(startOfWeek('2026-03-01')).toBe('2026-02-23');
    expect(startOfWeek('2027-01-01')).toBe('2026-12-28');
  });

  it('is idempotent', () => {
    for (const date of ['2026-01-01', '2026-06-15', '2026-12-31'] as const) {
      expect(startOfWeek(startOfWeek(date))).toBe(startOfWeek(date));
    }
  });
});

describe('weekFromParam', () => {
  const now = new Date('2026-09-16T10:00:00Z');

  it('uses the venue’s today when there is no parameter', () => {
    expect(weekFromParam(undefined, LONDON, now)).toBe('2026-09-14');
  });

  it('takes a supplied date back to its Monday', () => {
    expect(weekFromParam('2026-10-08', LONDON, now)).toBe('2026-10-05');
  });

  it('falls back rather than refusing a malformed value', () => {
    for (const bad of ['', 'next-week', '2026-9-1', '20260901', 'javascript:1']) {
      expect(weekFromParam(bad, LONDON, now)).toBe('2026-09-14');
    }
  });

  it('falls back on a well-shaped date that is not a real one', () => {
    // `Date.UTC` would roll this to 2026-03-02, and showing March for a typo is
    // worse than showing this week.
    expect(weekFromParam('2026-02-30', LONDON, now)).toBe('2026-09-14');
    expect(weekFromParam('2026-13-01', LONDON, now)).toBe('2026-09-14');
  });

  it('reads "today" in the venue’s zone, not UTC', () => {
    // 05:00 UTC on Monday is 22:00 Sunday in Los Angeles (PDT = UTC-7), so the
    // LA venue is still in the week before.
    const earlyMonday = new Date('2026-09-14T05:00:00Z');
    expect(weekFromParam(undefined, LONDON, earlyMonday)).toBe('2026-09-14');
    expect(weekFromParam(undefined, LOS_ANGELES, earlyMonday)).toBe('2026-09-07');
  });
});

describe('windowOfWeek', () => {
  it('bounds the week at local midnight, half-open', () => {
    // BST: London is UTC+1 in September, so local midnight is 23:00 the day before.
    expect(windowOfWeek('2026-09-14', LONDON)).toEqual({
      from: '2026-09-13T23:00:00.000Z',
      to: '2026-09-20T23:00:00.000Z',
    });
  });

  it('uses the zone’s own offset, not a fixed one', () => {
    // GMT in January: local midnight is midnight UTC.
    expect(windowOfWeek('2026-01-05', LONDON).from).toBe('2026-01-05T00:00:00.000Z');
  });

  it('is exactly seven local days even across a spring-forward', () => {
    // The UK clocks go forward on 2026-03-29, so this week is 167 hours.
    const { from, to } = windowOfWeek('2026-03-23', LONDON);
    const hours = (Date.parse(to) - Date.parse(from)) / 3_600_000;
    expect(hours).toBe(167);
  });

  it('is 169 hours across an autumn fall-back', () => {
    // The UK clocks go back on 2026-10-25.
    const { from, to } = windowOfWeek('2026-10-19', LONDON);
    expect((Date.parse(to) - Date.parse(from)) / 3_600_000).toBe(169);
  });

  it('leaves no gap between consecutive weeks', () => {
    expect(windowOfWeek('2026-09-14', LONDON).to).toBe(windowOfWeek('2026-09-21', LONDON).from);
  });
});

describe('daysCovered', () => {
  it('places an ordinary evening booking on its own local day', () => {
    expect(
      daysCovered(booking('a', '2026-09-18T18:00:00Z', '2026-09-18T20:00:00Z'), LONDON),
    ).toEqual(['2026-09-18']);
  });

  it('places it on the venue’s day, not UTC’s', () => {
    // 02:00 UTC Saturday is 19:00 Friday in Los Angeles.
    const late = booking('a', '2026-09-19T02:00:00Z', '2026-09-19T04:00:00Z');
    expect(daysCovered(late, LOS_ANGELES)).toEqual(['2026-09-18']);
    expect(daysCovered(late, LONDON)).toEqual(['2026-09-19']);
  });

  it('spans both days of an overnight slot', () => {
    // 22:00 to 02:00 local in London (BST = UTC+1).
    expect(
      daysCovered(booking('a', '2026-09-18T21:00:00Z', '2026-09-19T01:00:00Z'), LONDON),
    ).toEqual(['2026-09-18', '2026-09-19']);
  });

  it('treats a slot ending exactly at local midnight as the evening before', () => {
    expect(
      daysCovered(booking('a', '2026-09-18T21:00:00Z', '2026-09-18T23:00:00Z'), LONDON),
    ).toEqual(['2026-09-18']);
  });

  it('covers only the start when the slot does not move forwards', () => {
    expect(
      daysCovered(booking('a', '2026-09-18T20:00:00Z', '2026-09-18T20:00:00Z'), LONDON),
    ).toEqual(['2026-09-18']);
  });

  it('answers nothing for an unparseable start rather than throwing', () => {
    expect(daysCovered(booking('a', 'not-a-date', '2026-09-18T20:00:00Z'), LONDON)).toEqual([]);
  });
});

describe('layOutWeek', () => {
  const now = new Date('2026-09-16T10:00:00Z');
  const options = { weekStart: '2026-09-14' as const, timezone: LONDON, now };

  it('draws seven days, Monday to Sunday', () => {
    const week = layOutWeek([], options);
    expect(week.days).toHaveLength(7);
    expect(week.days[0]?.date).toBe('2026-09-14');
    expect(week.days[6]?.date).toBe('2026-09-20');
    expect(week.start).toBe('2026-09-14');
    expect(week.end).toBe('2026-09-20');
  });

  it('names the weeks either side', () => {
    const week = layOutWeek([], options);
    expect(week.previousWeek).toBe('2026-09-07');
    expect(week.nextWeek).toBe('2026-09-21');
  });

  it('marks the venue’s today, and only it', () => {
    const week = layOutWeek([], options);
    expect(week.days.filter((day) => day.isToday).map((day) => day.date)).toEqual(['2026-09-16']);
    expect(week.isCurrentWeek).toBe(true);
  });

  it('marks no day and no current week when looking at another one', () => {
    const week = layOutWeek([], { ...options, weekStart: '2026-10-05' });
    expect(week.days.some((day) => day.isToday)).toBe(false);
    expect(week.isCurrentWeek).toBe(false);
  });

  it('places a booking on the day it falls on', () => {
    const week = layOutWeek(
      [booking('a', '2026-09-18T18:00:00Z', '2026-09-18T20:00:00Z')],
      options,
    );
    expect(week.days.find((day) => day.date === '2026-09-18')?.bookings.map((b) => b.id)).toEqual([
      'a',
    ]);
    expect(week.days.find((day) => day.date === '2026-09-17')?.bookings).toEqual([]);
  });

  it('places an overnight booking on both its days — one booking, two columns', () => {
    const week = layOutWeek(
      [booking('a', '2026-09-18T21:00:00Z', '2026-09-19T01:00:00Z')],
      options,
    );
    const placed = week.days.filter((day) => day.bookings.length > 0).map((day) => day.date);
    expect(placed).toEqual(['2026-09-18', '2026-09-19']);
  });

  it('sorts a day’s bookings by start, then by id so the order is stable', () => {
    const week = layOutWeek(
      [
        booking('c', '2026-09-18T20:00:00Z', '2026-09-18T21:00:00Z'),
        booking('b', '2026-09-18T18:00:00Z', '2026-09-18T19:00:00Z'),
        booking('a', '2026-09-18T18:00:00Z', '2026-09-18T19:30:00Z'),
      ],
      options,
    );
    expect(week.days.find((day) => day.date === '2026-09-18')?.bookings.map((x) => x.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('quietly leaves out a booking outside the week', () => {
    // The API's overlap filter can return one whose other end is in view.
    const week = layOutWeek(
      [booking('a', '2026-09-01T18:00:00Z', '2026-09-01T20:00:00Z')],
      options,
    );
    expect(week.days.every((day) => day.bookings.length === 0)).toBe(true);
  });
});
