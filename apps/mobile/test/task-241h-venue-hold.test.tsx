/**
 * TASK-241h (`EVT-22`, `BIZ-9`, `BIZ-10`): the phone's instant booking and court
 * payment section, and the venue search hint.
 *
 * - every refusal the API can give has the web's sentence (the table is total
 *   by type; this holds the words to `apps/web/messages/en.json`);
 * - an open venue offers its free courts and holds the ticked ones;
 * - a priced court shows what is owed and opens the web page for the card;
 * - a venue in external mode (TASK-243g) opens its own booking page instead;
 * - the search hint names the tier and "Location only", as the web picker does.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { VENUE_HOLD_REFUSALS, type VenueHoldOptions } from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

import { VenueHoldSection, venuePaymentUrl } from '@/components/events/VenueHoldSection';
import {
  holdTimeLeft,
  VENUE_HOLD_REFUSAL_TEXT,
  VENUE_TIER_WORDS,
  venueResultHint,
} from '@/lib/venue-details';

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
const mockOpen = jest.fn(async (_url: string) => ({ type: 'dismiss' }));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: (url: string) => mockOpen(url) }));
jest.mock('expo-router', () => ({ useFocusEffect: () => undefined }));

const EVENT = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c';
const COURT_1 = '0193a7c2-5d1e-7b3f-8a9c-000000000001';
const COURT_2 = '0193a7c2-5d1e-7b3f-8a9c-000000000002';
const OPEN: VenueHoldOptions = {
  available: true,
  refusal: null,
  holdMinutes: 10,
  unitsRequested: 2,
  freeUnits: [
    { id: COURT_1, label: 'Court 1' },
    { id: COURT_2, label: 'Court 2' },
  ],
  hold: null,
};

async function draw(options: { instantOn?: boolean; paymentsOn?: boolean } = {}) {
  await render(
    <ThemeProvider>
      <VenueHoldSection
        eventId={EVENT}
        instantOn={options.instantOn ?? true}
        paymentsOn={options.paymentsOn ?? false}
        locked={false}
      />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  for (const mock of Object.values(mockEvents)) mock.mockReset();
  mockOpen.mockClear();
  mockEvents.venuePayment.mockResolvedValue(null);
});

describe('the words', () => {
  it('words every refusal exactly as the web does', () => {
    const web = JSON.parse(readFileSync(join(__dirname, '../../web/messages/en.json'), 'utf8')) as {
      events: {
        venueHold: { refusals: Record<string, string> };
        venue: { tiers: Record<string, string> };
      };
    };
    for (const reason of VENUE_HOLD_REFUSALS) {
      expect(VENUE_HOLD_REFUSAL_TEXT[reason]).toBe(web.events.venueHold.refusals[reason]);
    }
    expect(VENUE_TIER_WORDS).toEqual(web.events.venue.tiers);
  });

  it('names the tier and a place in the search hint', () => {
    expect(venueResultHint({ venueTypes: [], tier: 'verified' }, false)).toBe('Verified');
    expect(venueResultHint({ venueTypes: [], tier: 'listed', bookable: false }, false)).toBe(
      'Listed (unclaimed) · Location only — no booking',
    );
    expect(venueResultHint({ venueTypes: [] }, false)).toBeUndefined();
  });

  it('counts the time left from the read, never below zero', () => {
    const at = Date.parse('2026-12-01T18:00:00.000Z');
    expect(holdTimeLeft('2026-12-01T18:07:05.000Z', at)).toBe('7:05');
    expect(holdTimeLeft('2026-12-01T17:00:00.000Z', at)).toBe('0:00');
  });
});

describe('the section', () => {
  it('holds the ticked courts', async () => {
    mockEvents.venueHold.mockResolvedValue(OPEN);
    mockEvents.holdVenue.mockResolvedValue(OPEN);
    await draw();
    await fireEvent.press(await screen.findByTestId(`venue-hold-unit-${COURT_2}`));
    await fireEvent.press(screen.getByTestId('venue-hold-submit'));
    expect(mockEvents.holdVenue).toHaveBeenCalledWith(EVENT, [COURT_2], {});
  });

  it('says why when it cannot', async () => {
    mockEvents.venueHold.mockResolvedValue({
      ...OPEN,
      available: false,
      refusal: 'notice',
      freeUnits: [],
    });
    await draw();
    expect((await screen.findByTestId('venue-hold-refusal')).props.children).toBe(
      VENUE_HOLD_REFUSAL_TEXT.notice,
    );
  });

  it('sends the organizer to the venue’s own site in external mode (TASK-243g)', async () => {
    const site = 'https://bookings.example-lanes.ph/reserve';
    mockEvents.venueHold.mockResolvedValue({
      ...OPEN,
      available: false,
      refusal: 'external',
      freeUnits: [],
      externalBookingUrl: site,
    });
    await draw();
    expect((await screen.findByTestId('venue-hold-refusal')).props.children).toBe(
      VENUE_HOLD_REFUSAL_TEXT.external,
    );
    expect(screen.queryByTestId('venue-hold-submit')).toBeNull();
    await fireEvent.press(screen.getByTestId('venue-hold-external'));
    expect(mockOpen).toHaveBeenCalledWith(site);
  });

  it('shows what the courts cost and opens the web page for the card', async () => {
    mockEvents.venueHold.mockResolvedValue(null);
    mockEvents.venuePayment.mockResolvedValue({
      id: '0193a7c2-5d1e-7b3f-8a9c-0000000000aa',
      bookingId: '0193a7c2-5d1e-7b3f-8a9c-0000000000bb',
      status: 'due',
      amountMinor: 6000,
      currency: 'USD',
      units: 2,
      durationMin: 90,
      unitPriceMinor: 2000,
      dueAt: '2026-12-01T18:10:00.000Z',
      paidAt: null,
      clientSecret: null,
    });
    await draw({ instantOn: false, paymentsOn: true });
    expect((await screen.findByTestId('venue-payment-amount')).props.children).toBe(
      '$60.00 for the courts: 2 × 1.5 h × $20.00 an hour.',
    );
    await fireEvent.press(screen.getByTestId('venue-payment-open'));
    expect(mockOpen).toHaveBeenCalledWith(venuePaymentUrl(EVENT));
  });
});
