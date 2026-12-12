/**
 * TASK-290 (`EVT-25`, `BIZ-11`; PRD §12 q1498): the phone's half of the
 * venue's desk.
 *
 * - the Game screen's calendar: a tap picks a court, a second court at the
 *   same start joins the pick, another start begins a new one; starts after
 *   midnight sit under "Next day"; the week stops at the booking window;
 * - the hold section: court rules gate the hold behind one switch and send
 *   `acceptRules`; a promo code is sent and a refusal of it is drawn under the
 *   box; the reference and the code show once held; picked courts start ticked;
 * - every sentence the web also says is held to `apps/web/messages/en.json`.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react-native';
import {
  VENUE_BLOCK_KINDS,
  VENUE_CALENDAR_DAY_STATES,
  VENUE_PROMO_REFUSALS,
  type ErrorEnvelope,
  type VenueCalendarAvailability,
  type VenueCalendarSlot,
  type VenueHoldOptions,
} from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

import { VenueCalendar } from '@/components/events/VenueCalendar';
import { VenueHoldSection } from '@/components/events/VenueHoldSection';
import { ApiError } from '@/lib/api/client';
import {
  CALENDAR_BLOCK_WORDS,
  CALENDAR_DAY_WORDS,
  calendarDateIn,
  calendarDayRows,
  laterWeekAllowed,
  nextCalendarPick,
  unitDetailsLine,
} from '@/lib/venue-calendar';
import { VENUE_PROMO_REFUSAL_TEXT, venuePromoRefusalText } from '@/lib/venue-details';

const mockEvents = {
  venueHold: jest.fn(),
  holdVenue: jest.fn(),
  releaseVenueHold: jest.fn(),
  venuePayment: jest.fn(),
};
jest.mock('@/lib/api/events', () => ({
  venueHold: (...args: unknown[]) => mockEvents.venueHold(...args),
  holdVenue: (...args: unknown[]) => mockEvents.holdVenue(...args),
  releaseVenueHold: (...args: unknown[]) => mockEvents.releaseVenueHold(...args),
  venuePayment: (...args: unknown[]) => mockEvents.venuePayment(...args),
}));
const mockAvailability = jest.fn();
jest.mock('@/lib/api/discovery', () => ({
  venueAvailability: (...args: unknown[]) => mockAvailability(...args),
}));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }));
jest.mock('expo-router', () => ({ useFocusEffect: () => undefined }));

const EVENT = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c';
const VENUE = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6d';
const TYPE = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6e';
const COURT_1 = '0193a7c2-5d1e-7b3f-8a9c-000000000001';
const COURT_2 = '0193a7c2-5d1e-7b3f-8a9c-000000000002';
const COURT_3 = '0193a7c2-5d1e-7b3f-8a9c-000000000003';
const MANILA = 'Asia/Manila';

const web = JSON.parse(readFileSync(join(__dirname, '../../web/messages/en.json'), 'utf8')) as {
  events: {
    occasion: { calendar: { state: Record<string, string>; block: Record<string, string> } };
    venueHold: {
      rules: { heading: string; accept: string; required: string };
      promo: { label: string; held: string; refusals: Record<string, string> };
      reference: string;
    };
    venuePayment: { promo: string; reference: string };
  };
};

function slot(start: string, free: string[], extra: Partial<VenueCalendarSlot> = {}) {
  return {
    start,
    end: new Date(Date.parse(start) + 3_600_000).toISOString(),
    state: free.length === 0 ? ('taken' as const) : ('free' as const),
    freeUnitIds: free,
    ...extra,
  };
}

describe('the words', () => {
  it('says what the web says', () => {
    for (const state of VENUE_CALENDAR_DAY_STATES) {
      expect(CALENDAR_DAY_WORDS[state]).toBe(web.events.occasion.calendar.state[state]);
    }
    for (const kind of VENUE_BLOCK_KINDS) {
      expect(CALENDAR_BLOCK_WORDS[kind]).toBe(web.events.occasion.calendar.block[kind]);
    }
    for (const refusal of VENUE_PROMO_REFUSALS) {
      expect(VENUE_PROMO_REFUSAL_TEXT[refusal]).toBe(web.events.venueHold.promo.refusals[refusal]);
    }
    expect(web.events.venueHold.rules.heading).toBe('Court rules');
    expect(web.events.venueHold.rules.accept).toBe('I agree to these court rules');
    expect(web.events.venueHold.rules.required).toBe(
      'Tick the box to agree to the court rules before holding.',
    );
    expect(web.events.venueHold.promo.label).toBe('Promo code (optional)');
    expect(web.events.venueHold.promo.held).toBe('Promo code {code} applied.');
    expect(web.events.venueHold.reference).toBe(
      'Booking reference: {reference}. Quote it at the desk.',
    );
    expect(web.events.venuePayment.promo).toBe('Promo code {code}: {discount} off the courts.');
    expect(web.events.venuePayment.reference).toBe('Booking reference {reference}');
  });

  it('reads an unknown promo refusal as "no such code"', () => {
    expect(venuePromoRefusalText('ended')).toBe(VENUE_PROMO_REFUSAL_TEXT.ended);
    expect(venuePromoRefusalText('something_new')).toBe(VENUE_PROMO_REFUSAL_TEXT.unknown);
    expect(venuePromoRefusalText(undefined)).toBe(VENUE_PROMO_REFUSAL_TEXT.unknown);
  });

  it('describes a court only by what the venue said', () => {
    expect(unitDetailsLine(undefined)).toBeUndefined();
    expect(unitDetailsLine({ sports: [], indoor: null, tier: 'regular', surface: null })).toBe(
      undefined,
    );
    expect(unitDetailsLine({ sports: [], indoor: true, tier: 'vip', surface: 'Acrylic' })).toBe(
      'Indoor · VIP · Acrylic',
    );
  });
});

describe('the calendar rules', () => {
  const ten = '2026-12-13T02:00:00.000Z';
  const eleven = '2026-12-13T03:00:00.000Z';

  it('adds a court at the same start and starts over at another', () => {
    const first = nextCalendarPick(null, ten, COURT_1);
    expect(first).toEqual({ start: ten, unitIds: [COURT_1] });
    const both = nextCalendarPick(first, ten, COURT_2);
    expect(both).toEqual({ start: ten, unitIds: [COURT_1, COURT_2] });
    expect(nextCalendarPick(both, eleven, COURT_3)).toEqual({ start: eleven, unitIds: [COURT_3] });
    expect(nextCalendarPick(first, ten, COURT_1)).toBeNull();
  });

  it('puts a "Next day" line before a start after midnight at the venue', () => {
    const late = slot('2026-12-13T15:00:00.000Z', [COURT_1]); // 23:00 in Manila
    const after = slot('2026-12-13T16:00:00.000Z', [COURT_1]); // 00:00 on the 14th
    const rows = calendarDayRows('2026-12-13', [late, after], MANILA);
    expect(rows.map((row) => row.kind)).toEqual(['slot', 'nextDay', 'slot']);
    expect(rows[1]).toEqual({ kind: 'nextDay', date: '2026-12-14' });
  });

  it('reads the date at the venue, not the device', () => {
    expect(calendarDateIn(MANILA, new Date('2026-12-13T16:30:00.000Z'))).toBe('2026-12-14');
    expect(calendarDateIn('America/New_York', new Date('2026-12-13T03:00:00.000Z'))).toBe(
      '2026-12-12',
    );
  });

  it('stops the week at the booking window', () => {
    expect(laterWeekAllowed('2026-12-13', '2026-12-13', 14)).toBe(true);
    expect(laterWeekAllowed('2026-12-20', '2026-12-13', 14)).toBe(true);
    expect(laterWeekAllowed('2026-12-27', '2026-12-13', 14)).toBe(false);
    expect(laterWeekAllowed('2026-12-13', '2026-12-13', null)).toBe(true);
  });
});

describe('the calendar on the Game screen', () => {
  const CALENDAR: VenueCalendarAvailability = {
    venueTypeId: TYPE,
    unitNoun: 'court',
    timezone: MANILA,
    slotMinutes: 60,
    durationMin: 60,
    unitsNeeded: 1,
    hoursStated: true,
    units: [
      { id: COURT_1, label: 'Court 1' },
      {
        id: COURT_2,
        label: 'Court 2',
        details: { sports: ['pickleball'], indoor: true, tier: 'vip', surface: null },
      },
      { id: COURT_3, label: 'Court 3' },
    ],
    days: [
      {
        date: '2099-01-05',
        state: 'open',
        bookableStarts: 1,
        freeStarts: 1,
        slots: [
          slot('2099-01-05T02:00:00.000Z', [COURT_1, COURT_2], {
            blocks: [{ unitId: COURT_3, kind: 'coaching' }],
            unitPrices: { [COURT_1]: 50_000, [COURT_2]: 80_000 },
          }),
        ],
      },
    ],
    currency: 'PHP',
    maxAdvanceDays: 30,
  };

  it('draws the day, prices each court, says why a court is kept, and picks', async () => {
    mockAvailability.mockResolvedValue(CALENDAR);
    const onPick = jest.fn();
    await render(
      <ThemeProvider>
        <VenueCalendar
          businessId={VENUE}
          venueTypeKey="pickleball_court"
          durationMin={60}
          selected={null}
          onPick={onPick}
        />
      </ThemeProvider>,
    );
    await fireEvent.press(await screen.findByTestId('venue-calendar-day-2099-01-05'));
    expect(screen.getByText('Court 3: Coaching')).toBeTruthy();
    expect(screen.getByText('Court 2: Indoor · VIP')).toBeTruthy();
    expect(screen.getByText(/Court 1 · /u)).toBeTruthy();
    await fireEvent.press(
      screen.getByTestId(`venue-calendar-cell-2099-01-05T02:00:00.000Z-${COURT_2}`),
    );
    expect(onPick).toHaveBeenCalledWith(
      { start: '2099-01-05T02:00:00.000Z', unitIds: [COURT_2] },
      MANILA,
    );
    expect(mockAvailability).toHaveBeenCalledWith(
      VENUE,
      expect.objectContaining({ venueTypeKey: 'pickleball_court', days: 7, durationMin: 60 }),
    );
  });

  it('draws nothing when the venue has no calendar', async () => {
    mockAvailability.mockResolvedValue(null);
    await render(
      <ThemeProvider>
        <VenueCalendar
          businessId={VENUE}
          venueTypeKey="pickleball_court"
          durationMin={60}
          selected={null}
          onPick={jest.fn()}
        />
      </ThemeProvider>,
    );
    expect(screen.queryByTestId('venue-calendar')).toBeNull();
  });
});

describe('the hold section at a venue with rules and codes', () => {
  const OPEN: VenueHoldOptions = {
    available: true,
    refusal: null,
    holdMinutes: 5,
    unitsRequested: 2,
    freeUnits: [
      { id: COURT_1, label: 'Court 1' },
      { id: COURT_2, label: 'Court 2' },
    ],
    hold: null,
    rules: ['Non-marking shoes only.', 'Bookings are final.'],
    promoCodes: true,
  };

  async function draw(picked?: readonly string[]) {
    await render(
      <ThemeProvider>
        <VenueHoldSection
          eventId={EVENT}
          instantOn
          paymentsOn={false}
          locked={false}
          {...(picked === undefined ? {} : { picked })}
        />
      </ThemeProvider>,
    );
  }

  beforeEach(() => {
    for (const mock of Object.values(mockEvents)) mock.mockReset();
    mockEvents.venuePayment.mockResolvedValue(null);
  });

  it('holds only once the rules are agreed, with the picked courts and the code', async () => {
    mockEvents.venueHold.mockResolvedValue(OPEN);
    mockEvents.holdVenue.mockResolvedValue(OPEN);
    await draw([COURT_2, 'gone-since-the-calendar']);
    expect(await screen.findByText('1. Non-marking shoes only.')).toBeTruthy();
    expect(screen.getByTestId('venue-hold-submit').props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('venue-hold-accept-rules'));
    await fireEvent.changeText(screen.getByTestId('venue-hold-promo-code'), ' halo10 ');
    await fireEvent.press(screen.getByTestId('venue-hold-submit'));
    expect(mockEvents.holdVenue).toHaveBeenCalledWith(EVENT, [COURT_2], {
      acceptRules: true,
      promoCode: ' halo10 ',
    });
  });

  it('draws a promo refusal under the code box', async () => {
    mockEvents.venueHold.mockResolvedValue({ ...OPEN, rules: [] });
    mockEvents.holdVenue.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'Refused.',
        fieldErrors: [],
        details: { reason: 'promo', promoRefusal: 'used_up' },
      } as ErrorEnvelope),
    );
    await draw();
    await fireEvent.changeText(await screen.findByTestId('venue-hold-promo-code'), 'HALO10');
    await fireEvent.press(screen.getByTestId('venue-hold-submit'));
    expect(await screen.findByText(VENUE_PROMO_REFUSAL_TEXT.used_up)).toBeTruthy();
  });

  it('shows the booking reference and the code once held', async () => {
    mockEvents.venueHold.mockResolvedValue({
      ...OPEN,
      available: false,
      hold: {
        bookingId: '0193a7c2-5d1e-7b3f-8a9c-0000000000bb',
        unitIds: [COURT_1],
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      },
      reference: 'JB-0193A7C2',
      promo: { code: 'HALO10', discountMinor: 5_000 },
    });
    await draw();
    expect((await screen.findByTestId('venue-hold-reference')).props.children).toBe(
      'Booking reference: JB-0193A7C2. Quote it at the desk.',
    );
    expect(screen.getByTestId('venue-hold-promo').props.children).toBe(
      'Promo code HALO10 applied.',
    );
  });
});
