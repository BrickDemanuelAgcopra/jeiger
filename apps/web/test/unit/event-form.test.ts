/**
 * `lib/event-form.ts` — what is still web's own after P56.
 *
 * The rules moved to `@jeiger/contracts` when `apps/mobile` grew the same form,
 * and `packages/contracts/test/{zoned-time,event-form}.test.ts` own them now —
 * including the DST cases and the check that the Hermes-safe `zoneOffsetMs`
 * answers exactly what the `formatToParts` version did.
 *
 * What is left here is what a move can break and a contracts test cannot see:
 * **the surface this app's pages import**. A dropped name in the re-export list
 * is a build error in one place and a blank section in another, so each one the
 * pages and Server Actions reach for is named below and asked a question whose
 * answer would change if it were the wrong function.
 */

import { describe, expect, it } from 'vitest';

import {
  eventEditHref,
  eventHref,
  eventsByDay,
  formatEventWhen,
  googleCalendarUrl,
  isoToZonedLocal,
  isTimeZone,
  minorToMajorString,
  monthGrid,
  monthKey,
  parseMajorToMinor,
  parseMonth,
  READINESS_ITEMS,
  schemeInputs,
  sendReadiness,
  shiftMonth,
  zonedLocalToIso,
  zoneOffsetMs,
} from '@/lib/event-form';

const ID = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';

describe('routes', () => {
  it('encodes the event id into both hrefs', () => {
    expect(eventHref(ID)).toBe(`/events/${ID}`);
    expect(eventEditHref('a b')).toBe('/events/a%20b/edit');
  });
});

describe('the re-exported surface the pages use', () => {
  it('still converts a wall-clock start in a zone, both ways', () => {
    expect(zonedLocalToIso({ date: '2026-07-10', time: '19:00' }, 'Europe/London')).toBe(
      '2026-07-10T18:00:00.000Z',
    );
    expect(isoToZonedLocal('2026-07-10T18:00:00.000Z', 'Europe/London')).toEqual({
      date: '2026-07-10',
      time: '19:00',
    });
    expect(isTimeZone('Europe/London')).toBe(true);
    expect(zoneOffsetMs(Date.parse('2026-07-10T12:00:00.000Z'), 'Europe/London')).toBe(3_600_000);
  });

  it('still hides the cost inputs the RPS Challenge hides', () => {
    expect(schemeInputs('RPS_CHALLENGE').table).toBe(false);
    expect(schemeInputs('CUSTOM').percentages).toBe(true);
  });

  it('still reads and prints money in minor units', () => {
    expect(parseMajorToMinor('45.50')).toBe(4550);
    expect(minorToMajorString(4550)).toBe('45.50');
  });

  it('still names what stops a send, from the catalogued list', () => {
    expect(
      sendReadiness(
        { type: 'meetup', title: '', startsAt: null, durationMin: null, timezone: null },
        [],
        { scheme: null, errors: [] },
      ),
    ).toEqual(['title', 'startsAt', 'duration', 'timezone', 'participants', 'scheme']);
    expect(READINESS_ITEMS).toContain('dateInvitee');
  });

  it('still lays out a month and places an event on its own local day', () => {
    expect(monthKey(2026, 9)).toBe('2026-09');
    expect(parseMonth('2027-01', new Date('2026-09-15T00:00:00Z'))).toEqual({
      year: 2027,
      month: 1,
    });
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(monthGrid(2026, 9)[0]?.[1]).toBe('2026-09-01');
    expect([
      ...eventsByDay([
        { id: ID, startsAt: '2026-10-02T06:30:00.000Z', timezone: 'America/Los_Angeles' },
      ]).keys(),
    ]).toEqual(['2026-10-01']);
  });

  it('still describes when an event is, and links it into Google Calendar', () => {
    expect(
      formatEventWhen(
        { startsAt: '2026-07-10T18:00:00.000Z', durationMin: 120, timezone: 'Europe/London' },
        'en-GB',
      ),
    ).toContain('Europe/London');
    expect(
      googleCalendarUrl(
        { title: 'Dinner', startsAt: '2026-10-01T18:00:00.000Z', durationMin: 90, address: null },
        'https://jeiger.app/events/x',
      ),
    ).toContain('dates=20261001T180000Z%2F20261001T193000Z');
  });
});
