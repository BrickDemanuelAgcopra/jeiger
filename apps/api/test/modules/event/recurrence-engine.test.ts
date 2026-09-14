/**
 * The recurrence engine — P49's first acceptance criterion: **RRULE tests including
 * DST** (`EVT-8`).
 *
 * Every expectation is written as the wall-clock time a person in that city would
 * read, beside the UTC instant it has to be, so a failure says which of the two
 * moved:
 *
 * - **Europe/Berlin, autumn** (CEST → CET on 25 October 2026): a weekly 19:00 stays
 *   at 19:00 and its UTC instant moves from 17:00 to 18:00.
 * - **America/New_York, spring** (EST → EDT on 14 March 2027): a daily 18:30 stays
 *   at 18:30 and moves from 23:30Z to 22:30Z.
 * - **Australia/Sydney** (AEDT → AEST on 4 April 2027, the southern autumn): the
 *   other hemisphere's direction.
 * - **The gap**: 02:30 on the night New York skips 02:00–03:00 is 03:30 EDT (RFC 5545
 *   §3.3.10), and the next day is back at 02:30.
 * - **The fold**: 02:30 on the night Berlin repeats 02:00–03:00 is the first, CEST,
 *   02:30.
 * - **Patterns**: weekdays, the last Friday, the 31st (months without one are
 *   skipped), an interval, COUNT and UNTIL, and the first start always counting.
 * - **Validation**: unknown parts, time-of-day parts, sub-daily FREQ, COUNT and UNTIL
 *   together, malformed UNTIL.
 */

import { describe, expect, it } from 'vitest';

import {
  countOf,
  expandOccurrences,
  normaliseRrule,
  RecurrenceRuleError,
  untilOf,
} from '../../../src/modules/event/recurrence/recurrence-engine.js';

const FAR = new Date('2030-01-01T00:00:00Z');

function expand(rrule: string, firstStart: string, timezone: string, max = 52, through = FAR) {
  return expandOccurrences({
    rrule: normaliseRrule(rrule),
    firstStart: new Date(firstStart),
    timezone,
    through,
    maxOccurrences: max,
  });
}

const utc = (occurrences: readonly { startsAt: Date }[]): string[] =>
  occurrences.map((occurrence) => occurrence.startsAt.toISOString());
const local = (occurrences: readonly { local: string }[]): string[] =>
  occurrences.map((occurrence) => occurrence.local);

describe('daylight saving (EVT-8 acceptance: RRULE tests incl. DST)', () => {
  it('keeps a weekly Berlin meet-up at 19:00 across the October change', () => {
    // 17 October 2026 19:00 CEST = 17:00Z.
    const { occurrences } = expand('FREQ=WEEKLY;COUNT=4', '2026-10-17T17:00:00Z', 'Europe/Berlin');
    expect(local(occurrences)).toEqual([
      '2026-10-17T19:00:00+02:00[Europe/Berlin]',
      '2026-10-24T19:00:00+02:00[Europe/Berlin]',
      '2026-10-31T19:00:00+01:00[Europe/Berlin]',
      '2026-11-07T19:00:00+01:00[Europe/Berlin]',
    ]);
    expect(utc(occurrences)).toEqual([
      '2026-10-17T17:00:00.000Z',
      '2026-10-24T17:00:00.000Z',
      '2026-10-31T18:00:00.000Z',
      '2026-11-07T18:00:00.000Z',
    ]);
  });

  it('keeps a daily New York class at 18:30 across the March change', () => {
    // 12 March 2027 18:30 EST = 23:30Z.
    const { occurrences } = expand(
      'FREQ=DAILY;COUNT=4',
      '2027-03-12T23:30:00Z',
      'America/New_York',
    );
    expect(utc(occurrences)).toEqual([
      '2027-03-12T23:30:00.000Z',
      '2027-03-13T23:30:00.000Z',
      '2027-03-14T22:30:00.000Z',
      '2027-03-15T22:30:00.000Z',
    ]);
    expect(occurrences.every((occurrence) => occurrence.local.includes('T18:30:00'))).toBe(true);
  });

  it('follows the southern hemisphere, where April is the autumn change', () => {
    // 2 April 2027 10:00 AEDT (+11) = 23:00Z the day before.
    const { occurrences } = expand(
      'FREQ=DAILY;COUNT=3',
      '2027-04-01T23:00:00Z',
      'Australia/Sydney',
    );
    expect(local(occurrences)).toEqual([
      '2027-04-02T10:00:00+11:00[Australia/Sydney]',
      '2027-04-03T10:00:00+11:00[Australia/Sydney]',
      '2027-04-04T10:00:00+10:00[Australia/Sydney]',
    ]);
    expect(utc(occurrences)[2]).toBe('2027-04-04T00:00:00.000Z');
  });

  it('moves a time that does not exist forward by the gap, then returns to it', () => {
    // 13 March 2027 02:30 EST = 07:30Z; on the 14th, 02:30 does not exist.
    const { occurrences } = expand(
      'FREQ=DAILY;COUNT=3',
      '2027-03-13T07:30:00Z',
      'America/New_York',
    );
    expect(local(occurrences)).toEqual([
      '2027-03-13T02:30:00-05:00[America/New_York]',
      '2027-03-14T03:30:00-04:00[America/New_York]',
      '2027-03-15T02:30:00-04:00[America/New_York]',
    ]);
  });

  it('takes the earlier of a time that exists twice', () => {
    // 24 October 2026 02:30 CEST = 00:30Z; on the 25th, 02:30 happens twice.
    const { occurrences } = expand('FREQ=DAILY;COUNT=3', '2026-10-24T00:30:00Z', 'Europe/Berlin');
    expect(local(occurrences)[1]).toBe('2026-10-25T02:30:00+02:00[Europe/Berlin]');
    expect(utc(occurrences)).toEqual([
      '2026-10-24T00:30:00.000Z',
      '2026-10-25T00:30:00.000Z',
      '2026-10-26T01:30:00.000Z',
    ]);
  });

  it('keeps a monthly last-Friday rule at its local time across November', () => {
    const { occurrences } = expand(
      'FREQ=MONTHLY;BYDAY=-1FR;COUNT=3',
      '2026-10-30T22:30:00Z', // Friday 30 October 18:30 EDT
      'America/New_York',
    );
    expect(local(occurrences)).toEqual([
      '2026-10-30T18:30:00-04:00[America/New_York]',
      '2026-11-27T18:30:00-05:00[America/New_York]',
      '2026-12-25T18:30:00-05:00[America/New_York]',
    ]);
  });
});

describe('patterns (daily / weekly / monthly / custom)', () => {
  it('repeats on the chosen weekdays, and counts the first start even off-pattern', () => {
    // Wednesday 14 October 2026, 19:00 CEST; the rule is Mondays and Thursdays.
    const { occurrences } = expand(
      'FREQ=WEEKLY;BYDAY=MO,TH;COUNT=4',
      '2026-10-14T17:00:00Z',
      'Europe/Berlin',
    );
    expect(local(occurrences).map((value) => value.slice(0, 10))).toEqual([
      '2026-10-14',
      '2026-10-15',
      '2026-10-19',
      '2026-10-22',
    ]);
  });

  it('skips months without a 31st', () => {
    const { occurrences } = expand(
      'FREQ=MONTHLY;BYMONTHDAY=31;COUNT=3',
      '2027-01-31T10:00:00Z',
      'UTC',
    );
    expect(utc(occurrences)).toEqual([
      '2027-01-31T10:00:00.000Z',
      '2027-03-31T10:00:00.000Z',
      '2027-05-31T10:00:00.000Z',
    ]);
  });

  it('honours an interval and UNTIL', () => {
    const { occurrences, exhausted } = expand(
      'FREQ=DAILY;INTERVAL=3;UNTIL=20261110T235959Z',
      '2026-11-01T09:00:00Z',
      'UTC',
    );
    expect(utc(occurrences)).toEqual([
      '2026-11-01T09:00:00.000Z',
      '2026-11-04T09:00:00.000Z',
      '2026-11-07T09:00:00.000Z',
      '2026-11-10T09:00:00.000Z',
    ]);
    expect(exhausted).toBe(true);
  });

  it('expands a custom yearly rule', () => {
    const { occurrences } = expand(
      'RRULE:FREQ=YEARLY;BYMONTH=5;BYMONTHDAY=1;COUNT=2',
      '2027-05-01T12:00:00Z',
      'UTC',
    );
    expect(utc(occurrences)).toEqual(['2027-05-01T12:00:00.000Z', '2028-05-01T12:00:00.000Z']);
  });
});

describe('windows and the max-repeats cap', () => {
  it('stops at the window and says the rule has more', () => {
    const result = expand(
      'FREQ=DAILY',
      '2026-11-01T09:00:00Z',
      'UTC',
      52,
      new Date('2026-11-03T09:00:00Z'),
    );
    expect(result.occurrences).toHaveLength(3);
    expect(result.exhausted).toBe(false);
  });

  it('stops an endless rule at the cap and calls it exhausted', () => {
    const result = expand('FREQ=WEEKLY', '2026-11-01T09:00:00Z', 'UTC', 5);
    expect(result.occurrences.map((occurrence) => occurrence.index)).toEqual([0, 1, 2, 3, 4]);
    expect(result.exhausted).toBe(true);
  });

  it('lets the cap win over a larger COUNT', () => {
    expect(
      expand('FREQ=DAILY;COUNT=200', '2026-11-01T09:00:00Z', 'UTC', 10).occurrences,
    ).toHaveLength(10);
  });
});

describe('normaliseRrule', () => {
  it('canonicalises order, case and prefix', () => {
    expect(normaliseRrule('rrule:count=3;freq=weekly;byday=mo')).toBe(
      'FREQ=WEEKLY;COUNT=3;BYDAY=MO',
    );
    expect(countOf('FREQ=WEEKLY;COUNT=3')).toBe(3);
    expect(untilOf('FREQ=DAILY;UNTIL=20271231T235959Z')?.toISOString()).toBe(
      '2027-12-31T23:59:59.000Z',
    );
  });

  it.each([
    ['FREQ=HOURLY', 'repeats'],
    ['FREQ=DAILY;BYHOUR=9', 'BYHOUR'],
    ['FREQ=DAILY;FOO=1', 'FOO'],
    ['INTERVAL=2', 'FREQ'],
    ['FREQ=DAILY;COUNT=3;UNTIL=20271231T000000Z', 'not both'],
    ['FREQ=DAILY;UNTIL=20271231', 'UNTIL'],
    ['FREQ=DAILY;COUNT=0', 'COUNT'],
    ['FREQ=DAILY;COUNT=5000', 'COUNT'],
    ['FREQ=DAILY;INTERVAL=0', 'INTERVAL'],
    ['FREQ=DAILY;FREQ=WEEKLY', 'twice'],
    ['FREQ=DAILY;;COUNT=2', 'rule part'],
    ['FREQ=MONTHLY;BYMONTHDAY=40', 'BYMONTHDAY'],
    ['FREQ=WEEKLY;BYDAY=XX', 'BYDAY'],
    ['FREQ=WEEKLY;WKST=XX', 'WKST'],
  ])('refuses %s', (rule, message) => {
    expect(() => normaliseRrule(rule)).toThrow(RecurrenceRuleError);
    expect(() => normaliseRrule(rule)).toThrow(message);
  });
});
