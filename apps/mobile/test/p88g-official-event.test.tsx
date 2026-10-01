/**
 * An official event on the phone's event screen (`SOC-4`; P88g, carrying out
 * what P88f left: PRD §12 q703).
 *
 * The kind is `isOfficialEventType(type)` in contracts. The screen labels it
 * and never presents `organizerUserId` — whichever staff member created it —
 * as its host, and draws no Boost, which `assertOrganizerOwned` refuses for
 * the kind (q701). The module mocks are `p87f-event-entry.test.tsx`'s: the
 * event screen reads six modules.
 */

import { render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';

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

describe('an official event on the phone (P88f · PRD §12 q703)', () => {
  const OFFICIAL = { ...PUBLIC_EVENT, type: 'community', title: 'Harbour cleanup' };

  it('reads as the platform’s — "Official event", "Run by JEIGER Community" — never its creator', async () => {
    mockEvents.event.mockResolvedValue(OFFICIAL);
    await render(wrap(<EventScreen />));
    expect(await screen.findByText('Official event')).toBeTruthy();
    expect(screen.getByTestId('event-official-host').props.children).toBe(
      'Run by JEIGER Community',
    );
  });

  it('offers the staff member who created it no Boost: the API refuses one (q701)', async () => {
    mockEvents.event.mockResolvedValue({ ...OFFICIAL, state: 'Draft' });
    await render(wrap(<EventScreen />));
    expect(await screen.findByTestId('event-edit')).toBeTruthy();
    expect(screen.queryByTestId('event-boost')).toBeNull();
  });

  it('still offers an ordinary organizer their Boost, and no official line', async () => {
    mockEvents.event.mockResolvedValue({ ...PUBLIC_EVENT, state: 'Draft' });
    await render(wrap(<EventScreen />));
    expect(await screen.findByTestId('event-boost')).toBeTruthy();
    expect(screen.queryByTestId('event-official-host')).toBeNull();
  });
});
