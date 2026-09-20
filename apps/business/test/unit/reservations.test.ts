/**
 * The Reservations console's pure parts (P81b · `RST-1`).
 *
 * Three things, all of which the browser suite cannot usefully assert:
 *
 * 1. **The section's catalogue matches the routes that exist.** A tab pointing
 *    at a page nobody built is a 404 somebody finds in production; a page with
 *    no tab is one nobody finds at all.
 * 2. **The day arithmetic is the venue's.** Local midnights through the hours
 *    engine, so a DST day is twenty-three or twenty-five hours and a late
 *    sitting stays on the evening it started.
 * 3. **The forms produce what the contracts schemas accept**, and refuse what
 *    they would refuse — with the field named, so the message lands on the box.
 */

import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CancellationPolicySchema,
  ReservationAreaListWriteSchema,
  ReservationSettingsWriteSchema,
  ReservationShiftListWriteSchema,
} from '@jeiger/contracts';

import { NAV_NODES } from '@/lib/nav';
import {
  bookingsOnDay,
  dateFromParam,
  shiftDay,
  todayAt,
  windowOfDay,
} from '@/lib/reservation-day';
import {
  MAX_AREA_ROWS,
  MAX_DURATION_ROWS,
  MAX_SHIFT_ROWS,
  parseAreas,
  parseHostBooking,
  parsePolicy,
  parseSettings,
  parseShifts,
  shiftFieldPrefix,
  toMajorUnits,
} from '@/lib/reservation-form';
import { RESERVATION_TABS, isReservationTab, reservationTabPath } from '@/lib/reservation-nav';

const BUSINESS = '44444444-2222-4333-8444-555555555555';
const AREA = '11111111-2222-4333-8444-555555555555';

/* --------------------------------------------------------------- the tabs */

describe('the section’s tabs', () => {
  const routeDir = resolve(
    import.meta.dirname,
    '../../src/app/(dashboard)/b/[businessId]/reservations',
  );

  it('has a page for every tab, and a tab for every page', () => {
    /*
     * The failure this catches is a link to a route that does not exist. The
     * catch-all at `[...planned]` renders `notFound()` for a segment whose nav
     * node is **built**, so a missing sub-page here is a 404 from a link the
     * console itself drew.
     */
    const directories = readdirSync(routeDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);

    const declared = RESERVATION_TABS.map((tab) => tab.segment).filter((tab) => tab !== '');

    expect(directories.toSorted()).toEqual(declared.toSorted());
    for (const segment of declared) expect(isReservationTab(segment)).toBe(true);
  });

  it('is reached from the sidebar node that is now built', () => {
    const node = NAV_NODES.find((entry) => entry.segment === 'reservations');
    expect(node?.built).toBe(true);
    expect(node?.permission).toBe('permission.reservation.manage');
    // Every tab asks the same permission as its node — see `reservation-nav.ts`.
    expect(node?.task).toBe('TASK-081b');
  });

  it('builds a path under the listing, and escapes the id', () => {
    expect(reservationTabPath(BUSINESS, '')).toBe(`/b/${BUSINESS}/reservations`);
    expect(reservationTabPath(BUSINESS, 'waitlist')).toBe(`/b/${BUSINESS}/reservations/waitlist`);
    expect(reservationTabPath('a/b', 'areas')).toBe('/b/a%2Fb/reservations/areas');
  });

  it('refuses a segment nothing serves', () => {
    expect(isReservationTab('tables')).toBe(false);
  });
});

/* ---------------------------------------------------------------- the day */

describe('the book’s day', () => {
  it('is the venue’s date, not the reader’s', () => {
    // Half past eleven at night in London is half past midnight *tomorrow* in
    // Madrid, and the book each restaurant opens is its own.
    const at = new Date('2026-06-10T22:30:00.000Z');
    expect(todayAt('Europe/London', at)).toBe('2026-06-10');
    expect(todayAt('Europe/Madrid', at)).toBe('2026-06-11');
  });

  it('falls back to today for a parameter that is not a date', () => {
    const now = new Date('2026-06-10T12:00:00.000Z');
    expect(dateFromParam(undefined, 'UTC', now)).toBe('2026-06-10');
    expect(dateFromParam('tomorrow', 'UTC', now)).toBe('2026-06-10');
    expect(dateFromParam('2026-13-01', 'UTC', now)).toBe('2026-06-10');
    // A shape that parses but is not a real day — the round trip is what
    // refuses it.
    expect(dateFromParam('2026-02-31', 'UTC', now)).toBe('2026-06-10');
    expect(dateFromParam('2026-07-04', 'UTC', now)).toBe('2026-07-04');
  });

  it('covers a whole local day, even when the clocks change', () => {
    // Europe/London springs forward on 2026-03-29: that local day is 23 hours.
    const spring = windowOfDay('2026-03-29', 'Europe/London');
    expect(Date.parse(spring.to) - Date.parse(spring.from)).toBe(23 * 60 * 60_000);

    // And back on 2026-10-25: 25 hours.
    const autumn = windowOfDay('2026-10-25', 'Europe/London');
    expect(Date.parse(autumn.to) - Date.parse(autumn.from)).toBe(25 * 60 * 60_000);

    const ordinary = windowOfDay('2026-06-10', 'Europe/London');
    expect(Date.parse(ordinary.to) - Date.parse(ordinary.from)).toBe(24 * 60 * 60_000);
  });

  it('opens at local midnight', () => {
    const window = windowOfDay('2026-06-10', 'Europe/Madrid');
    // Madrid is UTC+2 in June.
    expect(window.from).toBe('2026-06-09T22:00:00.000Z');
  });

  it('keeps a late sitting on the evening it started', () => {
    /*
     * The read's window is overlap-shaped and deliberately returns a service
     * that began the night before and is still seated. It belongs at the
     * bottom of *that* evening, not the top of this morning.
     */
    const bookings = [
      { id: 'late', startsAt: '2026-06-10T22:30:00.000Z' },
      { id: 'lunch', startsAt: '2026-06-10T11:30:00.000Z' },
      { id: 'small-hours', startsAt: '2026-06-11T00:30:00.000Z' },
    ];

    expect(bookingsOnDay(bookings, '2026-06-10', 'Europe/London').map((row) => row.id)).toEqual([
      'lunch',
      'late',
    ]);
    expect(bookingsOnDay(bookings, '2026-06-11', 'Europe/London').map((row) => row.id)).toEqual([
      'small-hours',
    ]);
  });

  it('steps a day at a time across a month boundary', () => {
    expect(shiftDay('2026-06-30', 1)).toBe('2026-07-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
  });
});

/* -------------------------------------------------------------- the forms */

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

const SETTINGS_FIELDS = {
  accepting: 'on',
  minParty: '1',
  maxParty: '8',
  intervalMinutes: '',
  minNoticeMinutes: '',
  maxDaysAhead: '',
  'duration-0-maxParty': '2',
  'duration-0-minutes': '90',
  'duration-1-maxParty': '8',
  'duration-1-minutes': '120',
  'policy-freeCancelMinutes': '120',
  'policy-lateCancelFee': '',
  'policy-noShowFee': '',
  'policy-currency': '',
  'policy-cardRequired': 'never',
  'policy-cardRequiredFromParty': '',
};

describe('the booking terms form', () => {
  it('produces what the contracts schema accepts', () => {
    const parsed = parseSettings(form(SETTINGS_FIELDS));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(ReservationSettingsWriteSchema.safeParse(parsed.data).success).toBe(true);
    // An unchecked box sends nothing at all, which is how "off" arrives.
    expect(parsed.data).toMatchObject({ accepting: true, waitlistOpen: false });
  });

  it('reads an empty box as “follow the platform”, not as zero', () => {
    const parsed = parseSettings(form(SETTINGS_FIELDS));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.intervalMinutes).toBeNull();
    expect(parsed.data.minNoticeMinutes).toBeNull();
    expect(parsed.data.maxDaysAhead).toBeNull();
  });

  it('drops a duration row that was cleared, and keeps the rest', () => {
    const parsed = parseSettings(
      form({ ...SETTINGS_FIELDS, 'duration-0-maxParty': '', 'duration-0-minutes': '' }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.durations).toEqual([{ maxParty: 8, minutes: 120 }]);
  });

  it('names the box when half a duration row is filled in', () => {
    const parsed = parseSettings(form({ ...SETTINGS_FIELDS, 'duration-1-minutes': '' }));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors[0]?.path).toBe('duration-1-minutes');
  });

  it('carries the schema’s own refusal when the ladder misses the largest party', () => {
    // The schema states it; this only has to not swallow it.
    const parsed = parseSettings(
      form({ ...SETTINGS_FIELDS, 'duration-1-maxParty': '', 'duration-1-minutes': '' }),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.code).toBe('validation_failed');
    expect(parsed.failure.fieldErrors.some((error) => error.path.startsWith('durations'))).toBe(
      true,
    );
  });

  it('refuses text where a number belongs, naming the box', () => {
    const parsed = parseSettings(form({ ...SETTINGS_FIELDS, maxDaysAhead: 'sixty' }));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors[0]?.path).toBe('maxDaysAhead');
  });

  it('renders a fixed number of rows, so field names survive a save', () => {
    expect(MAX_DURATION_ROWS).toBeGreaterThan(1);
    expect(MAX_SHIFT_ROWS).toBeGreaterThan(1);
    expect(MAX_AREA_ROWS).toBeGreaterThan(1);
  });
});

describe('the cancellation policy', () => {
  it('takes major units and stores minor ones', () => {
    const parsed = parsePolicy(
      form({
        'policy-freeCancelMinutes': '120',
        'policy-lateCancelFee': '20',
        'policy-noShowFee': '25.50',
        'policy-currency': 'gbp',
        'policy-cardRequired': 'never',
        'policy-cardRequiredFromParty': '',
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.lateCancelFeeMinorPerPerson).toBe(2000);
    expect(parsed.data.noShowFeeMinorPerPerson).toBe(2550);
    // Upper-cased, because the schema's currency codes are.
    expect(parsed.data.currency).toBe('GBP');
    expect(CancellationPolicySchema.safeParse(parsed.data).success).toBe(true);
  });

  it('round-trips through the box a business typed it in', () => {
    expect(toMajorUnits(2000)).toBe('20.00');
    expect(toMajorUnits(2550)).toBe('25.50');
    // Nothing owed is an empty box, not "0.00" — a policy with no fee should
    // not look like one that charges nothing on purpose.
    expect(toMajorUnits(0)).toBe('');
  });

  it('refuses an amount that is not one, naming the box', () => {
    const parsed = parsePolicy(
      form({
        'policy-freeCancelMinutes': '0',
        'policy-lateCancelFee': '20 quid',
        'policy-noShowFee': '',
        'policy-currency': 'GBP',
        'policy-cardRequired': 'never',
        'policy-cardRequiredFromParty': '',
      }),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors[0]?.path).toBe('policy-lateCancelFee');
  });

  it('carries the schema’s refusal of a fee with no currency', () => {
    const parsed = parsePolicy(
      form({
        'policy-freeCancelMinutes': '0',
        'policy-lateCancelFee': '20',
        'policy-noShowFee': '',
        'policy-currency': '',
        'policy-cardRequired': 'never',
        'policy-cardRequiredFromParty': '',
      }),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors.some((error) => error.path === 'currency')).toBe(true);
  });

  it('drops a party size left behind when the card rule changes', () => {
    /*
     * The schema refuses a party size on a rule that does not ask for one. The
     * form hides that box for `never`, so a value the browser still held would
     * otherwise be an error about a control nobody can see.
     */
    const parsed = parsePolicy(
      form({
        'policy-freeCancelMinutes': '0',
        'policy-lateCancelFee': '',
        'policy-noShowFee': '',
        'policy-currency': '',
        'policy-cardRequired': 'never',
        'policy-cardRequiredFromParty': '6',
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.cardRequiredFromParty).toBeNull();
  });

  it('keeps it for “from a certain party size”', () => {
    const parsed = parsePolicy(
      form({
        'policy-freeCancelMinutes': '0',
        'policy-lateCancelFee': '',
        'policy-noShowFee': '',
        'policy-currency': '',
        'policy-cardRequired': 'from_party',
        'policy-cardRequiredFromParty': '6',
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.cardRequiredFromParty).toBe(6);
  });

  it('refuses a card rule outside the catalogue', () => {
    const parsed = parsePolicy(
      form({
        'policy-freeCancelMinutes': '0',
        'policy-lateCancelFee': '',
        'policy-noShowFee': '',
        'policy-currency': '',
        'policy-cardRequired': 'sometimes',
        'policy-cardRequiredFromParty': '',
      }),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors[0]?.path).toBe('policy-cardRequired');
  });
});

describe('the shifts form', () => {
  it('reads each shift’s own weekly grid', () => {
    const parsed = parseShifts(
      form({
        'shift-0-name': 'Lunch',
        'shift-0-intervalMinutes': '30',
        'shift-0-maxParty': '',
        'shift-0-active': 'on',
        [`${shiftFieldPrefix(0)}day-2-opens-0`]: '12:00',
        [`${shiftFieldPrefix(0)}day-2-closes-0`]: '15:00',
        'shift-1-name': 'Dinner',
        'shift-1-intervalMinutes': '',
        'shift-1-maxParty': '',
        'shift-1-active': 'on',
        [`${shiftFieldPrefix(1)}day-2-opens-0`]: '18:00',
        [`${shiftFieldPrefix(1)}day-2-closes-0`]: '22:00',
      }),
    );

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(ReservationShiftListWriteSchema.safeParse(parsed.data).success).toBe(true);
    // The prefix is what keeps two Tuesdays apart.
    expect(parsed.data.shifts[0]?.windows).toEqual({ '2': [{ opens: '12:00', closes: '15:00' }] });
    expect(parsed.data.shifts[1]?.windows).toEqual({ '2': [{ opens: '18:00', closes: '22:00' }] });
  });

  it('accepts an overnight shift, and 24:00 as the end of a day', () => {
    const parsed = parseShifts(
      form({
        'shift-0-name': 'Late',
        'shift-0-intervalMinutes': '',
        'shift-0-maxParty': '',
        'shift-0-active': 'on',
        [`${shiftFieldPrefix(0)}day-5-opens-0`]: '21:00',
        [`${shiftFieldPrefix(0)}day-5-closes-0`]: '02:00',
        [`${shiftFieldPrefix(0)}day-6-opens-0`]: '18:00',
        [`${shiftFieldPrefix(0)}day-6-closes-0`]: '24:00',
      }),
    );
    expect(parsed.ok).toBe(true);
  });

  it('deletes a shift whose name was cleared', () => {
    const parsed = parseShifts(
      form({
        'shift-0-name': '',
        'shift-1-name': 'Dinner',
        'shift-1-intervalMinutes': '',
        'shift-1-maxParty': '',
        [`${shiftFieldPrefix(1)}day-2-opens-0`]: '18:00',
        [`${shiftFieldPrefix(1)}day-2-closes-0`]: '22:00',
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.shifts).toHaveLength(1);
    expect(parsed.data.shifts[0]?.name).toBe('Dinner');
    // An unchecked "in use" box is off, and that is not the same as deleted.
    expect(parsed.data.shifts[0]?.active).toBe(false);
  });

  it('names the box when a time is not a time', () => {
    const parsed = parseShifts(
      form({
        'shift-0-name': 'Lunch',
        'shift-0-intervalMinutes': '',
        'shift-0-maxParty': '',
        [`${shiftFieldPrefix(0)}day-2-opens-0`]: 'noon',
        [`${shiftFieldPrefix(0)}day-2-closes-0`]: '15:00',
      }),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors[0]?.path).toBe(`${shiftFieldPrefix(0)}day-2-opens-0`);
  });
});

describe('the seating areas form', () => {
  it('numbers the rows in the order they are shown', () => {
    const parsed = parseAreas(
      form({
        'area-0-name': 'Dining room',
        'area-0-covers': '40',
        'area-0-minParty': '1',
        'area-0-maxParty': '',
        'area-0-active': 'on',
        'area-1-name': 'Terrace',
        'area-1-covers': '16',
        'area-1-minParty': '2',
        'area-1-maxParty': '6',
        'area-1-active': 'on',
      }),
    );

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(ReservationAreaListWriteSchema.safeParse(parsed.data).success).toBe(true);
    expect(parsed.data.areas.map((area) => area.sortOrder)).toEqual([0, 1]);
    expect(parsed.data.areas[0]?.maxParty).toBeNull();
    expect(parsed.data.areas[1]?.maxParty).toBe(6);
  });

  it('keeps an existing area’s id, so it is updated rather than replaced', () => {
    const parsed = parseAreas(
      form({
        'area-0-id': AREA,
        'area-0-name': 'Dining room',
        'area-0-covers': '40',
        'area-0-minParty': '1',
        'area-0-maxParty': '',
        'area-0-active': 'on',
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.areas[0]?.id).toBe(AREA);
  });

  it('retires a row whose name was cleared by leaving it out', () => {
    // The API is what retires it; this only has to omit it from the list.
    const parsed = parseAreas(
      form({ 'area-0-name': '', 'area-0-covers': '40', 'area-1-name': '', 'area-1-covers': '' }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.areas).toEqual([]);
  });

  it('names the box when covers are missing', () => {
    const parsed = parseAreas(form({ 'area-0-name': 'Terrace', 'area-0-covers': '' }));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors[0]?.path).toBe('area-0-covers');
  });

  it('carries the schema’s refusal of a largest party below the smallest', () => {
    const parsed = parseAreas(
      form({
        'area-0-name': 'Terrace',
        'area-0-covers': '16',
        'area-0-minParty': '6',
        'area-0-maxParty': '2',
      }),
    );
    expect(parsed.ok).toBe(false);
  });
});

describe('a booking taken by phone', () => {
  const FIELDS = {
    date: '2026-06-10',
    time: '19:30',
    partySize: '4',
    areaId: '',
    guestName: 'Ada Lovelace',
    phone: '',
    email: '',
    specialRequests: '',
  };

  it('reads a date, a time and a party', () => {
    const parsed = parseHostBooking(form(FIELDS));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data).toMatchObject({
      date: '2026-06-10',
      time: '19:30',
      partySize: 4,
      areaId: null,
      guaranteeArea: false,
      phone: null,
    });
  });

  it('keeps a guaranteed area, which the API refuses rather than substitutes', () => {
    const parsed = parseHostBooking(form({ ...FIELDS, areaId: AREA, guaranteeArea: 'on' }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data).toMatchObject({ areaId: AREA, guaranteeArea: true });
  });

  it('refuses a party size that is not a number, naming the box', () => {
    const parsed = parseHostBooking(form({ ...FIELDS, partySize: 'four' }));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors[0]?.path).toBe('partySize');
  });

  it('refuses a time that is not one', () => {
    const parsed = parseHostBooking(form({ ...FIELDS, time: '7.30pm' }));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors.some((error) => error.path === 'time')).toBe(true);
  });

  it('requires a name — somebody has to be called when the table is ready', () => {
    const parsed = parseHostBooking(form({ ...FIELDS, guestName: '' }));
    expect(parsed.ok).toBe(false);
  });
});

/* A guard against the route directory drifting from the tab catalogue. */
describe('the routes on disk', () => {
  it('has no page the catalogue does not name', () => {
    const routeDir = resolve(
      import.meta.dirname,
      '../../src/app/(dashboard)/b/[businessId]/reservations',
    );
    for (const entry of readdirSync(routeDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      expect(isReservationTab(entry.name), `${join('reservations', entry.name)}`).toBe(true);
    }
  });
});
