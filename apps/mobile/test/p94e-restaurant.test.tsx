/**
 * Reserve and Join Waitlist on the phone — the screens (TASK-094e, `RST-1`).
 *
 * What the phone decides, and nothing the API decides: which times it offers
 * (the day's availability, grouped in the venue's zone), what a hold sends,
 * what a confirmation sends when the policy asks for a card, which controls a
 * booking draws (swept against `guestReservationActionsFor` for every status),
 * that cancelling is confirmed before anything is sent, that the live status
 * polls only while the party is in line (q540), and that the listing draws
 * Reserve and Join Waitlist exactly where the web's rule does (q542).
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import {
  RESERVATION_STATUSES,
  guestReservationActionsFor,
  type Reservation,
  type ReservationOptions,
  type WaitlistParty,
} from '@jeiger/contracts';

const mockRestaurant = {
  reservationOptions: jest.fn(),
  availability: jest.fn(),
  holdTable: jest.fn(),
  myReservation: jest.fn(),
  savedCards: jest.fn(),
  confirmReservation: jest.fn(),
  cancelReservation: jest.fn(),
  modifyReservation: jest.fn(),
  myWaitlistParty: jest.fn(),
  leaveWaitlist: jest.fn(),
  // P98c: the listing asks both; neither is this file's subject.
  publicMenus: jest.fn(() => Promise.resolve([])),
  orderingOptions: jest.fn(() => Promise.resolve([])),
};
jest.mock('@/lib/api/restaurant', () =>
  Object.fromEntries(
    [
      'reservationOptions',
      'availability',
      'holdTable',
      'myReservation',
      'savedCards',
      'confirmReservation',
      'cancelReservation',
      'modifyReservation',
      'myWaitlistParty',
      'leaveWaitlist',
      'publicMenus',
      'orderingOptions',
    ].map((name) => [
      name,
      (...args: unknown[]) =>
        (mockRestaurant as Record<string, (...a: unknown[]) => unknown>)[name]?.(...args),
    ]),
  ),
);

const mockDiscovery = {
  business: jest.fn(),
  businessHours: jest.fn(),
  productSearch: jest.fn(),
  attributeKeysById: jest.fn(),
};
jest.mock('@/lib/api/discovery', () => ({
  business: (...a: unknown[]) => mockDiscovery.business(...a),
  businessHours: (...a: unknown[]) => mockDiscovery.businessHours(...a),
  productSearch: (...a: unknown[]) => mockDiscovery.productSearch(...a),
  attributeKeysById: (...a: unknown[]) => mockDiscovery.attributeKeysById(...a),
  // TASK-291: the listing's "Amenities and more" — none drawn in these suites.
  attributeCatalogue: () => Promise.resolve([]),
}));
jest.mock('@/lib/api/content', () => ({ reviewSummary: () => Promise.resolve(null) }));
// TASK-328, -336, -338: the listing's portfolio, vouchers and brand links; none here.
jest.mock('@/lib/api/business-page', () => ({
  listingExtras: () => Promise.resolve({ hasPortfolio: false, onSale: [], brand: null }),
}));
jest.mock('@/lib/api/social', () => ({ createConversation: jest.fn() }));
jest.mock('@/lib/analytics', () => ({ recordAnalytics: jest.fn() }));
jest.mock('@/lib/use-analytics-view', () => ({ useAnalyticsView: () => undefined }));
jest.mock('@/lib/session/session-store', () => ({
  sessionState: () => ({ tokens: { accessToken: 'a', refreshToken: 'r' } }),
}));

const mockRouter = { push: jest.fn(), replace: jest.fn(), setParams: jest.fn() };
const mockParams: Record<string, string | undefined> = {};
// Delegated through arrows: a `jest.mock` factory runs before this file's consts.
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockRouter.push(...args),
    replace: (...args: unknown[]) => mockRouter.replace(...args),
    setParams: (...args: unknown[]) => mockRouter.setParams(...args),
  },
  Link: ({ children }: { children: React.ReactNode }) => children,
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
import { WAITLIST_POLL_MS } from '@/components/restaurant/LiveStatus';
import BusinessScreen from '../app/biz/[slug]/index';
import ReserveScreen from '../app/biz/[slug]/reserve';
import ReservationScreen from '../app/reservations/[reservationId]';
import WaitlistPartyScreen from '../app/waitlist/[partyId]';

const ID = (n: number): string => `9a333333-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BUSINESS = ID(1);
const AREA = ID(2);

async function draw(node: React.ReactElement): Promise<void> {
  await render(<ThemeProvider>{node}</ThemeProvider>);
}

const NO_FEES = {
  freeCancelMinutes: 60,
  lateCancelFeeMinorPerPerson: 0,
  noShowFeeMinorPerPerson: 0,
  currency: null,
  cardRequired: 'never',
  cardRequiredFromParty: null,
} as const;

function options(overrides: Partial<ReservationOptions> = {}): ReservationOptions {
  return {
    businessId: BUSINESS,
    businessName: 'The Old Hall',
    accepting: true,
    waitlistOpen: true,
    timezone: 'Europe/London',
    minParty: 1,
    maxParty: 8,
    maxDaysAhead: 3,
    holdMinutes: 5,
    areas: [{ id: AREA, name: 'Terrace' }],
    policy: NO_FEES,
    ...overrides,
  };
}

function booking(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: ID(10),
    businessId: BUSINESS,
    businessName: 'The Old Hall',
    code: 'K7M2QX',
    status: 'confirmed',
    source: 'app',
    startsAt: '2099-10-03T18:00:00.000Z',
    endsAt: '2099-10-03T20:00:00.000Z',
    partySize: 2,
    areaId: null,
    areaName: null,
    requestedAreaId: null,
    areaGuaranteed: false,
    guestName: 'Sam',
    specialRequests: null,
    holdExpiresAt: null,
    cardHeld: false,
    policy: NO_FEES,
    feeDueMinor: 0,
    feeCurrency: null,
    lateCancel: false,
    cancelledBy: null,
    confirmedAt: '2099-10-01T10:00:00.000Z',
    arrivedAt: null,
    seatedAt: null,
    closedAt: null,
    createdAt: '2099-10-01T10:00:00.000Z',
    updatedAt: '2099-10-01T10:00:00.000Z',
    ...overrides,
  };
}

function party(overrides: Partial<WaitlistParty> = {}): WaitlistParty {
  return {
    id: ID(20),
    businessId: BUSINESS,
    businessName: 'The Old Hall',
    status: 'waiting',
    source: 'app',
    partySize: 2,
    guestName: 'Sam',
    position: 2,
    partiesAhead: 1,
    quotedWaitMinutes: 20,
    quotedSource: 'heuristic',
    estimatedWaitMinutes: 15,
    joinedAt: '2026-09-27T18:00:00.000Z',
    notifiedAt: null,
    claimDeadline: null,
    closedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  for (const mock of [...Object.values(mockRestaurant), ...Object.values(mockDiscovery)]) {
    mock.mockReset();
  }
  for (const mock of Object.values(mockRouter)) mock.mockReset();
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockDiscovery.business.mockResolvedValue({ id: BUSINESS, slug: 'old-hall' });
});

/**
 * The UTC instant of a wall-clock time in London on `date` (YYYY-MM-DD). The
 * screen asks for today, so the offset is BST or GMT depending on the day the
 * suite runs; a fixed `Z` time read as 12:30 only until the clocks went back
 * (2026-10-25).
 */
function londonAt(date: string, hour: number, minute: number): string {
  const guess = new Date(
    `${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`,
  );
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(guess);
  const local =
    Number(parts.find((p) => p.type === 'hour')?.value) * 60 +
    Number(parts.find((p) => p.type === 'minute')?.value);
  const offsetMinutes = local - (hour * 60 + minute);
  return new Date(guess.getTime() - offsetMinutes * 60_000).toISOString();
}

describe('Reserve — choosing a time', () => {
  /** The 19:00 slot's instant on the day the screen last asked for. */
  let eveningAt = '';

  beforeEach(() => {
    mockParams['slug'] = 'old-hall';
    mockRestaurant.reservationOptions.mockResolvedValue(options());
    mockRestaurant.availability.mockImplementation((_id: string, date: string, size: number) => {
      eveningAt = londonAt(date, 19, 0);
      return Promise.resolve({
        businessId: BUSINESS,
        date,
        partySize: size,
        timezone: 'Europe/London',
        // 19:00 and 12:30 in London, whatever the day's offset.
        slots: [
          { startsAt: eveningAt, areaIds: [AREA] },
          { startsAt: londonAt(date, 12, 30), areaIds: [] },
        ],
      });
    });
  });

  it('offers the day’s times grouped in the venue’s zone, and holds the one pressed', async () => {
    await draw(<ReserveScreen />);
    await waitFor(() => expect(screen.getAllByTestId('reserve-slot')).toHaveLength(2));
    expect(screen.getByText('Afternoon')).toBeTruthy();
    expect(screen.getByText('Evening')).toBeTruthy();
    expect(mockRestaurant.availability).toHaveBeenLastCalledWith(BUSINESS, expect.any(String), 1);

    // Two of us: the day is re-read for the new party.
    await fireEvent.press(screen.getByTestId('reserve-party-more'));
    await waitFor(() =>
      expect(mockRestaurant.availability).toHaveBeenLastCalledWith(BUSINESS, expect.any(String), 2),
    );

    mockRestaurant.holdTable.mockResolvedValue(booking({ id: ID(11), status: 'held' }));
    const [evening] = screen.getAllByLabelText(/^Hold a table at (19:00|07:00)/u);
    if (evening === undefined) throw new Error('no 19:00 slot');
    await fireEvent.press(evening);

    await waitFor(() => expect(mockRouter.setParams).toHaveBeenCalledWith({ hold: ID(11) }));
    expect(mockRestaurant.holdTable).toHaveBeenCalledWith(BUSINESS, {
      startsAt: eveningAt,
      partySize: 2,
      areaId: null,
      guaranteeArea: false,
      linkCode: null,
    });
  });

  it('asks for the chosen area, guaranteed, only on a time that has it', async () => {
    await draw(<ReserveScreen />);
    await waitFor(() => expect(screen.getAllByTestId('reserve-slot')).toHaveLength(2));
    await fireEvent.press(screen.getByTestId(`reserve-area-${AREA}`));
    await fireEvent.press(screen.getByTestId('reserve-guarantee'));

    mockRestaurant.holdTable.mockResolvedValue(booking({ id: ID(11), status: 'held' }));
    const [evening] = screen.getAllByLabelText(/^Hold a table at (19:00|07:00)/u);
    if (evening === undefined) throw new Error('no 19:00 slot');
    await fireEvent.press(evening);
    await waitFor(() => expect(mockRestaurant.holdTable).toHaveBeenCalled());
    expect(mockRestaurant.holdTable.mock.calls[0]?.[1]).toMatchObject({
      areaId: AREA,
      guaranteeArea: true,
    });
  });

  it('on slot_refused says so and re-reads what is free now', async () => {
    await draw(<ReserveScreen />);
    await waitFor(() => expect(screen.getAllByTestId('reserve-slot')).toHaveLength(2));
    const reads = mockRestaurant.availability.mock.calls.length;

    mockRestaurant.holdTable.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'That time has just been taken.',
        fieldErrors: [],
        details: { reason: 'slot_refused', refusal: 'full' },
      }),
    );
    const [first] = screen.getAllByTestId('reserve-slot');
    if (first === undefined) throw new Error('no slot');
    await fireEvent.press(first);

    await waitFor(() =>
      expect(screen.getByTestId('reserve-problem')).toHaveTextContent(
        'That time has just been taken.',
      ),
    );
    await waitFor(() => expect(mockRestaurant.availability.mock.calls.length).toBe(reads + 1));
    expect(mockRouter.setParams).not.toHaveBeenCalled();
  });

  it('says a restaurant that is not accepting is not, and offers the line', async () => {
    mockRestaurant.reservationOptions.mockResolvedValue(options({ accepting: false }));
    await draw(<ReserveScreen />);
    await waitFor(() => expect(screen.getByTestId('reserve-not-accepting')).toBeTruthy());
    expect(screen.getByTestId('reserve-to-waitlist')).toBeTruthy();
    expect(mockRestaurant.availability).not.toHaveBeenCalled();
  });
});

describe('Reserve — the details of a held table', () => {
  beforeEach(() => {
    mockParams['slug'] = 'old-hall';
    mockParams['hold'] = ID(11);
    mockRestaurant.reservationOptions.mockResolvedValue(options());
  });

  it('names one of my saved cards when the policy asks, and books', async () => {
    const policy = { ...NO_FEES, cardRequired: 'always' } as const;
    mockRestaurant.myReservation.mockResolvedValue(
      booking({
        id: ID(11),
        status: 'held',
        policy,
        holdExpiresAt: new Date(Date.now() + 4 * 60_000).toISOString(),
      }),
    );
    mockRestaurant.savedCards.mockResolvedValue([
      {
        id: ID(30),
        kind: 'card',
        brand: 'visa',
        last4: '4242',
        expMonth: 12,
        expYear: 2030,
        isDefault: true,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    mockRestaurant.confirmReservation.mockResolvedValue(booking({ id: ID(11) }));

    await draw(<ReserveScreen />);
    await waitFor(() => expect(screen.getByTestId('confirm-form')).toBeTruthy());
    expect(screen.getByText('visa ···· 4242')).toBeTruthy();
    expect(screen.getByTestId('hold-countdown')).toHaveTextContent(/held for another 4 min/u);

    await fireEvent.changeText(screen.getByTestId('confirm-name'), ' Sam ');
    await fireEvent.changeText(screen.getByTestId('confirm-phone'), '+447700900123');
    await fireEvent.press(screen.getByTestId('confirm-submit'));

    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith(`/reservations/${ID(11)}?booked=1`),
    );
    expect(mockRestaurant.confirmReservation).toHaveBeenCalledWith(ID(11), {
      guestName: 'Sam',
      phone: '+447700900123',
      email: null,
      specialRequests: null,
      paymentMethodId: ID(30),
    });
  });

  it('asks for no card when the policy does not, and keeps the fields on a refusal', async () => {
    mockRestaurant.myReservation.mockResolvedValue(booking({ id: ID(11), status: 'held' }));
    mockRestaurant.confirmReservation.mockRejectedValue(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'Check the highlighted fields.',
        fieldErrors: [
          {
            path: 'phone',
            code: 'invalid_format',
            message: 'Enter a number with its country code.',
          },
        ],
      }),
    );
    await draw(<ReserveScreen />);
    await waitFor(() => expect(screen.getByTestId('confirm-form')).toBeTruthy());
    expect(screen.queryByTestId('confirm-card')).toBeNull();
    expect(mockRestaurant.savedCards).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId('confirm-name'), 'Sam');
    await fireEvent.changeText(screen.getByTestId('confirm-phone'), '0770');
    await fireEvent.press(screen.getByTestId('confirm-submit'));

    await waitFor(() =>
      expect(screen.getByText('Enter a number with its country code.')).toBeTruthy(),
    );
    expect(screen.getByTestId('confirm-name').props.value).toBe('Sam');
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it('says a hold that ran out ran out, and starts over at the same restaurant', async () => {
    mockRestaurant.myReservation.mockResolvedValue(booking({ id: ID(11), status: 'expired' }));
    await draw(<ReserveScreen />);
    await waitFor(() => expect(screen.getByTestId('hold-lost')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('reserve-start-over'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/biz/old-hall/reserve');
  });
});

describe('my booking', () => {
  it('draws exactly the controls the contracts table offers, for every status', async () => {
    for (const status of RESERVATION_STATUSES) {
      mockParams['reservationId'] = ID(10);
      mockRestaurant.myReservation.mockResolvedValue(booking({ status }));
      // oxlint-disable-next-line no-await-in-loop -- one render per status, in order.
      const view = await render(
        <ThemeProvider>
          <ReservationScreen />
        </ThemeProvider>,
      );
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await waitFor(() => expect(screen.getByTestId('reservation-status')).toBeTruthy());
      const offered = guestReservationActionsFor(status);
      expect(screen.queryByTestId('modify-open') !== null).toBe(offered.includes('modify'));
      expect(screen.queryByTestId('cancel-open') !== null).toBe(offered.includes('cancel'));
      expect(screen.queryByTestId('reservation-settled') !== null).toBe(offered.length === 0);
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await view.unmount();
    }
  });

  it('confirms before it cancels, and says whether cancelling now is free', async () => {
    mockParams['reservationId'] = ID(10);
    mockRestaurant.myReservation.mockResolvedValue(booking());
    mockRestaurant.cancelReservation.mockResolvedValue(booking({ status: 'cancelled' }));
    await draw(<ReservationScreen />);
    await waitFor(() => expect(screen.getByTestId('cancel-open')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('cancel-open'));
    expect(mockRestaurant.cancelReservation).not.toHaveBeenCalled();
    expect(screen.getByTestId('cancel-warning')).toHaveTextContent('Cancelling now is free.');

    await fireEvent.press(screen.getByTestId('cancel-submit'));
    await waitFor(() => expect(mockRestaurant.cancelReservation).toHaveBeenCalledWith(ID(10)));
  });

  it('warns a late cancellation is recorded, never charged', async () => {
    mockParams['reservationId'] = ID(10);
    mockRestaurant.myReservation.mockResolvedValue(
      booking({ startsAt: new Date(Date.now() + 10 * 60_000).toISOString() }),
    );
    await draw(<ReservationScreen />);
    await waitFor(() => expect(screen.getByTestId('cancel-open')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('cancel-open'));
    expect(screen.getByTestId('cancel-warning')).toHaveTextContent(
      /the restaurant may charge it to the card/u,
    );
  });
});

describe('my place in line', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('re-reads while waiting and stops once the party has left the line', async () => {
    jest.useFakeTimers();
    mockParams['partyId'] = ID(20);
    mockRestaurant.myWaitlistParty.mockResolvedValue(party());

    await draw(<WaitlistPartyScreen />);
    await waitFor(() => expect(screen.getByTestId('waitlist-waiting')).toBeTruthy());
    expect(screen.getByTestId('waitlist-facts')).toHaveTextContent(
      'Number 2 · 1 ahead of you · roughly 15 min',
    );
    const initial = mockRestaurant.myWaitlistParty.mock.calls.length;

    mockRestaurant.myWaitlistParty.mockResolvedValue(party({ status: 'notified', position: null }));
    await act(async () => {
      jest.advanceTimersByTime(WAITLIST_POLL_MS);
    });
    await waitFor(() => expect(screen.getByTestId('waitlist-ready')).toBeTruthy());
    expect(mockRestaurant.myWaitlistParty.mock.calls.length).toBe(initial + 1);

    mockRestaurant.myWaitlistParty.mockResolvedValue(party({ status: 'seated', position: null }));
    await act(async () => {
      jest.advanceTimersByTime(WAITLIST_POLL_MS);
    });
    await waitFor(() => expect(screen.getByTestId('waitlist-gone')).toBeTruthy());
    const settled = mockRestaurant.myWaitlistParty.mock.calls.length;

    await act(async () => {
      jest.advanceTimersByTime(WAITLIST_POLL_MS * 3);
    });
    expect(mockRestaurant.myWaitlistParty.mock.calls.length).toBe(settled);
    expect(screen.getByText('You have been seated. Enjoy your meal.')).toBeTruthy();
  });

  it('confirms before leaving', async () => {
    mockParams['partyId'] = ID(20);
    mockRestaurant.myWaitlistParty.mockResolvedValue(party());
    mockRestaurant.leaveWaitlist.mockResolvedValue(party({ status: 'cancelled' }));
    await draw(<WaitlistPartyScreen />);
    await waitFor(() => expect(screen.getByTestId('waitlist-leave')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('waitlist-leave'));
    expect(mockRestaurant.leaveWaitlist).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('waitlist-leave-confirm'));
    await waitFor(() => expect(mockRestaurant.leaveWaitlist).toHaveBeenCalledWith(ID(20)));
  });
});

describe('the listing’s Reserve and Join Waitlist', () => {
  function listing(attributes: readonly { attributeId: string; value: unknown }[]) {
    return {
      id: BUSINESS,
      slug: 'old-hall',
      name: 'The Old Hall',
      description: null,
      address: null,
      coordinates: null,
      phone: null,
      website: null,
      ownerUserId: null,
      verifiedAt: null,
      venueCapable: false,
      primaryCategoryId: null,
      badges: [],
      certifiedPrograms: [],
      region: null,
      categoryIds: [],
      attributes,
    };
  }

  beforeEach(() => {
    mockParams['slug'] = 'old-hall';
    mockRestaurant.publicMenus.mockResolvedValue([]);
    mockRestaurant.orderingOptions.mockResolvedValue([]);
    mockDiscovery.businessHours.mockResolvedValue(null);
    mockDiscovery.productSearch.mockResolvedValue({ items: [] });
    mockDiscovery.attributeKeysById.mockResolvedValue(
      new Map([
        ['a1', 'reservations'],
        ['a2', 'waitlist'],
      ]),
    );
  });

  it('draws each only where the listing declares its attribute', async () => {
    mockDiscovery.business.mockResolvedValue(
      listing([
        { attributeId: 'a1', value: true },
        { attributeId: 'a2', value: false },
      ]),
    );
    await draw(<BusinessScreen />);
    await waitFor(() => expect(screen.getByTestId('biz-reserve')).toBeTruthy());
    expect(screen.queryByTestId('biz-join-waitlist')).toBeNull();

    await fireEvent.press(screen.getByTestId('biz-reserve'));
    expect(mockRouter.push).toHaveBeenCalledWith('/biz/old-hall/reserve');
  });

  it('draws neither with no attribute, or with no catalogue', async () => {
    mockDiscovery.business.mockResolvedValue(listing([{ attributeId: 'a1', value: true }]));
    mockDiscovery.attributeKeysById.mockResolvedValue(new Map());
    await draw(<BusinessScreen />);
    await waitFor(() => expect(screen.getByTestId('biz-share')).toBeTruthy());
    expect(screen.queryByTestId('biz-reserve')).toBeNull();
    expect(screen.queryByTestId('biz-join-waitlist')).toBeNull();
  });
});
