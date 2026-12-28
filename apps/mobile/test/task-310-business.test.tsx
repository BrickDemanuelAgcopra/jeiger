/**
 * TASK-310 · `BIZ-14`: business work on the phone.
 *
 * Who is shown it (the flag and a membership, both), which sections a
 * permission opens, that a thread's header is read before its messages, that a
 * reply and a status go to the API, and that everything else — the flag off, a
 * listing somebody does not work at, a section with no screen — reaches the web
 * dashboard at the same path.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { Conversation, ErrorEnvelope, Message, MyBusiness } from '@jeiger/contracts';

const mockDesk = {
  myBusinesses: jest.fn(),
  businessInbox: jest.fn(),
  businessThread: jest.fn(),
  setThreadStatus: jest.fn(),
};
jest.mock('@/lib/api/business-desk', () => ({
  myBusinesses: (...a: unknown[]) => mockDesk.myBusinesses(...a),
  businessInbox: (...a: unknown[]) => mockDesk.businessInbox(...a),
  businessThread: (...a: unknown[]) => mockDesk.businessThread(...a),
  setThreadStatus: (...a: unknown[]) => mockDesk.setThreadStatus(...a),
}));
const mockSocial = {
  messages: jest.fn(),
  sendMessage: jest.fn(),
  markConversationRead: jest.fn(async () => undefined),
};
jest.mock('@/lib/api/social', () => ({
  messages: (...a: unknown[]) => mockSocial.messages(...a),
  sendMessage: (...a: unknown[]) => mockSocial.sendMessage(...a),
  markConversationRead: () => mockSocial.markConversationRead(),
}));
const mockFlags = { mobile_business: true, tournaments: false };
jest.mock('@/lib/api/flags', () => ({ myFlagsOf: async () => mockFlags }));
const mockSocket: { onMessage: ((message: Message) => void) | null } = { onMessage: null };
jest.mock('@/lib/chat-socket', () => ({
  connectChat: async (handlers: { onMessage: (message: Message) => void }) => {
    mockSocket.onMessage = handlers.onMessage;
    return { join: () => undefined, leave: () => undefined, close: () => undefined };
  },
}));
jest.mock('@/lib/api/profile', () => ({
  myProfile: async () => ({ displayName: 'Ana', bio: null, badges: [] }),
  profileCompletion: async () => ({ pct: 100, missingRequired: [] }),
}));
jest.mock('@/lib/api/identity', () => ({ logout: async () => undefined }));
jest.mock('@/lib/session/use-session', () => ({
  useSession: () => ({ status: 'signed-in', user: null }),
}));
jest.mock('@/components/cms/CmsMenu', () => ({ CmsMenu: () => null }));
// A thread can hold a voice note, whose player has no native module under Jest.
jest.mock('expo-audio', () => ({ createAudioPlayer: jest.fn() }));
const mockBrowser = jest.fn();
jest.mock('expo-web-browser', () => ({
  openBrowserAsync: async (url: string) => mockBrowser(url),
}));

const mockRouter = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn() };
let mockParams: Record<string, unknown> = {};
// Delegated through arrows: a `jest.mock` factory runs before this file's consts.
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockRouter.push(...args),
    replace: (...args: unknown[]) => mockRouter.replace(...args),
    navigate: (...args: unknown[]) => mockRouter.navigate(...args),
    canGoBack: () => true,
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
import { sectionsFor, threadSubjectLabel } from '@/lib/business/sections';
import ProfileTab from '../app/(tabs)/profile';
import DashboardLinkScreen from '../app/b/[...path]';
import MyBusinessesScreen from '../app/b/index';
import BusinessHomeScreen from '../app/b/[businessId]/index';
import BusinessInboxScreen from '../app/b/[businessId]/inbox/index';
import BusinessThreadScreen from '../app/b/[businessId]/inbox/[conversationId]';

const ID = (n: number): string => `31000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CAFE = ID(1);
const SPA = ID(2);
const THREAD = ID(3);
const CUSTOMER = ID(4);
const COLLEAGUE = ID(5);
const LEAD = ID(6);
const NOW = '2026-12-28T09:00:00.000Z';

function business(overrides: Partial<MyBusiness> = {}): MyBusiness {
  return {
    id: CAFE,
    slug: 'agave',
    name: 'Agave Cafe',
    status: 'published',
    locality: 'Makati',
    region: null,
    country: 'PH',
    venueCapable: false,
    claimedAt: null,
    verifiedAt: null,
    licenseVerifiedAt: null,
    roles: [],
    permissions: ['permission.inbox.manage', 'permission.gift.redeem'],
    isOwner: false,
    ...overrides,
  };
}

function thread(overrides: Partial<Conversation> = {}): Conversation {
  const state = { lastReadAt: null, archivedAt: null, mutedUntil: null, leftAt: null };
  return {
    id: THREAD,
    kind: 'user_business',
    businessId: CAFE,
    subjectType: null,
    subjectId: null,
    title: 'Table for ten',
    status: 'new',
    lastMessageAt: NOW,
    messageCount: 1,
    participants: [
      { userId: CUSTOMER, role: 'member', ...state },
      { userId: COLLEAGUE, role: 'business', ...state },
    ],
    unreadCount: 1,
    aiSummary: null,
    ...overrides,
  };
}

function message(id: number, senderId: string, body: string): Message {
  return {
    id: ID(id),
    conversationId: THREAD,
    senderId,
    kind: 'text',
    body,
    attachmentIds: [],
    sentAt: NOW,
    editedAt: null,
    deletedAt: null,
    payload: null,
  };
}

async function draw(node: React.ReactElement): Promise<void> {
  await render(<ThemeProvider>{node}</ThemeProvider>);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFlags.mobile_business = true;
  mockSocket.onMessage = null;
  mockParams = { businessId: CAFE, conversationId: THREAD };
  mockDesk.myBusinesses.mockResolvedValue([business()]);
  mockDesk.businessInbox.mockResolvedValue({ items: [thread()], total: 1 });
  mockDesk.businessThread.mockResolvedValue(thread());
  mockSocial.messages.mockResolvedValue({ items: [message(20, CUSTOMER, 'Are you open?')] });
});

describe('My businesses on the You tab', () => {
  it('is drawn for a member with the flag on, and opens their one business', async () => {
    await draw(<ProfileTab />);
    await fireEvent.press(await screen.findByTestId('link-my-businesses'));
    expect(mockRouter.push).toHaveBeenCalledWith(`/b/${CAFE}`);
  });

  it('opens the list when there are two', async () => {
    mockDesk.myBusinesses.mockResolvedValue([business(), business({ id: SPA, name: 'Spa' })]);
    await draw(<ProfileTab />);
    await fireEvent.press(await screen.findByTestId('link-my-businesses'));
    expect(mockRouter.push).toHaveBeenCalledWith('/b');
  });

  it('is not drawn with the flag off, and nothing is asked', async () => {
    mockFlags.mobile_business = false;
    await draw(<ProfileTab />);
    expect(await screen.findByTestId('link-for-business')).toBeTruthy();
    expect(screen.queryByTestId('link-my-businesses')).toBeNull();
    expect(mockDesk.myBusinesses).not.toHaveBeenCalled();
  });

  it('is not drawn for somebody who works nowhere, or when the read fails', async () => {
    mockDesk.myBusinesses.mockRejectedValue(new Error('down'));
    await draw(<ProfileTab />);
    expect(await screen.findByTestId('link-for-business')).toBeTruthy();
    expect(screen.queryByTestId('link-my-businesses')).toBeNull();
  });
});

describe('a business and its sections', () => {
  it('offers only what the permissions here allow, and bookings only to a venue', () => {
    const segments = (held: Partial<MyBusiness>): string[] =>
      sectionsFor(business(held)).map((section) => section.segment);
    expect(segments({})).toEqual(['inbox', 'gifts']);
    expect(segments({ permissions: ['permission.reservation.manage'] })).toEqual(['reservations']);
    expect(
      segments({ permissions: ['permission.reservation.manage'], venueCapable: true }),
    ).toEqual(['bookings', 'reservations']);
    expect(segments({ permissions: [] })).toEqual([]);
    expect(threadSubjectLabel('something_new')).toBe('Message');
  });

  it('opens its sections here, and the full dashboard in the browser', async () => {
    await draw(<BusinessHomeScreen />);
    await fireEvent.press(await screen.findByTestId('section-inbox'));
    expect(mockRouter.push).toHaveBeenCalledWith(`/b/${CAFE}/inbox`);
    await fireEvent.press(screen.getByTestId('section-gifts'));
    expect(mockRouter.push).toHaveBeenCalledWith(`/b/${CAFE}/gifts`);
    expect(mockBrowser).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('section-dashboard'));
    expect(mockBrowser).toHaveBeenCalledWith(`https://jeiger.test/b/${CAFE}`);
    expect(screen.queryByTestId('section-reviews')).toBeNull();
    expect(screen.queryByTestId('business-switch')).toBeNull();
  });

  it('switches business when there is another', async () => {
    const two = [business(), business({ id: SPA, name: 'Spa' })];
    mockDesk.myBusinesses.mockResolvedValue(two);
    await draw(<BusinessHomeScreen />);
    await fireEvent.press(await screen.findByTestId('business-switch'));
    expect(mockRouter.navigate).toHaveBeenCalledWith('/b');
  });

  it('lists every business', async () => {
    mockDesk.myBusinesses.mockResolvedValue([business(), business({ id: SPA, name: 'Spa' })]);
    await draw(<MyBusinessesScreen />);
    await fireEvent.press(await screen.findByTestId(`business-${SPA}`));
    expect(mockRouter.push).toHaveBeenCalledWith(`/b/${SPA}`);
  });
});

describe('what the phone may not show', () => {
  it.each([
    ['the flag off', () => (mockFlags.mobile_business = false)],
    ['a listing they do not work at', () => mockDesk.myBusinesses.mockResolvedValue([])],
  ])('hands an alert to the dashboard with %s', async (_case, arrange) => {
    arrange();
    await draw(<BusinessThreadScreen />);
    await waitFor(() =>
      expect(mockBrowser).toHaveBeenCalledWith(`https://jeiger.test/b/${CAFE}/inbox/${THREAD}`),
    );
    expect(mockDesk.businessThread).not.toHaveBeenCalled();
  });

  it('says so when the role here does not include messages', async () => {
    mockDesk.myBusinesses.mockResolvedValue([business({ permissions: [] })]);
    await draw(<BusinessInboxScreen />);
    expect(await screen.findByTestId('business-no-permission')).toBeTruthy();
    expect(mockDesk.businessInbox).not.toHaveBeenCalled();
  });

  it('asks a signed-out person to sign in and come back', async () => {
    mockDesk.myBusinesses.mockRejectedValue(refusal(401, 'unauthorized', 'Sign in.'));
    await draw(<BusinessThreadScreen />);
    await fireEvent.press(await screen.findByTestId('business-sign-in'));
    expect(mockRouter.push).toHaveBeenCalledWith(
      `/(auth)/login?next=${encodeURIComponent(`/b/${CAFE}/inbox/${THREAD}`)}`,
    );
  });

  it('opens a section with no screen in the browser, and nothing that is not ours', async () => {
    mockParams = { path: [CAFE, 'billing'] };
    await draw(<DashboardLinkScreen />);
    await waitFor(() =>
      expect(mockBrowser).toHaveBeenCalledWith(`https://jeiger.test/b/${CAFE}/billing`),
    );
  });

  it('goes home for a path that is not a dashboard’s', async () => {
    mockParams = { path: ['evil.example'] };
    await draw(<DashboardLinkScreen />);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/'));
    expect(mockBrowser).not.toHaveBeenCalled();
  });
});

describe('the inbox', () => {
  it('opens a thread, asks the API for a status, and adds the next page once', async () => {
    mockDesk.businessInbox.mockResolvedValue({ items: [thread()], total: 2 });
    await draw(<BusinessInboxScreen />);
    await fireEvent.press(await screen.findByTestId(`thread-${THREAD}`));
    expect(mockRouter.push).toHaveBeenCalledWith(`/b/${CAFE}/inbox/${THREAD}`);

    mockDesk.businessInbox.mockResolvedValue({
      items: [thread(), thread({ id: ID(30), title: 'Second' })],
      total: 2,
    });
    await fireEvent.press(screen.getByTestId('inbox-more'));
    expect(await screen.findByTestId(`thread-${ID(30)}`)).toBeTruthy();
    expect(screen.getAllByTestId(`thread-${THREAD}`)).toHaveLength(1);
    expect(mockDesk.businessInbox).toHaveBeenLastCalledWith(CAFE, { offset: 1 });

    await fireEvent.press(screen.getByTestId('inbox-filter-spam'));
    await waitFor(() =>
      expect(mockDesk.businessInbox).toHaveBeenLastCalledWith(CAFE, { status: 'spam' }),
    );
  });
});

describe('a thread', () => {
  it('reads the header, which makes this member a participant, before the messages', async () => {
    await draw(<BusinessThreadScreen />);
    expect(await screen.findByText('Are you open?')).toBeTruthy();
    const [header] = mockDesk.businessThread.mock.invocationCallOrder;
    const [timeline] = mockSocial.messages.mock.invocationCallOrder;
    expect(header).toBeLessThan(timeline ?? 0);
  });

  it('sends a reply, clears the box and reads the status the platform set', async () => {
    await draw(<BusinessThreadScreen />);
    await fireEvent.changeText(await screen.findByTestId('thread-reply'), ' Yes, until ten ');
    mockSocial.sendMessage.mockResolvedValue(message(21, COLLEAGUE, 'Yes, until ten'));
    mockDesk.businessThread.mockResolvedValue(thread({ status: 'replied' }));
    await fireEvent.press(screen.getByTestId('thread-send'));

    expect(await screen.findByText('Yes, until ten')).toBeTruthy();
    expect(mockSocial.sendMessage).toHaveBeenCalledWith(
      THREAD,
      expect.objectContaining({ body: 'Yes, until ten' }),
    );
    expect(screen.getByTestId('thread-reply').props['value']).toBe('');
    expect(await screen.findByTestId('thread-replied')).toBeTruthy();
  });

  it('keeps the words of a refused reply, and resends a warned one with its own token', async () => {
    await draw(<BusinessThreadScreen />);
    await fireEvent.changeText(await screen.findByTestId('thread-reply'), 'Hm');
    mockSocial.sendMessage.mockRejectedValueOnce(
      refusal(422, 'unprocessable', 'Warned.', { reason: 'review_warn' }),
    );
    await fireEvent.press(screen.getByTestId('thread-send'));
    const anyway = await screen.findByTestId('thread-send-anyway');
    expect(screen.getByTestId('thread-reply').props['value']).toBe('Hm');

    mockSocial.sendMessage.mockResolvedValue(message(22, COLLEAGUE, 'Hm'));
    await fireEvent.press(anyway);
    await waitFor(() => expect(mockSocial.sendMessage).toHaveBeenCalledTimes(2));
    const [first, second] = mockSocial.sendMessage.mock.calls.map(
      (call) => call[1] as { clientToken: string; reviewAcknowledged?: boolean },
    );
    expect(second?.clientToken).toBe(first?.clientToken);
    expect(second?.reviewAcknowledged).toBe(true);
  });

  it('moves the lead status, and offers no way to set Replied', async () => {
    mockDesk.setThreadStatus.mockResolvedValue(thread({ status: 'archived' }));
    await draw(<BusinessThreadScreen />);
    await fireEvent.press(await screen.findByTestId('thread-status-archived'));
    expect(mockDesk.setThreadStatus).toHaveBeenCalledWith(CAFE, THREAD, 'archived');
    expect(screen.queryByTestId('thread-status-replied')).toBeNull();
  });

  it('draws a message that arrives while it is open, once', async () => {
    await draw(<BusinessThreadScreen />);
    await screen.findByText('Are you open?');
    await waitFor(() => expect(mockSocket.onMessage).not.toBeNull());
    const arrived = message(23, CUSTOMER, 'Hello?');
    await act(async () => {
      mockSocket.onMessage?.(arrived);
      mockSocket.onMessage?.(arrived);
    });
    expect(screen.getAllByText('Hello?')).toHaveLength(1);
  });

  it('opens a venue request here for whoever runs the book, and on the dashboard otherwise', async () => {
    mockDesk.businessThread.mockResolvedValue(
      thread({ subjectType: 'venue_booking', subjectId: LEAD }),
    );
    await draw(<BusinessThreadScreen />);
    await fireEvent.press(await screen.findByTestId('thread-dashboard'));
    expect(mockBrowser).toHaveBeenCalledWith(`https://jeiger.test/b/${CAFE}/inbox/${THREAD}`);
    await screen.unmount();

    mockDesk.myBusinesses.mockResolvedValue([
      business({ permissions: ['permission.inbox.manage', 'permission.reservation.manage'] }),
    ]);
    await draw(<BusinessThreadScreen />);
    await fireEvent.press(await screen.findByTestId('thread-booking'));
    expect(mockRouter.push).toHaveBeenCalledWith(`/b/${CAFE}/bookings/${LEAD}`);
  });

  it('sends a quote request to the lead on the dashboard', async () => {
    mockDesk.businessThread.mockResolvedValue(
      thread({ subjectType: 'service_lead', subjectId: LEAD, aiSummary: 'Paint two rooms.' }),
    );
    await draw(<BusinessThreadScreen />);
    await fireEvent.press(await screen.findByTestId('thread-dashboard'));
    expect(mockBrowser).toHaveBeenCalledWith(`https://jeiger.test/b/${CAFE}/quotes/${LEAD}`);
    expect(screen.getByTestId('lead-ai-summary')).toBeTruthy();
  });
});

function refusal(
  status: number,
  code: string,
  text: string,
  details?: Record<string, unknown>,
): ApiError {
  return new ApiError(status, {
    code,
    message: text,
    fieldErrors: [],
    ...(details === undefined ? {} : { details }),
  } as unknown as ErrorEnvelope);
}
