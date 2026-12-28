/**
 * TASK-311 · `BIZ-14`, `RST-1`, `RST-4`: venue bookings, the day's reservations
 * and the waitlist on the phone.
 *
 * That a request is accepted, declined or given another time; that each booking
 * and party offers only what the API would accept; and that every day and time,
 * drawn or sent, is the venue's own. The zones are far from any runner's.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type {
  BusinessReservation,
  BusinessWaitlistParty,
  ErrorEnvelope,
  MyBusiness,
  VenueBooking,
} from '@jeiger/contracts';

const mockApi = {
  venueFacts: jest.fn(),
  venueBookings: jest.fn(),
  venueBooking: jest.fn(),
  venueBookingUnits: jest.fn(),
  answerVenueBooking: jest.fn(),
  reservationsIn: jest.fn(),
  noShowGraceMinutes: jest.fn(),
  actOnReservation: jest.fn(),
  waitlistParties: jest.fn(),
  notifyNextParty: jest.fn(),
  actOnParty: jest.fn(),
};
jest.mock('@/lib/api/business-bookings', () => ({
  venueFacts: (...a: unknown[]) => mockApi.venueFacts(...a),
  venueBookings: (...a: unknown[]) => mockApi.venueBookings(...a),
  venueBooking: (...a: unknown[]) => mockApi.venueBooking(...a),
  venueBookingUnits: (...a: unknown[]) => mockApi.venueBookingUnits(...a),
  answerVenueBooking: (...a: unknown[]) => mockApi.answerVenueBooking(...a),
  reservationsIn: (...a: unknown[]) => mockApi.reservationsIn(...a),
  noShowGraceMinutes: (...a: unknown[]) => mockApi.noShowGraceMinutes(...a),
  actOnReservation: (...a: unknown[]) => mockApi.actOnReservation(...a),
  waitlistParties: (...a: unknown[]) => mockApi.waitlistParties(...a),
  notifyNextParty: (...a: unknown[]) => mockApi.notifyNextParty(...a),
  actOnParty: (...a: unknown[]) => mockApi.actOnParty(...a),
}));
const mockBusinesses = jest.fn();
jest.mock('@/lib/api/business-desk', () => ({ myBusinesses: () => mockBusinesses() }));
jest.mock('@/lib/api/flags', () => ({ myFlagsOf: async () => ({ mobile_business: true }) }));
const mockBrowser = jest.fn();
jest.mock('expo-web-browser', () => ({
  openBrowserAsync: async (url: string) => mockBrowser(url),
}));
jest.mock('@react-native-community/datetimepicker', () => ({
  __esModule: true,
  default: () => null,
  DateTimePickerAndroid: { open: jest.fn() },
}));

const mockRouter = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn() };
let mockParams: Record<string, unknown> = {};
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockRouter.push(...args),
    replace: (...args: unknown[]) => mockRouter.replace(...args),
    navigate: (...args: unknown[]) => mockRouter.navigate(...args),
    canGoBack: () => true,
  },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import { ApiError } from '@/lib/api/client';
import { startingOn, venueDateOf, windowOfVenueDay } from '@/lib/business/venue-day';
import BusinessBookingScreen from '../app/b/[businessId]/bookings/[bookingId]';
import BusinessBookingsScreen from '../app/b/[businessId]/bookings/index';
import BusinessReservationsScreen from '../app/b/[businessId]/reservations/index';
import BusinessWaitlistScreen from '../app/b/[businessId]/reservations/waitlist';

const ID = (n: number): string => `31100000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VENUE = ID(1);
const BOOKING = ID(2);
const TABLE = ID(3);
const PARTY = ID(4);
const THREAD = ID(5);
const COURT = ID(6);
const TAKEN = ID(7);
const ZONE = 'Pacific/Auckland';
const HOUR = 3_600_000;
const at = (offset: number): string => new Date(Date.now() + offset).toISOString();

function booking(overrides: Partial<VenueBooking> = {}): VenueBooking {
  return {
    id: BOOKING,
    eventId: ID(20),
    eventTitle: 'Board games night',
    businessId: VENUE,
    // 19:00 to 21:00 on Friday 4 January 2030 in Auckland (UTC+13).
    slotStart: '2030-01-04T06:00:00.000Z',
    slotEnd: '2030-01-04T08:00:00.000Z',
    partySize: 12,
    status: 'requested',
    proposedSlot: null,
    capacityBlocked: false,
    preorder: [],
    notes: null,
    conversationId: THREAD,
    decidedAt: null,
    createdAt: at(-HOUR),
    updatedAt: at(-HOUR),
    ...overrides,
  };
}

function reservation(overrides: Partial<BusinessReservation> = {}): BusinessReservation {
  return {
    id: TABLE,
    businessId: VENUE,
    businessName: 'Harbour Room',
    code: 'ABC234',
    status: 'confirmed',
    source: 'app',
    startsAt: at(0),
    endsAt: at(2 * HOUR),
    partySize: 4,
    guestName: 'Mere',
    areaName: 'Terrace',
    areaGuaranteed: false,
    specialRequests: null,
    feeDueMinor: 0,
    feeCurrency: null,
    guestPhone: null,
    hostNote: null,
    guestRequests: [],
    guestHistory: { visits: 0, noShows: 0, lateCancels: 0 },
    ...overrides,
  } as BusinessReservation;
}

function party(overrides: Partial<BusinessWaitlistParty> = {}): BusinessWaitlistParty {
  return {
    id: PARTY,
    businessId: VENUE,
    businessName: 'Harbour Room',
    status: 'waiting',
    source: 'host',
    partySize: 2,
    guestName: 'Tama',
    position: 1,
    partiesAhead: 0,
    quotedWaitMinutes: 15,
    quotedSource: 'heuristic',
    estimatedWaitMinutes: 15,
    joinedAt: '2030-01-04T06:00:00.000Z',
    notifiedAt: null,
    claimDeadline: null,
    closedAt: null,
    guestPhone: null,
    note: null,
    requests: [],
    hasAccount: false,
    ...overrides,
  };
}

function refusal(message: string, reason: string): ApiError {
  return new ApiError(409, {
    code: 'conflict',
    message,
    fieldErrors: [],
    details: { reason },
  } as unknown as ErrorEnvelope);
}

/** The acts a party's row draws. */
function offered(id: string): string[] {
  return ['notify', 'seat', 'remove', 'no_show'].filter(
    (name) => screen.queryByTestId(`party-${id}-${name}`) !== null,
  );
}

async function draw(node: React.ReactElement): Promise<void> {
  await render(<ThemeProvider>{node}</ThemeProvider>);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { businessId: VENUE, bookingId: BOOKING };
  mockBusinesses.mockResolvedValue([
    {
      id: VENUE,
      name: 'Harbour Room',
      venueCapable: true,
      permissions: ['permission.reservation.manage', 'permission.inbox.manage'],
    } as unknown as MyBusiness,
  ]);
  mockApi.venueFacts.mockResolvedValue({ timezone: ZONE, venueCapacity: 40 });
  mockApi.venueBookings.mockResolvedValue({ items: [], total: 0 });
  mockApi.venueBooking.mockResolvedValue(booking());
  mockApi.venueBookingUnits.mockResolvedValue(null);
  mockApi.answerVenueBooking.mockResolvedValue(booking());
  mockApi.reservationsIn.mockResolvedValue({ items: [reservation()], total: 1 });
  mockApi.noShowGraceMinutes.mockResolvedValue(15);
  mockApi.actOnReservation.mockResolvedValue(reservation());
  mockApi.waitlistParties.mockResolvedValue([party()]);
  mockApi.notifyNextParty.mockResolvedValue(party({ status: 'notified' }));
  mockApi.actOnParty.mockResolvedValue(party({ status: 'seated' }));
});

describe('the venue’s day', () => {
  it('is local midnight to local midnight, whatever length that is', () => {
    const hours = (date: string, zone: string): number => {
      const { from, to } = windowOfVenueDay(date, zone);
      return (Date.parse(to) - Date.parse(from)) / HOUR;
    };
    expect(windowOfVenueDay('2030-01-04', ZONE).from).toBe('2030-01-03T11:00:00.000Z');
    expect(hours('2026-06-10', 'Europe/London')).toBe(24);
    expect(hours('2026-03-29', 'Europe/London')).toBe(23);
    expect(hours('2026-10-25', 'Europe/London')).toBe(25);
  });

  it('keeps a late table on the evening it began', () => {
    const late = { id: 'late', startsAt: '2030-01-04T10:30:00.000Z' };
    const early = { id: 'early', startsAt: '2030-01-04T06:00:00.000Z' };
    const next = { id: 'next', startsAt: '2030-01-04T11:30:00.000Z' };
    expect(venueDateOf(late.startsAt, ZONE)).toBe('2030-01-04');
    expect(startingOn([next, late, early], '2030-01-04', ZONE).map((row) => row.id)).toEqual([
      'early',
      'late',
    ]);
  });
});

describe('venue bookings', () => {
  it('lists what waits on the venue, soonest first, and opens one', async () => {
    mockApi.venueBookings.mockImplementation(async (_id: string, filter: { status: string }) =>
      filter.status === 'requested'
        ? { items: [booking()], total: 1 }
        : {
            items: [
              booking({
                id: ID(30),
                status: 'proposed_time',
                slotStart: '2030-01-02T06:00:00.000Z',
              }),
            ],
            total: 1,
          },
    );
    await draw(<BusinessBookingsScreen />);
    await fireEvent.press(await screen.findByTestId(`booking-${BOOKING}`));
    expect(mockRouter.push).toHaveBeenCalledWith(`/b/${VENUE}/bookings/${BOOKING}`);
    const rows = screen.getAllByTestId(/^booking-3110/u).map((row) => row.props['testID']);
    expect(rows).toEqual([`booking-${ID(30)}`, `booking-${BOOKING}`]);

    await fireEvent.press(screen.getByTestId('bookings-accepted'));
    await waitFor(() =>
      expect(mockApi.venueBookings).toHaveBeenLastCalledWith(
        VENUE,
        expect.objectContaining({ status: 'accepted' }),
      ),
    );
  });

  it('is drawn on the venue’s clock, and accepted with the courts ticked', async () => {
    mockApi.venueBookingUnits.mockResolvedValue({
      requested: 1,
      units: [
        { id: COURT, label: 'Court 1', free: true },
        { id: TAKEN, label: 'Court 2', free: false },
      ],
    });
    await draw(<BusinessBookingScreen />);
    const slot = await screen.findByTestId('booking-slot');
    expect(String(slot.props['children'])).toMatch(/7:00|19:00/u);
    expect(screen.getByTestId(`unit-${TAKEN}`).props['accessibilityState']).toMatchObject({
      disabled: true,
    });

    await fireEvent.press(screen.getByTestId(`unit-${COURT}`));
    mockApi.venueBooking.mockResolvedValue(booking({ status: 'accepted' }));
    await fireEvent.press(screen.getByTestId('booking-accept'));
    expect(await screen.findByTestId('booking-done')).toBeTruthy();
    expect(mockApi.answerVenueBooking).toHaveBeenCalledWith(VENUE, BOOKING, {
      decision: 'accept',
      body: { unitIds: [COURT] },
    });
    await waitFor(() => expect(screen.queryByTestId('booking-actions')).toBeNull());
  });

  it('is declined with a note', async () => {
    await draw(<BusinessBookingScreen />);
    await fireEvent.press(await screen.findByTestId('booking-decline-open'));
    await fireEvent.changeText(screen.getByTestId('booking-note'), ' Private party ');
    await fireEvent.press(screen.getByTestId('booking-decline'));
    await waitFor(() =>
      expect(mockApi.answerVenueBooking).toHaveBeenCalledWith(VENUE, BOOKING, {
        decision: 'decline',
        body: { notes: 'Private party' },
      }),
    );
  });

  it('is given another time, read on the venue’s clock', async () => {
    await draw(<BusinessBookingScreen />);
    await fireEvent.press(await screen.findByTestId('booking-propose-open'));
    expect(screen.getByText('2030-01-04')).toBeTruthy();
    expect(screen.getByText('19:00')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('booking-minutes'), 'x');
    await fireEvent.press(screen.getByTestId('booking-propose'));
    expect(mockApi.answerVenueBooking).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId('booking-minutes'), '90');
    await fireEvent.press(screen.getByTestId('booking-propose'));
    await waitFor(() =>
      expect(mockApi.answerVenueBooking).toHaveBeenCalledWith(VENUE, BOOKING, {
        decision: 'propose-time',
        body: { slot: { start: '2030-01-04T06:00:00.000Z', end: '2030-01-04T07:30:00.000Z' } },
      }),
    );
  });

  it.each([
    ['held', []],
    ['accepted', []],
    ['proposed_time', ['booking-accept', 'booking-decline-open']],
  ] as const)('offers a %s booking only what the API would accept', async (status, answers) => {
    mockApi.venueBooking.mockResolvedValue(booking({ status }));
    await draw(<BusinessBookingScreen />);
    await screen.findByTestId('booking-card');
    for (const id of ['booking-accept', 'booking-decline-open', 'booking-propose-open']) {
      const drawn = screen.queryByTestId(id) !== null;
      expect([id, drawn]).toEqual([id, (answers as readonly string[]).includes(id)]);
    }
  });

  it('says why an acceptance was refused, and reads the request again', async () => {
    mockApi.answerVenueBooking.mockRejectedValue(refusal('The room is full then.', 'capacity'));
    await draw(<BusinessBookingScreen />);
    await fireEvent.press(await screen.findByTestId('booking-accept'));
    expect(await screen.findByText('The room is full then.')).toBeTruthy();
    expect(mockApi.venueBooking).toHaveBeenCalledTimes(2);
  });
});

describe('the day’s reservations', () => {
  it('asks for the venue’s today, and for the day before', async () => {
    await draw(<BusinessReservationsScreen />);
    await screen.findByTestId(`reservation-${TABLE}`);
    const today = venueDateOf(new Date().toISOString(), ZONE);
    expect(mockApi.reservationsIn).toHaveBeenLastCalledWith(VENUE, windowOfVenueDay(today, ZONE));

    await fireEvent.press(screen.getByTestId('book-previous'));
    await waitFor(() => expect(mockApi.reservationsIn).toHaveBeenCalledTimes(2));
    const [, window] = mockApi.reservationsIn.mock.calls[1] as [string, { to: string }];
    expect(window.to).toBe(windowOfVenueDay(today, ZONE).from);
    // The reservation starts today, so yesterday's book does not hold it.
    expect(await screen.findByTestId('book-empty')).toBeTruthy();
  });

  it('seats a table in one press and reads the day again', async () => {
    await draw(<BusinessReservationsScreen />);
    await fireEvent.press(await screen.findByTestId(`reservation-${TABLE}-seat`));
    await waitFor(() =>
      expect(mockApi.actOnReservation).toHaveBeenCalledWith(VENUE, TABLE, 'seat'),
    );
    await waitFor(() => expect(mockApi.reservationsIn).toHaveBeenCalledTimes(2));
  });

  it('offers a no-show only after the grace, and not at all when that is unknown', async () => {
    await draw(<BusinessReservationsScreen />);
    await screen.findByTestId(`reservation-${TABLE}-arrive`);
    expect(screen.queryByTestId(`reservation-${TABLE}-no_show`)).toBeNull();
    await screen.unmount();

    mockApi.noShowGraceMinutes.mockResolvedValue(0);
    await draw(<BusinessReservationsScreen />);
    expect(await screen.findByTestId(`reservation-${TABLE}-no_show`)).toBeTruthy();
    await screen.unmount();

    mockApi.noShowGraceMinutes.mockRejectedValue(new Error('down'));
    await draw(<BusinessReservationsScreen />);
    await screen.findByTestId(`reservation-${TABLE}-arrive`);
    expect(screen.queryByTestId(`reservation-${TABLE}-no_show`)).toBeNull();
  });

  it('asks before it cancels', async () => {
    await draw(<BusinessReservationsScreen />);
    await fireEvent.press(await screen.findByTestId(`reservation-${TABLE}-cancel`));
    expect(mockApi.actOnReservation).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId(`reservation-${TABLE}-yes`));
    await waitFor(() =>
      expect(mockApi.actOnReservation).toHaveBeenCalledWith(VENUE, TABLE, 'cancel'),
    );
  });

  it('keeps the book when a later read fails, and says so', async () => {
    await draw(<BusinessReservationsScreen />);
    await screen.findByTestId(`reservation-${TABLE}`);
    mockApi.reservationsIn.mockRejectedValue(refusal('Try again soon.', 'busy'));
    await fireEvent.press(screen.getByTestId(`reservation-${TABLE}-seat`));
    expect(await screen.findByText('Try again soon.')).toBeTruthy();
    expect(screen.getByTestId(`reservation-${TABLE}`)).toBeTruthy();
  });
});

describe('the waitlist', () => {
  it('tells the next party the table seats, and refuses a size that is not one', async () => {
    await draw(<BusinessWaitlistScreen />);
    await fireEvent.changeText(await screen.findByTestId('notify-next-size'), '0');
    await fireEvent.press(screen.getByTestId('notify-next'));
    expect(mockApi.notifyNextParty).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId('notify-next-size'), '4');
    await fireEvent.press(screen.getByTestId('notify-next'));
    expect(await screen.findByTestId('waitlist-done')).toBeTruthy();
    expect(mockApi.notifyNextParty).toHaveBeenCalledWith(VENUE, 4);
    expect(mockApi.waitlistParties).toHaveBeenCalledTimes(2);
  });

  it('offers each party only what the API would accept', async () => {
    const told = party({
      id: ID(40),
      status: 'notified',
      position: null,
      claimDeadline: '2030-01-04T06:10:00.000Z',
    });
    mockApi.waitlistParties.mockResolvedValue([
      party(),
      told,
      party({ id: ID(41), status: 'seated', position: null }),
    ]);
    await draw(<BusinessWaitlistScreen />);
    await screen.findByTestId(`party-${PARTY}`);
    expect(offered(PARTY)).toEqual(['notify', 'seat', 'remove']);
    expect(offered(ID(40))).toEqual(['seat', 'remove', 'no_show']);
    expect(offered(ID(41))).toEqual([]);
    expect(screen.getByText(/They have until (?:0?7|19):10/u)).toBeTruthy();

    await fireEvent.press(screen.getByTestId(`party-${PARTY}-seat`));
    await waitFor(() => expect(mockApi.actOnParty).toHaveBeenCalledWith(VENUE, PARTY, 'seat'));
  });

  it('goes back to the book without stacking a screen', async () => {
    await draw(<BusinessWaitlistScreen />);
    await fireEvent.press(await screen.findByTestId('tab-book'));
    expect(mockRouter.replace).toHaveBeenCalledWith(`/b/${VENUE}/reservations`);
  });
});
