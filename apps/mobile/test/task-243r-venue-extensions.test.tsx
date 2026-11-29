/**
 * TASK-243r (`RST-6`): the phone's "Extend the session" section.
 *
 * - every refusal the API can give has the web's sentence, word for word;
 * - an accepted booking that has not ended offers the minutes and Extend,
 *   and Extend sends the minutes typed;
 * - past extensions are listed with who pressed it and what they cost;
 * - a box outside 5–240 in steps of 5 is refused before any request;
 * - a refusal is worded by its reason;
 * - a booking that has ended says so and offers nothing;
 * - nothing renders when the booking was never extended and cannot be.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import {
  VENUE_EXTENSION_REFUSALS,
  type VenueBooking,
  type VenueBookingExtension,
} from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

import {
  VENUE_EXTENSION_REFUSAL_TEXT,
  VenueExtensionsSection,
} from '@/components/events/VenueExtensionsSection';
import { ApiError } from '@/lib/api/client';

const mockEvents = {
  venueBooking: jest.fn(),
  venueExtensions: jest.fn(),
  extendVenueSession: jest.fn(),
};
jest.mock('@/lib/api/events', () => ({
  venueBooking: (...args: unknown[]) => mockEvents.venueBooking(...args),
  venueExtensions: (...args: unknown[]) => mockEvents.venueExtensions(...args),
  extendVenueSession: (...args: unknown[]) => mockEvents.extendVenueSession(...args),
}));
jest.mock('expo-router', () => ({ useFocusEffect: () => undefined }));

const EVENT = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c';
const HOUR = 60 * 60_000;

const booking = (overrides: Partial<VenueBooking>): VenueBooking => ({
  id: '0193a7c2-5d1e-7b3f-8a9c-000000000502',
  eventId: EVENT,
  eventTitle: 'Lanes night',
  businessId: '0193a7c2-5d1e-7b3f-8a9c-000000000503',
  slotStart: new Date(Date.now() - HOUR).toISOString(),
  slotEnd: new Date(Date.now() + HOUR).toISOString(),
  partySize: 4,
  status: 'accepted',
  proposedSlot: null,
  capacityBlocked: false,
  preorder: [],
  notes: null,
  conversationId: null,
  decidedAt: new Date(Date.now() - 2 * HOUR).toISOString(),
  createdAt: new Date(Date.now() - 3 * HOUR).toISOString(),
  updatedAt: new Date(Date.now() - 2 * HOUR).toISOString(),
  ...overrides,
});

const extension = (overrides: Partial<VenueBookingExtension>): VenueBookingExtension => ({
  id: '0193a7c2-5d1e-7b3f-8a9c-000000000601',
  bookingId: '0193a7c2-5d1e-7b3f-8a9c-000000000502',
  minutes: 30,
  previousEnd: '2030-06-07T21:00:00.000Z',
  newEnd: '2030-06-07T21:30:00.000Z',
  by: 'organizer',
  payment: 'none',
  amountMinor: null,
  currency: null,
  createdAt: '2030-06-07T20:40:00.000Z',
  ...overrides,
});

async function draw() {
  return render(
    <ThemeProvider>
      <VenueExtensionsSection eventId={EVENT} />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  for (const mock of Object.values(mockEvents)) mock.mockReset();
});

describe('the words', () => {
  it('words every refusal exactly as the web does', () => {
    const web = JSON.parse(readFileSync(join(__dirname, '../../web/messages/en.json'), 'utf8')) as {
      events: { venueExtensions: { refusal: Record<string, string> } };
    };
    for (const reason of VENUE_EXTENSION_REFUSALS) {
      expect(VENUE_EXTENSION_REFUSAL_TEXT[reason]).toBe(web.events.venueExtensions.refusal[reason]);
    }
  });
});

describe('the section', () => {
  it('offers Extend on an accepted booking and sends the minutes typed', async () => {
    mockEvents.venueBooking.mockResolvedValue(booking({}));
    mockEvents.venueExtensions.mockResolvedValueOnce([]).mockResolvedValue([extension({})]);
    mockEvents.extendVenueSession.mockResolvedValue(extension({}));
    const view = await draw();
    expect(await screen.findByText('This booking has not been extended.')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('venue-extension-minutes'), '45');
    await fireEvent.press(screen.getByTestId('venue-extension-extend'));
    expect(mockEvents.extendVenueSession).toHaveBeenCalledWith(EVENT, 45);
    expect(await screen.findByText('Extended.')).toBeTruthy();
    expect(await screen.findByTestId('venue-extensions-list')).toBeTruthy();
    await view.unmount();
  });

  it('lists past extensions with who pressed it and what they cost', async () => {
    mockEvents.venueBooking.mockResolvedValue(booking({}));
    mockEvents.venueExtensions.mockResolvedValue([
      extension({ payment: 'added', amountMinor: 1_250, currency: 'USD' }),
      extension({
        id: '0193a7c2-5d1e-7b3f-8a9c-000000000602',
        minutes: 15,
        by: 'venue',
        payment: 'owed',
        amountMinor: 600,
        currency: 'USD',
      }),
    ]);
    const view = await draw();
    expect(
      (await screen.findByTestId('venue-extension-0193a7c2-5d1e-7b3f-8a9c-000000000601')).props
        .children,
    ).toMatch(/^30 more minutes, by you: now ends /);
    expect(
      screen.getByTestId('venue-extension-0193a7c2-5d1e-7b3f-8a9c-000000000602').props.children,
    ).toMatch(/^15 more minutes, by the venue: now ends /);
    expect(
      screen.getByTestId('venue-extension-payment-0193a7c2-5d1e-7b3f-8a9c-000000000601').props
        .children,
    ).toBe('$12.50 added to the court payment still due.');
    expect(
      screen.getByTestId('venue-extension-payment-0193a7c2-5d1e-7b3f-8a9c-000000000602').props
        .children,
    ).toMatch(/^\$6\.00 owed for the extra time/);
    await view.unmount();
  });

  it('refuses minutes outside 5–240 in steps of 5 before any request', async () => {
    mockEvents.venueBooking.mockResolvedValue(booking({}));
    mockEvents.venueExtensions.mockResolvedValue([]);
    const view = await draw();
    await fireEvent.changeText(await screen.findByTestId('venue-extension-minutes'), '7');
    await fireEvent.press(screen.getByTestId('venue-extension-extend'));
    expect(await screen.findByText('Write 5 to 240 minutes, in steps of 5.')).toBeTruthy();
    expect(mockEvents.extendVenueSession).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('words a refusal by its reason', async () => {
    mockEvents.venueBooking.mockResolvedValue(booking({}));
    mockEvents.venueExtensions.mockResolvedValue([]);
    mockEvents.extendVenueSession.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'The extension was refused: unit_taken.',
        fieldErrors: [],
        details: { reason: 'unit_taken' },
      } as never),
    );
    const view = await draw();
    await fireEvent.press(await screen.findByTestId('venue-extension-extend'));
    expect((await screen.findByTestId('venue-extension-failure')).props.children).toBe(
      VENUE_EXTENSION_REFUSAL_TEXT.unit_taken,
    );
    await view.unmount();
  });

  it('says an ended booking cannot be extended and offers nothing', async () => {
    mockEvents.venueBooking.mockResolvedValue(
      booking({ slotEnd: new Date(Date.now() - 60_000).toISOString() }),
    );
    mockEvents.venueExtensions.mockResolvedValue([extension({})]);
    const view = await draw();
    expect(
      await screen.findByText('Only an accepted booking that has not ended can be extended.'),
    ).toBeTruthy();
    expect(screen.queryByTestId('venue-extension-extend')).toBeNull();
    await view.unmount();
  });

  it('renders nothing when the booking was never extended and cannot be', async () => {
    mockEvents.venueBooking.mockResolvedValue(booking({ status: 'requested' }));
    mockEvents.venueExtensions.mockResolvedValue([]);
    const view = await draw();
    await waitFor(() => expect(mockEvents.venueExtensions).toHaveBeenCalledWith(EVENT));
    expect(screen.queryByTestId('venue-extensions-section')).toBeNull();
    await view.unmount();
  });
});
