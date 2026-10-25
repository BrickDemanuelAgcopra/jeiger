/**
 * The hours engine (`BIZ-1`, `BIZ-6`) — P19's first acceptance criterion,
 * "**hours-engine unit tests across DST/holidays**".
 *
 * It is asserted here rather than in `apps/api` because the engine is pure:
 * `evaluateOpenState` takes a schedule, a zone and an instant, and the service
 * around it does nothing but read rows. Every case below is a *decision* the
 * engine makes, not a consequence of one:
 *
 * - **A day is 24 hours long except when it is not.** Every DST case is written
 *   as an overnight shift crossing the transition, because that is where an
 *   implementation that added 1 440 minutes to an instant would be wrong by an
 *   hour and would look right on all 363 other days of the year.
 * - **Both ambiguities are resolved deliberately.** A spring-forward gap
 *   resolves forward, a fall-back repeat resolves to the earlier pass, and both
 *   are asserted rather than left to whatever the arithmetic happened to do.
 * - **Precedence is total.** Five layers, and each test pins one beating the
 *   one below it.
 *
 * The 2026 transition dates were read from ICU (`Intl`), not from memory:
 * America/New_York springs forward on 2026-03-08 and falls back on 2026-11-01;
 * Australia/Sydney — the southern hemisphere, so the transitions run the other
 * way — ends DST on 2026-04-05 and starts it on 2026-10-04.
 */

import { describe, expect, it } from 'vitest';

import {
  addCalendarDays,
  closureOn,
  EMPTY_SCHEDULE,
  evaluateOpenState,
  findOverlappingIntervals,
  instantOfZoned,
  isOpenNow,
  isSupportedTimezone,
  localDateOf,
  minutesOfClockTime,
  openingWindows,
  resolveDay,
  weekdayOf,
  type BusinessSchedule,
  type DatedHours,
  type HoursClosure,
  type WeeklyHours,
} from '../src/business-hours.js';

const NY = 'America/New_York';
const SYDNEY = 'Australia/Sydney';
const KOLKATA = 'Asia/Kolkata';
const TOKYO = 'Asia/Tokyo';

/** A bar open 20:00–03:00 every night — the shape that crosses every transition. */
const NIGHTLY: WeeklyHours = Object.fromEntries(
  [0, 1, 2, 3, 4, 5, 6].map((day) => [String(day), [{ opens: '20:00', closes: '03:00' }]]),
);

/** Nine to five, Monday to Friday. */
const OFFICE: WeeklyHours = Object.fromEntries(
  [1, 2, 3, 4, 5].map((day) => [String(day), [{ opens: '09:00', closes: '17:00' }]]),
);

function schedule(overrides: Partial<BusinessSchedule> = {}): BusinessSchedule {
  return { ...EMPTY_SCHEDULE, ...overrides };
}

function dated(date: string, intervals: DatedHours['intervals'], label: string | null): DatedHours {
  return { date, closed: intervals.length === 0, intervals, label };
}

/** London's wall clock on a day of October 2026, as the instant it names. */
const london = (day: number, hour: number) =>
  instantOfZoned('Europe/London', {
    year: 2026,
    month: 10,
    day,
    hour,
    minute: 0,
  }).toISOString();

describe('time-zone conversion', () => {
  it('round-trips a wall clock through an instant in a zone with no DST', () => {
    const instant = instantOfZoned(TOKYO, { year: 2026, month: 6, day: 1, hour: 9, minute: 30 });
    expect(instant.toISOString()).toBe('2026-06-01T00:30:00.000Z');
    expect(localDateOf(TOKYO, instant)).toBe('2026-06-01');
  });

  it('handles a half-hour offset', () => {
    const instant = instantOfZoned(KOLKATA, { year: 2026, month: 6, day: 1, hour: 9, minute: 0 });
    expect(instant.toISOString()).toBe('2026-06-01T03:30:00.000Z');
  });

  it('resolves a spring-forward gap forward to the instant the clock jumps to', () => {
    // 02:30 on 2026-03-08 in New York does not exist: the clock goes 01:59:59
    // to 03:00:00. The engine answers 03:30 EDT, which is the same instant a
    // 60-minute wait from 01:30 EST reaches.
    const instant = instantOfZoned(NY, { year: 2026, month: 3, day: 8, hour: 2, minute: 30 });
    expect(instant.toISOString()).toBe('2026-03-08T07:30:00.000Z');
  });

  it('resolves a fall-back repeat to the earlier of the two passes', () => {
    // 01:30 on 2026-11-01 in New York happens twice: 05:30Z (EDT) and 06:30Z
    // (EST). A bar closing at 01:30 closes on the first pass.
    const instant = instantOfZoned(NY, { year: 2026, month: 11, day: 1, hour: 1, minute: 30 });
    expect(instant.toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });

  // East of Greenwich the wall time read as UTC is already past the change, so a
  // solver that starts there settles on the later pass (TASK-168: London's
  // business-page post was scheduled an hour late on 2026-10-25).
  it.each([
    [
      'Europe/London',
      { year: 2026, month: 10, day: 25, hour: 1, minute: 30 },
      '2026-10-25T00:30:00.000Z',
    ],
    [
      'Australia/Sydney',
      { year: 2026, month: 4, day: 5, hour: 2, minute: 30 },
      '2026-04-04T15:30:00.000Z',
    ],
  ])(
    'resolves a fall-back repeat east of Greenwich to the earlier pass too (%s)',
    (zone, wall, want) => {
      expect(instantOfZoned(zone, wall).toISOString()).toBe(want);
    },
  );

  it.each([
    // 01:30 on 2026-03-29 in London does not exist (01:00 GMT -> 02:00 BST).
    [
      'Europe/London',
      { year: 2026, month: 3, day: 29, hour: 1, minute: 30 },
      '2026-03-29T01:30:00.000Z',
    ],
    // 02:30 on 2026-10-04 in Sydney does not exist (02:00 AEST -> 03:00 AEDT).
    [
      'Australia/Sydney',
      { year: 2026, month: 10, day: 4, hour: 2, minute: 30 },
      '2026-10-03T16:30:00.000Z',
    ],
  ])('resolves a spring-forward gap east of Greenwich forward too (%s)', (zone, wall, want) => {
    expect(instantOfZoned(zone, wall).toISOString()).toBe(want);
  });

  it("converts the hours either side of a change with that side's offset", () => {
    expect(london(25, 0)).toBe('2026-10-24T23:00:00.000Z');
    expect(london(25, 2)).toBe('2026-10-25T02:00:00.000Z');
    expect(london(24, 12)).toBe('2026-10-24T11:00:00.000Z');
    expect(london(26, 12)).toBe('2026-10-26T12:00:00.000Z');
  });

  it('knows which zones exist', () => {
    expect(isSupportedTimezone(NY)).toBe(true);
    expect(isSupportedTimezone('Mars/Olympus_Mons')).toBe(false);
  });
});

describe('calendar arithmetic', () => {
  it('crosses month and year boundaries', () => {
    expect(addCalendarDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addCalendarDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addCalendarDays('2026-01-01', -1)).toBe('2025-12-31');
  });

  it('reads weekdays with Sunday at zero', () => {
    expect(weekdayOf('2026-03-08')).toBe(0);
    expect(weekdayOf('2026-03-09')).toBe(1);
  });

  it('reads 24:00 as the end of the day', () => {
    expect(minutesOfClockTime('24:00')).toBe(1440);
    expect(minutesOfClockTime('00:00')).toBe(0);
  });
});

describe('regular hours', () => {
  const office = schedule({ weekly: OFFICE });

  it('is open inside the interval and closed outside it', () => {
    // 2026-06-01 is a Monday.
    expect(isOpenNow(office, NY, new Date('2026-06-01T14:00:00Z'))).toBe(true); // 10:00 EDT
    expect(isOpenNow(office, NY, new Date('2026-06-01T22:00:00Z'))).toBe(false); // 18:00 EDT
  });

  it('is closed on a weekday with no entry', () => {
    // 2026-06-06 is a Saturday; OFFICE names Monday to Friday only.
    const state = evaluateOpenState(office, NY, new Date('2026-06-06T14:00:00Z'));
    expect(state.state).toBe('closed');
    // The next opening is Monday 09:00 EDT.
    expect(state.opensAt).toBe('2026-06-08T13:00:00.000Z');
  });

  it('reports when the current opening ends', () => {
    const state = evaluateOpenState(office, NY, new Date('2026-06-01T14:00:00Z'));
    expect(state.state).toBe('open');
    expect(state.closesAt).toBe('2026-06-01T21:00:00.000Z'); // 17:00 EDT
  });

  it('answers nothing about the next opening when no hours are written', () => {
    const state = evaluateOpenState(EMPTY_SCHEDULE, NY, new Date('2026-06-01T14:00:00Z'));
    expect(state).toEqual({ state: 'closed' });
  });

  it('treats 00:00–24:00 as open all day, including at local midnight', () => {
    const always = schedule({ weekly: { '1': [{ opens: '00:00', closes: '24:00' }] } });
    // 2026-06-01 is a Monday; 04:00Z is 00:00 EDT.
    expect(isOpenNow(always, NY, new Date('2026-06-01T04:00:00Z'))).toBe(true);
    expect(isOpenNow(always, NY, new Date('2026-06-02T03:59:00Z'))).toBe(true); // 23:59 EDT
    expect(isOpenNow(always, NY, new Date('2026-06-02T04:00:00Z'))).toBe(false); // Tuesday 00:00
  });
});

describe('overnight intervals', () => {
  const bar = schedule({ weekly: NIGHTLY });

  it('is open in the small hours on the strength of the previous day', () => {
    // 2026-06-02T06:00Z is 02:00 EDT on Tuesday — inside Monday's 20:00–03:00.
    const state = evaluateOpenState(bar, NY, new Date('2026-06-02T06:00:00Z'));
    expect(state.state).toBe('open');
    expect(state.closesAt).toBe('2026-06-02T07:00:00.000Z'); // 03:00 EDT
  });

  it('is closed between the small-hours close and the evening open', () => {
    expect(isOpenNow(bar, NY, new Date('2026-06-02T12:00:00Z'))).toBe(false); // 08:00 EDT
  });

  it('closes an 18:00–18:00 interval a full day later', () => {
    const roundTheClock = schedule({ weekly: { '1': [{ opens: '18:00', closes: '18:00' }] } });
    const state = evaluateOpenState(roundTheClock, NY, new Date('2026-06-02T12:00:00Z'));
    expect(state.state).toBe('open');
    expect(state.closesAt).toBe('2026-06-02T22:00:00.000Z'); // Tuesday 18:00 EDT
  });
});

describe('DST — the northern hemisphere', () => {
  const bar = schedule({ weekly: NIGHTLY });

  it('shortens the spring-forward night by an hour', () => {
    // Saturday 2026-03-07 20:00 EST is 2026-03-08T01:00Z; the shift ends at
    // 03:00 EDT on the 8th, which is 07:00Z — six wall-clock hours that are
    // five real ones, because 02:00–03:00 never happened.
    const opened = evaluateOpenState(bar, NY, new Date('2026-03-08T01:30:00Z'));
    expect(opened.state).toBe('open');
    expect(opened.closesAt).toBe('2026-03-08T07:00:00.000Z');

    const closed = new Date('2026-03-08T07:00:00Z').getTime();
    const openedAt = new Date('2026-03-08T01:00:00Z').getTime();
    expect((closed - openedAt) / 3_600_000).toBe(6);

    // 01:59 EST — the last minute before the jump — is still inside the shift.
    expect(isOpenNow(bar, NY, new Date('2026-03-08T06:59:00Z'))).toBe(true);
    // 03:00 EDT is the close, not an hour into it.
    expect(isOpenNow(bar, NY, new Date('2026-03-08T07:00:00Z'))).toBe(false);
  });

  it('lengthens the fall-back night by an hour', () => {
    // Saturday 2026-10-31 20:00 EDT is 2026-11-01T00:00Z; 03:00 on the 1st is
    // EST, so 08:00Z — seven real hours for six wall-clock ones.
    const state = evaluateOpenState(bar, NY, new Date('2026-11-01T04:00:00Z'));
    expect(state.state).toBe('open');
    expect(state.closesAt).toBe('2026-11-01T08:00:00.000Z');

    // 01:30 happens twice. The bar is open on both passes, because both fall
    // inside the one interval — which is the property an offset-blind
    // implementation gets wrong on the second.
    expect(isOpenNow(bar, NY, new Date('2026-11-01T05:30:00Z'))).toBe(true);
    expect(isOpenNow(bar, NY, new Date('2026-11-01T06:30:00Z'))).toBe(true);
    expect(isOpenNow(bar, NY, new Date('2026-11-01T08:00:00Z'))).toBe(false);
  });

  it('opens at 03:00 when the opening time falls inside the spring-forward gap', () => {
    // An opening at 02:30 on the transition day names a wall clock that does
    // not exist. It resolves forward rather than vanishing.
    const early = schedule({ weekly: { '0': [{ opens: '02:30', closes: '06:00' }] } });
    const state = evaluateOpenState(early, NY, new Date('2026-03-08T06:00:00Z')); // 01:00 EST
    expect(state.state).toBe('closed');
    expect(state.opensAt).toBe('2026-03-08T07:30:00.000Z'); // 03:30 EDT
  });
});

describe('DST — the southern hemisphere', () => {
  const bar = schedule({ weekly: NIGHTLY });

  it('lengthens the night when Sydney leaves DST in April', () => {
    // Saturday 2026-04-04 20:00 AEDT (+11) is 2026-04-04T09:00Z; 03:00 on the
    // 5th is AEST (+10), so 17:00Z — seven real hours. The northern
    // hemisphere's November, in April.
    const state = evaluateOpenState(bar, SYDNEY, new Date('2026-04-04T14:00:00Z'));
    expect(state.state).toBe('open');
    expect(state.closesAt).toBe('2026-04-04T17:00:00.000Z');
  });

  it('shortens the night when Sydney enters DST in October', () => {
    // Saturday 2026-10-03 20:00 AEST (+10) is 2026-10-03T10:00Z; 03:00 on the
    // 4th is AEDT (+11), so 16:00Z — five real hours.
    const state = evaluateOpenState(bar, SYDNEY, new Date('2026-10-03T12:00:00Z'));
    expect(state.state).toBe('open');
    expect(state.closesAt).toBe('2026-10-03T16:00:00.000Z');
  });
});

describe('DST — zones that never change', () => {
  const bar = schedule({ weekly: NIGHTLY });

  it('gives every night the same length in Tokyo', () => {
    const march = evaluateOpenState(bar, TOKYO, new Date('2026-03-07T13:00:00Z')); // 22:00 JST
    expect(march.closesAt).toBe('2026-03-07T18:00:00.000Z'); // 03:00 JST on the 8th
    const november = evaluateOpenState(bar, TOKYO, new Date('2026-11-01T13:00:00Z'));
    expect(november.closesAt).toBe('2026-11-01T18:00:00.000Z');
  });

  it('keeps the half-hour offset in Kolkata across the year', () => {
    const state = evaluateOpenState(bar, KOLKATA, new Date('2026-03-08T16:30:00Z')); // 22:00 IST
    expect(state.state).toBe('open');
    expect(state.closesAt).toBe('2026-03-08T21:30:00.000Z'); // 03:00 IST on the 9th
  });
});

describe('precedence — holidays, special hours and closures', () => {
  const christmas = dated('2026-12-25', [], 'Christmas Day');

  it('lets a holiday template close a day the weekly hours open', () => {
    const withTemplate = schedule({ weekly: OFFICE, holidays: [christmas] });
    // 2026-12-25 is a Friday, which OFFICE opens.
    const state = evaluateOpenState(withTemplate, NY, new Date('2026-12-25T15:00:00Z'));
    expect(state.state).toBe('closed');
    // Monday the 28th.
    expect(state.opensAt).toBe('2026-12-28T14:00:00.000Z');
  });

  it('lets a business override the template it adopted', () => {
    // The one reason a business adopts a template and then edits a date: it
    // opens for half a day when the template says closed.
    const overridden = schedule({
      weekly: OFFICE,
      holidays: [christmas],
      special: [dated('2026-12-25', [{ opens: '10:00', closes: '14:00' }], 'Half day')],
    });
    const state = evaluateOpenState(overridden, NY, new Date('2026-12-25T16:00:00Z')); // 11:00 EST
    expect(state.state).toBe('open');
    expect(state.label).toBe('Half day');
    expect(state.closesAt).toBe('2026-12-25T19:00:00.000Z');
  });

  it('lets special hours open a weekday the weekly schedule closes', () => {
    const boxingDay = schedule({
      weekly: OFFICE,
      special: [dated('2026-12-26', [{ opens: '11:00', closes: '15:00' }], 'Boxing Day')],
    });
    // 2026-12-26 is a Saturday.
    expect(isOpenNow(boxingDay, NY, new Date('2026-12-26T17:00:00Z'))).toBe(true);
  });

  it('lets a temporary closure beat both, and reports the reopening', () => {
    const refurbishment: HoursClosure = {
      kind: 'temporary',
      startsOn: '2026-12-21',
      endsOn: '2026-12-27',
    };
    const closed = schedule({
      weekly: OFFICE,
      special: [dated('2026-12-26', [{ opens: '11:00', closes: '15:00' }], 'Boxing Day')],
      closures: [refurbishment],
    });

    const state = evaluateOpenState(closed, NY, new Date('2026-12-26T17:00:00Z'));
    expect(state.state).toBe('closed_temporarily');
    // The 28th is the Monday after the closure ends.
    expect(state.opensAt).toBe('2026-12-28T14:00:00.000Z');
  });

  it('is closed on the last day of an inclusive closure', () => {
    const closed = schedule({
      weekly: OFFICE,
      closures: [{ kind: 'temporary', startsOn: '2026-06-01', endsOn: '2026-06-01' }],
    });
    expect(evaluateOpenState(closed, NY, new Date('2026-06-01T14:00:00Z')).state).toBe(
      'closed_temporarily',
    );
    expect(isOpenNow(closed, NY, new Date('2026-06-02T14:00:00Z'))).toBe(true);
  });

  it('lets a permanent closure beat everything, and reports no reopening', () => {
    const gone = schedule({
      weekly: OFFICE,
      special: [dated('2026-12-26', [{ opens: '11:00', closes: '15:00' }], 'Boxing Day')],
      closures: [{ kind: 'permanent', startsOn: '2026-12-01', endsOn: null }],
    });
    expect(evaluateOpenState(gone, NY, new Date('2026-12-26T17:00:00Z'))).toEqual({
      state: 'closed_permanently',
    });
  });

  it('lets a shift in progress finish when a closure begins the next day', () => {
    // The decision recorded in `openingsStartingOn`: a closure applies to the
    // date an interval *starts* on, so "closed from the 5th" does not turn the
    // lights off mid-service on the night of the 4th.
    const bar = schedule({
      weekly: NIGHTLY,
      closures: [{ kind: 'temporary', startsOn: '2026-06-05', endsOn: '2026-06-10' }],
    });
    // 01:00 EDT on the 5th, inside the shift that opened at 20:00 on the 4th.
    expect(isOpenNow(bar, NY, new Date('2026-06-05T05:00:00Z'))).toBe(true);
    // 21:00 EDT on the 5th — the closure's own night.
    expect(isOpenNow(bar, NY, new Date('2026-06-06T01:00:00Z'))).toBe(false);
  });

  it('reports no reopening when the closure outlasts the horizon', () => {
    const long = schedule({
      weekly: OFFICE,
      closures: [{ kind: 'temporary', startsOn: '2026-06-01', endsOn: '2026-09-01' }],
    });
    expect(evaluateOpenState(long, NY, new Date('2026-06-01T14:00:00Z'))).toEqual({
      state: 'closed_temporarily',
    });
  });

  it('prefers a permanent closure to a temporary one covering the same day', () => {
    const both = schedule({
      closures: [
        { kind: 'temporary', startsOn: '2026-06-01', endsOn: '2026-06-30' },
        { kind: 'permanent', startsOn: '2026-06-10', endsOn: null },
      ],
    });
    expect(closureOn(both, '2026-06-15')?.kind).toBe('permanent');
    expect(closureOn(both, '2026-06-05')?.kind).toBe('temporary');
    expect(closureOn(both, '2026-05-31')).toBeUndefined();
  });

  it('resolves a day to the layer that decided it', () => {
    const withBoth = schedule({
      weekly: OFFICE,
      holidays: [christmas],
      special: [dated('2026-12-25', [{ opens: '10:00', closes: '14:00' }], 'Half day')],
    });
    expect(resolveDay(withBoth, '2026-12-25').label).toBe('Half day');
    expect(resolveDay(withBoth, '2026-12-24').label).toBeNull();
    expect(resolveDay(withBoth, '2026-12-24').intervals).toHaveLength(1);
  });
});

describe('overlap detection', () => {
  it('finds two intervals that share a minute', () => {
    expect(
      findOverlappingIntervals([
        { opens: '09:00', closes: '13:00' },
        { opens: '12:00', closes: '17:00' },
      ]),
    ).toBeDefined();
  });

  it('accepts a split shift that does not', () => {
    expect(
      findOverlappingIntervals([
        { opens: '09:00', closes: '13:00' },
        { opens: '14:00', closes: '17:00' },
      ]),
    ).toBeUndefined();
  });

  it('sees an overnight interval running into a morning one', () => {
    expect(
      findOverlappingIntervals([
        { opens: '20:00', closes: '03:00' },
        { opens: '02:00', closes: '06:00' },
      ]),
    ).toBeDefined();
  });
});

describe('openingWindows — the index expansion (SRCH-3)', () => {
  /*
   * The search index cannot evaluate a wall clock: every document has its own
   * zone and no query language will apply per-document zones to `now`. So a
   * business's schedule is expanded here into concrete UTC intervals and stored
   * as a `date_range`, where "open right now" becomes a `term` query on the
   * instant. These tests pin the properties that expansion has to have for that
   * substitution to be exact.
   */
  it('agrees with the engine at every hour of a week', () => {
    // The property that matters: a `term` query against the expanded windows
    // has to answer `isOpenNow` for the same instant, or the index and the
    // business page would disagree about whether a shop is open.
    const bar = schedule({ weekly: NIGHTLY });
    const from = '2026-06-01';
    const windows = openingWindows(bar, NY, addCalendarDays(from, -1), 9);

    for (let hour = 0; hour < 7 * 24; hour += 1) {
      const at = new Date(Date.parse('2026-06-01T00:00:00Z') + hour * 3_600_000);
      const covered = windows.some((window) => window.opensAt <= at && at < window.closesAt);
      expect(covered).toBe(isOpenNow(bar, NY, at));
    }
  });

  it('carries an overnight window on the day it opened', () => {
    // Which is why a caller wanting coverage of a date has to start a day
    // earlier — the rule `evaluateOpenState` follows when it looks at yesterday.
    const bar = schedule({ weekly: NIGHTLY });
    const [first] = openingWindows(bar, NY, '2026-06-01', 1);

    expect(first?.opensAt.toISOString()).toBe('2026-06-02T00:00:00.000Z'); // 20:00 EDT
    expect(first?.closesAt.toISOString()).toBe('2026-06-02T07:00:00.000Z'); // 03:00 EDT next day
  });

  it('is sorted, so the first future window is the next opening', () => {
    const office = schedule({ weekly: OFFICE });
    const windows = openingWindows(office, NY, '2026-06-01', 14);

    expect(windows.length).toBeGreaterThan(1);
    for (let i = 1; i < windows.length; i += 1) {
      expect(windows[i]!.opensAt.getTime()).toBeGreaterThanOrEqual(
        windows[i - 1]!.opensAt.getTime(),
      );
    }
  });

  it('drops a closed date entirely rather than marking it', () => {
    // A closure is the absence of an opening, not an opening with a flag —
    // which is what lets the index answer "open now" from these ranges alone.
    const closure: HoursClosure = {
      startsOn: '2026-06-03',
      endsOn: '2026-06-04',
      kind: 'temporary',
    };
    const office = schedule({ weekly: OFFICE, closures: [closure] });
    const dates = openingWindows(office, NY, '2026-06-01', 7).map((window) =>
      localDateOf(NY, window.opensAt),
    );

    expect(dates).not.toContain('2026-06-03');
    expect(dates).not.toContain('2026-06-04');
    expect(dates).toContain('2026-06-05');
  });

  it('spans a DST transition without gaining or losing an hour', () => {
    // 2026-11-01 falls back in New York; the 20:00–03:00 shift is nine hours
    // long that night rather than seven.
    const bar = schedule({ weekly: NIGHTLY });
    const [night] = openingWindows(bar, NY, '2026-10-31', 1);

    expect(night).toBeDefined();
    expect(night!.closesAt.getTime() - night!.opensAt.getTime()).toBe(8 * 3_600_000);
  });

  it('expands nothing for a schedule with no hours', () => {
    expect(openingWindows(EMPTY_SCHEDULE, NY, '2026-06-01', 14)).toEqual([]);
  });
});
