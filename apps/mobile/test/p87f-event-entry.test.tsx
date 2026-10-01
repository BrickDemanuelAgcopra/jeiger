/**
 * The Instant Match entry point on the event screen (`EVT-10`; P87f).
 *
 * Its own file because it mocks a different set of modules from
 * `p87f-screens.test.tsx` — the event screen reads six of them — and because
 * what it proves is one rule: **the button is drawn for exactly the RSVP
 * statuses `EventAttendanceRegistry.attendingAmong` answers on**
 * (`LISTED_RSVP_STATUSES`), so the control exists exactly where the API would
 * accept a scan.
 *
 * This is the half the Detox run deliberately does not carry. A device is
 * needed for the camera, a real mint and a real scan; routing an emulator
 * through a screen this task did not write only buys a second way to fail —
 * and did, because `/events/:id` opened by deep link never leaves its loading
 * spinner (PRD §12 q689).
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import { LISTED_RSVP_STATUSES, RSVP_STATUSES, type RsvpStatus } from '@jeiger/contracts';

const mockEvents = {
  event: jest.fn(),
  costShare: jest.fn(),
  rsvpSettings: jest.fn(),
  myRsvp: jest.fn(),
  setRsvp: jest.fn(),
};
jest.mock('@/lib/api/events', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/events')>('@/lib/api/events');
  return {
    ...actual,
    event: (...a: unknown[]) => mockEvents.event(...a),
    costShare: (...a: unknown[]) => mockEvents.costShare(...a),
    rsvpSettings: (...a: unknown[]) => mockEvents.rsvpSettings(...a),
    myRsvp: (...a: unknown[]) => mockEvents.myRsvp(...a),
    setRsvp: (...a: unknown[]) => mockEvents.setRsvp(...a),
  };
});

jest.mock('@/lib/api/attendance', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/attendance')>('@/lib/api/attendance');
  return {
    ...actual,
    myWaitlistEntry: jest.fn().mockResolvedValue(null),
    ticketTiers: jest.fn().mockResolvedValue(null),
  };
});
jest.mock('@/lib/api/invitations', () => ({ myInvitation: jest.fn().mockResolvedValue(null) }));
jest.mock('@/lib/api/share-date', () => ({ dateShare: jest.fn().mockResolvedValue(null) }));

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
// Delegated, not handed over: a `jest.mock` factory runs before this file's own
// `const` initialisers, so `router: mockRouter` would freeze `undefined`.
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockRouter.push(...args),
    replace: (...args: unknown[]) => mockRouter.replace(...args),
    back: (...args: unknown[]) => mockRouter.back(...args),
  },
  usePathname: () => '/events/e-1',
  useLocalSearchParams: () => ({ eventId: 'e-1' }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import EventScreen from '../app/events/[eventId]/index';

const wrap = (element: React.ReactElement) => <ThemeProvider>{element}</ThemeProvider>;

/**
 * A published `standard` event as a **non-organizer** sees it.
 *
 * The full public body rather than a handful of fields, because the screen
 * reads `hosts`, `online` and the rest directly — and because
 * `isOrganizerEvent` is `'state' in view`, so leaving that one key out is what
 * makes this the attendee's view.
 */
const PUBLIC_EVENT = {
  id: 'e-1',
  type: 'standard',
  status: 'published',
  groupId: null,
  organizerUserId: 'organizer-1',
  title: 'Detox mixer',
  description: null,
  startsAt: '2026-09-25T18:00:00.000Z',
  durationMin: 120,
  timezone: 'Europe/London',
  format: 'in_person',
  isPaid: false,
  venueBusinessId: null,
  locationId: null,
  address: null,
  directions: null,
  categoryId: null,
  coverMediaId: null,
  currency: 'GBP',
  createdFromProductId: null,
  themeProductIds: [],
  topicIds: [],
  hosts: [],
  publishedAt: '2026-09-24T10:00:00.000Z',
  cancelledAt: null,
  cancelReason: null,
  online: null,
  seriesId: null,
  occurrenceStartsAt: null,
  createdAt: '2026-09-24T10:00:00.000Z',
  updatedAt: '2026-09-24T10:00:00.000Z',
};

// `questions` and `restrictedQuestionIds` are on every settings view (P100d); the screen reads them (P100j).
const SETTINGS = {
  capacity: 50,
  placesLeft: 12,
  maxGuests: 0,
  waitlistEnabled: false,
  questions: [],
  restrictedQuestionIds: [],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockEvents.event.mockResolvedValue(PUBLIC_EVENT);
  mockEvents.costShare.mockResolvedValue(null);
  mockEvents.rsvpSettings.mockResolvedValue(SETTINGS);
  mockEvents.myRsvp.mockResolvedValue(null);
});

describe('the Instant Match entry point', () => {
  it('is drawn for every status the attendee list counts, and no other', async () => {
    /*
     * `LISTED_RSVP_STATUSES` is what `EventAttendanceRegistry.attendingAmong`
     * answers on, so this sweep is the whole rule: the control appears exactly
     * where the API would accept a scan. A hand-written pair would agree today
     * and drift on the next status somebody adds.
     */
    /* oxlint-disable no-await-in-loop -- one render per status, torn down before the next */
    for (const status of RSVP_STATUSES) {
      mockEvents.myRsvp.mockResolvedValue({ status, guests: 0 });
      const view = await render(wrap(<EventScreen />));
      await waitFor(() => expect(screen.getByTestId('event-rsvp')).toBeTruthy());

      const drawn = screen.queryAllByTestId('event-instant-match').length > 0;
      expect({ status, drawn }).toEqual({
        status,
        drawn: LISTED_RSVP_STATUSES.includes(status as RsvpStatus),
      });
      await view.unmount();
    }
    /* oxlint-enable no-await-in-loop */
  });

  it('is not drawn for somebody who has not answered at all', async () => {
    mockEvents.myRsvp.mockResolvedValue(null);
    await render(wrap(<EventScreen />));
    await waitFor(() => expect(screen.getByTestId('event-rsvp')).toBeTruthy());
    expect(screen.queryByTestId('event-instant-match')).toBeNull();
  });

  it('opens the code screen, which is where every rule is asked', async () => {
    // Nothing is predicted here: the flag, Date Mode, the event's kind and the
    // window are the API's, and a button that guessed at them would go stale
    // the moment an administrator changed a config row this app cannot read.
    mockEvents.myRsvp.mockResolvedValue({ status: 'going', guests: 0 });
    await render(wrap(<EventScreen />));
    await waitFor(() => expect(screen.getByTestId('event-instant-match')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('event-instant-match'));
    expect(mockRouter.push).toHaveBeenCalledWith('/events/e-1/dating-code');
  });

  it('keeps the door code and the dating code apart', async () => {
    /*
     * Both are offered to somebody who is going, and they are different
     * credentials: one admits you at a door (`RSVP-3`) and one introduces you
     * to another attendee. Different screens, different words — confusing them
     * would let one attendee check another in.
     */
    mockEvents.myRsvp.mockResolvedValue({ status: 'going', guests: 0 });
    await render(wrap(<EventScreen />));
    await waitFor(() => expect(screen.getByTestId('event-show-code')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('event-show-code'));
    expect(mockRouter.push).toHaveBeenCalledWith('/events/e-1/ticket');
    expect(mockRouter.push).not.toHaveBeenCalledWith('/events/e-1/dating-code');
  });
});
