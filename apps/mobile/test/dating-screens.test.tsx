/**
 * The dating screens (P73 · TASK-073), with the API mocked at the modules the
 * screens import — so what is under test is what a screen does with a parsed
 * answer:
 *
 * - the deck: the Like button sends the same `swipe` the gesture does, a
 *   mutual like is "It's a match" in the section's outcome banner, a quota
 *   refusal is a sentence carrying when likes come back, a refused Backtrack is
 *   the step's upgrade notice, and a spent credit offers the store's packs at
 *   the store's price (P78) — or one sentence naming no plan when there is no
 *   store to buy from — and a bought pack re-reads the wallet;
 * - a match card: the first-move sentence and the countdown from the match;
 * - a match chat: the lock sentence *instead of* a composer, and Review Before
 *   You Send's "Send anyway" resending the same words and token.
 *
 * The drag itself is `swipeIntent`, tested as a pure function; here the card is
 * a plain view, because a gesture needs a native gesture handler to exist.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { DatingMatch, ErrorEnvelope, Message } from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

const IDS = {
  me: '9a000000-0000-4000-8000-000000000001',
  alice: '9a000000-0000-4000-8000-000000000002',
  match: '9a000000-0000-4000-8000-000000000003',
  convo: '9a000000-0000-4000-8000-000000000004',
};

const mockDating = {
  candidates: jest.fn(),
  swipeStatus: jest.fn(),
  wallet: jest.fn(),
  spotlight: jest.fn(),
  personCards: jest.fn(),
  swipe: jest.fn(),
  match: jest.fn(),
};
jest.mock('@/lib/api/dating', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/dating')>('@/lib/api/dating');
  return {
    ...actual,
    candidates: (...a: unknown[]) => mockDating.candidates(...a),
    swipeStatus: (...a: unknown[]) => mockDating.swipeStatus(...a),
    wallet: (...a: unknown[]) => mockDating.wallet(...a),
    spotlight: (...a: unknown[]) => mockDating.spotlight(...a),
    personCards: (...a: unknown[]) => mockDating.personCards(...a),
    swipe: (...a: unknown[]) => mockDating.swipe(...a),
    match: (...a: unknown[]) => mockDating.match(...a),
  };
});
jest.mock('@/lib/api/location', () => ({ reportLocationFix: jest.fn(async () => undefined) }));
// TASK-105e: the deck reads Bee and the thread reads Suggest a Date's arm; neither is under test here.
jest.mock('@/lib/api/bee', () => ({ beeHome: jest.fn(async () => ({ offered: false })) }));
jest.mock('@/lib/api/experiments', () => ({
  myArmOf: jest.fn(async () => null),
  postExposure: jest.fn(async () => ({ surface: 'suggest_a_date', variant: null })),
}));
// P78: the one store session. `null` is "no store on this device"; a test that
// buys installs a session with a pack and captures the listener.
const mockStore: { session: unknown } = { session: null };
jest.mock('@/lib/billing/store-session', () => ({
  storeSession: async () => mockStore.session,
}));
jest.mock('@/lib/dating/device-location', () => ({
  deviceLocation: { requestPermission: async () => false, currentFix: async () => null },
}));
const mockFlags = { myFlagsOf: jest.fn() };
jest.mock('@/lib/api/flags', () => ({ myFlagsOf: (...a: unknown[]) => mockFlags.myFlagsOf(...a) }));
jest.mock('@/lib/api/discovery', () => ({ catalogOptions: jest.fn(async () => []) }));
const mockSocial = {
  conversation: jest.fn(),
  messages: jest.fn(),
  sendMessage: jest.fn(),
  markConversationRead: jest.fn(async (..._args: unknown[]) => undefined),
};
jest.mock('@/lib/api/social', () => ({
  conversation: (...a: unknown[]) => mockSocial.conversation(...a),
  messages: (...a: unknown[]) => mockSocial.messages(...a),
  sendMessage: (...a: unknown[]) => mockSocial.sendMessage(...a),
  markConversationRead: (...a: unknown[]) => mockSocial.markConversationRead(...a),
}));
jest.mock('@/lib/chat-socket', () => ({
  connectChat: jest.fn(async () => ({
    join: jest.fn(),
    leave: jest.fn(),
    typing: jest.fn(),
    close: jest.fn(),
  })),
}));
jest.mock('@/lib/session/me', () => ({ myUserId: jest.fn(async () => IDS.me) }));
jest.mock('expo-audio', () => ({
  RecordingPresets: { HIGH_QUALITY: {} },
  requestRecordingPermissionsAsync: jest.fn(),
  setAudioModeAsync: jest.fn(),
  useAudioRecorder: () => ({}),
  createAudioPlayer: jest.fn(),
}));
jest.mock('@/components/dating/SwipeCard', () => ({
  SwipeCard: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));
const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('expo-router', () => ({
  router: mockRouter,
  usePathname: () => '/dating',
  useLocalSearchParams: () => ({ conversationId: IDS.convo }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));

import { ApiError } from '@/lib/api/client';
import { DatingOutcomeBanner, DatingOutcomeProvider } from '@/components/dating/outcome';
import { MatchCard } from '@/components/dating/MatchCard';
import DeckScreen from '../app/dating/index';
import ConversationScreen from '../app/messages/[conversationId]';

const wrap = (element: React.ReactElement) => (
  <ThemeProvider>
    <DatingOutcomeProvider>
      <DatingOutcomeBanner />
      {element}
    </DatingOutcomeProvider>
  </ThemeProvider>
);

const ALICE = {
  userId: IDS.alice,
  name: 'Alice',
  bio: null,
  badges: [],
  verified: false,
  photoUrl: null,
  distanceKm: 3,
  relaxed: false,
  openingMoves: [],
};

function refusal(status: number, reason: string, details: Record<string, unknown> = {}) {
  return new ApiError(status, {
    code: 'forbidden',
    message: 'Refused.',
    fieldErrors: [],
    details: { reason, ...details },
  } as ErrorEnvelope);
}

function deckAnswers(options: { backtrackAllowed?: boolean; superswipes?: number } = {}) {
  mockDating.candidates.mockResolvedValue({
    items: [{ userId: IDS.alice, distanceKm: 3, relaxed: false }],
    nextCursor: null,
    reason: null,
  });
  mockDating.swipeStatus.mockResolvedValue({
    likes: { unlimited: false, limit: 25, remaining: 24, resetsAt: null },
    backtrack:
      options.backtrackAllowed === false
        ? { allowed: false, reason: 'plan', undoable: null }
        : { allowed: true, undoable: null },
  });
  mockDating.wallet.mockResolvedValue({
    kinds: [
      {
        kind: 'superswipe',
        available: options.superswipes ?? 2,
        allowance: { granted: true, unlimited: false, limit: 2, resetsAt: null },
        lots: [],
      },
    ],
    ledger: [],
  });
  mockDating.spotlight.mockResolvedValue({
    active: false,
    startsAt: null,
    endsAt: null,
    configured: false,
  });
  mockDating.personCards.mockResolvedValue([ALICE]);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFlags.myFlagsOf.mockImplementation(async (keys: string[]) =>
    Object.fromEntries(keys.map((key) => [key, false])),
  );
});

describe('the deck', () => {
  it('likes with the button, and a mutual like is announced as a match', async () => {
    deckAnswers();
    mockDating.swipe.mockResolvedValue({ mutual: true });
    await render(wrap(<DeckScreen />));

    await fireEvent.press(await screen.findByTestId('deck-like'));

    await waitFor(() => expect(mockDating.swipe).toHaveBeenCalledWith(IDS.alice, 'like'));
    expect(await screen.findByText("It's a match with Alice!")).toBeTruthy();
    expect(screen.getByTestId('see-matches')).toBeTruthy();
  });

  it('keeps the card and says when likes come back when the quota refuses', async () => {
    deckAnswers();
    mockDating.swipe.mockRejectedValue(
      refusal(403, 'quota', { resetsAt: '2026-09-19T00:00:00.000Z' }),
    );
    await render(wrap(<DeckScreen />));

    await fireEvent.press(await screen.findByTestId('deck-like'));

    expect(await screen.findByText(/^Refused\. Likes come back /u)).toBeTruthy();
    // The card is still the one on top: nobody was liked.
    expect(screen.getByTestId('deck-like')).toBeTruthy();
    expect(screen.getByText('Alice')).toBeTruthy();
  });

  it('draws a refused Backtrack as the step’s notice and, with no store, a spent credit as a sentence', async () => {
    mockStore.session = null;
    deckAnswers({ backtrackAllowed: false, superswipes: 0 });
    await render(wrap(<DeckScreen />));

    expect(await screen.findByText('Backtrack is part of a paid plan.')).toBeTruthy();
    expect(screen.queryByTestId('deck-backtrack')).toBeNull();
    expect(screen.getByText('SuperSwipe · none left')).toBeTruthy();
    // SuperSwipes are spent and the wallet has no Note row (0): one sentence each.
    expect(await screen.findAllByTestId('buy-more-unavailable')).toHaveLength(2);
    expect(screen.getAllByText('Buying more is not available in this app right now.')).toHaveLength(
      2,
    );
  });

  it('offers the store’s pack at the store’s price, and a bought pack re-reads the wallet', async () => {
    const listeners = new Set<(event: unknown) => void>();
    const emit = (event: unknown) => {
      for (const listener of listeners) listener(event);
    };
    const buy = jest.fn(async () => undefined);
    mockStore.session = {
      store: 'apple',
      plans: [],
      packs: [
        {
          sku: 'superswipes-3',
          kind: 'superswipe',
          quantity: 3,
          productId: 'jeiger.ss.3',
          displayPrice: '£2.99',
        },
      ],
      subscribe: (listener: (event: unknown) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      buy,
      restore: jest.fn(),
      manage: jest.fn(),
    };
    deckAnswers({ superswipes: 0 });
    await render(wrap(<DeckScreen />));

    await fireEvent.press(await screen.findByTestId('buy-pack-superswipes-3'));
    expect(buy).toHaveBeenCalledWith('jeiger.ss.3');
    expect(screen.getByLabelText('Buy 3 SuperSwipes for £2.99')).toBeTruthy();

    const readsBefore = mockDating.wallet.mock.calls.length;
    emit({
      type: 'settled',
      result: {
        store: 'apple',
        productId: 'jeiger.ss.3',
        kind: 'consumable',
        outcome: 'applied',
        environment: 'production',
        subscription: null,
        consumable: { sku: 'superswipes-3', kind: 'superswipe', quantity: 3 },
        // P102b's field: every parsed store result carries it.
        coins: null,
        finish: true,
      },
    });

    // The new balance is the outcome: the screen re-reads the wallet rather
    // than adding the credits itself.
    await waitFor(() => expect(mockDating.wallet.mock.calls.length).toBeGreaterThan(readsBefore));

    // A store that could not complete the purchase says so where the button is.
    emit({ type: 'failed', message: 'The store could not complete the purchase.' });
    expect(await screen.findByText('The store could not complete the purchase.')).toBeTruthy();
    mockStore.session = null;
  });

  it('says Date Mode is off when the pipeline answers mode', async () => {
    deckAnswers();
    mockDating.candidates.mockResolvedValue({
      refused: true,
      status: 403,
      reason: 'mode',
      message: 'Refused.',
    });
    await render(wrap(<DeckScreen />));
    expect(await screen.findByTestId('dating-mode-off')).toBeTruthy();
  });
});

function datingMatch(overrides: Partial<DatingMatch> = {}): DatingMatch {
  return {
    id: IDS.match,
    otherUserId: IDS.alice,
    status: 'active',
    conversationId: IDS.convo,
    firstMove: { mover: 'them', bypass: false, madeAt: null },
    expiresAt: new Date(Date.now() + (23 * 60 + 12) * 60_000 + 30_000).toISOString(),
    pausedAt: null,
    extend: { count: 0, limit: 1, hours: 24, allowed: false, reason: 'plan' },
    rematch: { count: 0, allowed: false, reason: 'not_expired' },
    chat: { writable: false, lock: 'first_move' },
    counterpartAway: null,
    origin: 'mutual_like',
    originEventId: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('a match card', () => {
  it('says who writes first, counts down, and draws Extend’s refusal as its step', async () => {
    await render(
      wrap(
        <MatchCard
          match={datingMatch()}
          person={ALICE}
          awayLabel={null}
          reportReasons={[]}
          suggestable={false}
          onChanged={jest.fn()}
        />,
      ),
    );
    expect(screen.getByTestId('first-move')).toHaveTextContent('Alice makes the first move.');
    expect(screen.getByTestId('match-countdown')).toHaveTextContent(
      '23 h 12 min left to write first.',
    );
    expect(screen.getByText('Extend is part of a paid plan.')).toBeTruthy();
    expect(screen.queryByTestId('match-suggest-date')).toBeNull();
  });
});

function message(overrides: Partial<Message> = {}): Message {
  return {
    id: '9a000000-0000-4000-8000-0000000000aa',
    conversationId: IDS.convo,
    senderId: IDS.me,
    kind: 'text',
    body: 'Hello',
    attachmentIds: [],
    sentAt: new Date().toISOString(),
    editedAt: null,
    deletedAt: null,
    payload: null,
    ...overrides,
  };
}

function chatAnswers(match: DatingMatch) {
  mockSocial.conversation.mockResolvedValue({
    id: IDS.convo,
    kind: 'match',
    subjectType: 'match',
    subjectId: IDS.match,
    title: null,
    // The wire's shape: the thread screen reads who is in it since TASK-104d (Call).
    participants: [{ userId: IDS.me }, { userId: IDS.alice }],
  });
  mockSocial.messages.mockResolvedValue({ items: [] });
  mockDating.match.mockResolvedValue(match);
  mockDating.personCards.mockResolvedValue([ALICE]);
}

describe('a match chat', () => {
  it('replaces the composer with the lock sentence while the other person must move', async () => {
    chatAnswers(datingMatch());
    await render(wrap(<ConversationScreen />));

    expect(await screen.findByTestId('chat-locked')).toHaveTextContent(
      'Alice makes the first move. You can reply once they have written.',
    );
    expect(screen.queryByTestId('message-input')).toBeNull();
    expect(screen.getByTestId('match-panel')).toBeTruthy();
  });

  it('answers a review warning with “Send anyway”: the same words and token, acknowledged', async () => {
    chatAnswers(
      datingMatch({
        firstMove: { mover: 'you', bypass: false, madeAt: null },
        chat: { writable: true, lock: null },
      }),
    );
    mockSocial.sendMessage
      .mockRejectedValueOnce(
        new ApiError(422, {
          code: 'internal_error',
          message: 'Review.',
          fieldErrors: [],
          details: { reason: 'review_warn' },
        } as ErrorEnvelope),
      )
      .mockResolvedValueOnce(message({ body: 'you are late' }));
    await render(wrap(<ConversationScreen />));

    await fireEvent.changeText(await screen.findByTestId('message-input'), 'you are late');
    await fireEvent.press(screen.getByTestId('message-send'));

    expect(
      await screen.findByText(
        'This message may come across as hurtful. Send it anyway, or edit it first.',
      ),
    ).toBeTruthy();
    await fireEvent.press(screen.getByTestId('send-anyway'));

    await waitFor(() => expect(mockSocial.sendMessage).toHaveBeenCalledTimes(2));
    const [first, second] = mockSocial.sendMessage.mock.calls.map(
      (call) => call[1] as { body: string; clientToken: string; reviewAcknowledged?: boolean },
    );
    expect(second?.body).toBe(first?.body);
    expect(second?.clientToken).toBe(first?.clientToken);
    expect(first?.reviewAcknowledged).toBeUndefined();
    expect(second?.reviewAcknowledged).toBe(true);
    await waitFor(() => expect(screen.queryByTestId('send-anyway')).toBeNull());
  });
});
