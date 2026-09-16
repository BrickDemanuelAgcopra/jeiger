/**
 * `src/event-form.ts` — P52's event form and page rules (moved here in P56,
 * when `apps/mobile` grew the same form).
 *
 * The properties worth protecting:
 *
 * - **The RPS Challenge hides every other cost input** (`CS-2`).
 * - **Money never passes through a float** on the way from an input to minor units.
 * - **The send checklist refuses what the API refuses**, so the button is not
 *   enabled for a send that cannot succeed.
 * - **A calendar puts an event on the day it starts in its own zone**, which for
 *   a late start west of UTC is not the day UTC says.
 */

import { describe, expect, it } from 'vitest';

import {
  eventsByDay,
  googleCalendarUrl,
  minorToMajorString,
  monthGrid,
  parseMajorToMinor,
  parseMonth,
  schemeInputs,
  sendReadiness,
  shiftMonth,
} from '../src/event-form.js';

const ID = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';

describe('schemeInputs', () => {
  it('hides every cost input under the RPS Challenge (CS-2)', () => {
    expect(schemeInputs('RPS_CHALLENGE')).toEqual({
      estimate: false,
      override: false,
      table: false,
      percentages: false,
    });
  });

  it('shows the estimate, override and table otherwise, and percentages only under CUSTOM', () => {
    for (const scheme of ['ORGANIZER_ALL', 'EQUAL', 'FIFTY_FIFTY'] as const) {
      expect(schemeInputs(scheme)).toEqual({
        estimate: true,
        override: true,
        table: true,
        percentages: false,
      });
    }
    expect(schemeInputs('CUSTOM').percentages).toBe(true);
  });

  it('shows the estimate alone before a scheme is chosen', () => {
    expect(schemeInputs(null)).toEqual({
      estimate: true,
      override: false,
      table: false,
      percentages: false,
    });
  });
});

describe('money inputs', () => {
  it('parses major units into integer minor units without a float', () => {
    expect(parseMajorToMinor('45.5')).toBe(4550);
    expect(parseMajorToMinor('45,50')).toBe(4550);
    expect(parseMajorToMinor('0.07')).toBe(7);
    expect(parseMajorToMinor('1200', 0)).toBe(1200);
    // 0.1 + 0.2 territory: a float would give 30.000000000000004.
    expect(parseMajorToMinor('0.30')).toBe(30);
  });

  it('refuses more fraction digits than the currency has, and anything not a number', () => {
    expect(parseMajorToMinor('1.234')).toBeUndefined();
    expect(parseMajorToMinor('12.5', 0)).toBeUndefined();
    expect(parseMajorToMinor('-3')).toBeUndefined();
    expect(parseMajorToMinor('ten')).toBeUndefined();
  });

  it('prints minor units back', () => {
    expect(minorToMajorString(4550)).toBe('45.50');
    expect(minorToMajorString(7)).toBe('0.07');
    expect(minorToMajorString(1200, 0)).toBe('1200');
  });
});

describe('sendReadiness', () => {
  const complete = {
    type: 'meetup' as const,
    title: 'Dinner',
    startsAt: '2026-10-01T18:00:00.000Z',
    durationMin: 120,
    timezone: 'Europe/London',
  };

  it('is ready with everything the API asks for', () => {
    expect(sendReadiness(complete, [{ id: ID }], { scheme: 'EQUAL', errors: [] })).toEqual([]);
  });

  it('names each missing piece', () => {
    expect(
      sendReadiness(
        { type: 'meetup', title: ' ', startsAt: null, durationMin: null, timezone: null },
        [],
        { scheme: null, errors: [] },
      ),
    ).toEqual(['title', 'startsAt', 'duration', 'timezone', 'participants', 'scheme']);
  });

  it('refuses a Date Event with anything but one invitee', () => {
    expect(
      sendReadiness({ ...complete, type: 'date' }, [{ id: ID }, { id: `${ID.slice(0, -1)}2` }], {
        scheme: 'RPS_CHALLENGE',
        errors: [],
      }),
    ).toEqual(['dateInvitee']);
  });

  it('refuses terms whose re-validation found errors', () => {
    expect(
      sendReadiness(complete, [{ id: ID }], {
        scheme: 'CUSTOM',
        errors: [{ field: 'shares', code: 'sum_not_100', message: 'x' }],
      }),
    ).toEqual(['costShare']);
  });

  it('asks nothing about cost of a kind with no cost share', () => {
    expect(sendReadiness({ ...complete, type: 'standard' }, [{ id: ID }], null)).toEqual([]);
  });
});

describe('calendar', () => {
  it('lays a month out Monday first, padded with nulls', () => {
    // September 2026 starts on a Tuesday and has 30 days.
    const weeks = monthGrid(2026, 9);
    expect(weeks[0]?.[0]).toBeNull();
    expect(weeks[0]?.[1]).toBe('2026-09-01');
    expect(weeks.flat().filter((day) => day !== null)).toHaveLength(30);
    expect(weeks.every((week) => week.length === 7)).toBe(true);
  });

  it('parses and shifts months across a year', () => {
    const now = new Date('2026-09-15T00:00:00Z');
    expect(parseMonth('2027-01', now)).toEqual({ year: 2027, month: 1 });
    expect(parseMonth('2027-13', now)).toEqual({ year: 2026, month: 9 });
    expect(parseMonth(undefined, now)).toEqual({ year: 2026, month: 9 });
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
  });

  it('puts an event on the day it starts in its own zone, once', () => {
    const late = {
      id: ID,
      // 23:30 on 1 October in Los Angeles is 2 October in UTC.
      startsAt: '2026-10-02T06:30:00.000Z',
      timezone: 'America/Los_Angeles',
    };
    const byDay = eventsByDay([late, late, { id: 'x', startsAt: null, timezone: null }]);
    expect([...byDay.keys()]).toEqual(['2026-10-01']);
    expect(byDay.get('2026-10-01')).toHaveLength(1);
  });

  it('builds a Google Calendar template link with the UTC range', () => {
    const url = new URL(
      googleCalendarUrl(
        { title: 'Dinner', startsAt: '2026-10-01T18:00:00.000Z', durationMin: 90, address: null },
        'https://jeiger.app/events/x',
      ) ?? '',
    );
    expect(url.hostname).toBe('calendar.google.com');
    expect(url.searchParams.get('dates')).toBe('20261001T180000Z/20261001T193000Z');
    expect(url.searchParams.get('text')).toBe('Dinner');
    expect(url.searchParams.has('location')).toBe(false);
  });
});
