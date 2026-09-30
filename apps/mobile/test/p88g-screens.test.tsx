/**
 * The screens TASK-088g added (`NOT-1`, `SOC-4`; P88g): the broadcast a push
 * opens, and the Talk board, composer and thread.
 *
 * What is worth proving without a device is **what stands where a form would
 * be** — each of `forumReplyBox`'s and `forumComposerState`'s answers is its
 * own sentence, and a control is drawn only where the API said this viewer
 * may use it — and that **a refusal keeps what somebody typed**, which is the
 * failure P88e found on the web. Detox (`e2e/talk.test.ts`) walks the same
 * screens against a live API.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { ErrorEnvelope, ForumReply, ForumRules, ForumThread } from '@jeiger/contracts';

const mockForum = {
  forumRules: jest.fn(),
  forumBoard: jest.fn(),
  forumThread: jest.fn(),
  forumReplies: jest.fn(),
  forumRepliesUpTo: jest.fn(),
  forumCities: jest.fn(),
  forumCategoryGroups: jest.fn(),
  startThread: jest.fn(),
  replyToThread: jest.fn(),
  editThread: jest.fn(),
  editReply: jest.fn(),
  withdrawThread: jest.fn(),
  withdrawReply: jest.fn(),
  reportPost: jest.fn(),
  forumReportReasons: jest.fn(),
};
// The factory runs before this file's consts, so it names the functions itself
// and each one reads `mockForum` when it is called.
jest.mock('@/lib/api/forum', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/forum')>('@/lib/api/forum');
  const names = [
    'forumRules',
    'forumBoard',
    'forumThread',
    'forumReplies',
    'forumRepliesUpTo',
    'forumCities',
    'forumCategoryGroups',
    'startThread',
    'replyToThread',
    'editThread',
    'editReply',
    'withdrawThread',
    'withdrawReply',
    'reportPost',
    'forumReportReasons',
  ];
  const delegated = Object.fromEntries(
    names.map((name) => [
      name,
      (...a: unknown[]) => (mockForum as Record<string, jest.Mock>)[name]!(...a),
    ]),
  );
  return { ...actual, ...delegated };
});

const mockBroadcast = jest.fn();
jest.mock('@/lib/api/broadcasts', () => ({
  receivedBroadcast: (...a: unknown[]) => mockBroadcast(...a),
}));

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
const mockParams: Record<string, string | undefined> = {};
// Delegated through arrows: a `jest.mock` factory runs before this file's consts.
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockRouter.push(...args),
    replace: (...args: unknown[]) => mockRouter.replace(...args),
    back: (...args: unknown[]) => mockRouter.back(...args),
  },
  usePathname: () => '/talk',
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
import BroadcastScreen from '../app/broadcasts/[broadcastId]';
import BoardScreen from '../app/talk/index';
import NewThreadScreen from '../app/talk/new';
import ThreadScreen from '../app/talk/[threadId]';

const wrap = (element: React.ReactElement) => <ThemeProvider>{element}</ThemeProvider>;
const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const RULES: ForumRules = {
  open: true,
  canPost: true,
  titleMax: 120,
  bodyMax: 4000,
  replyMax: 2000,
};

function thread(overrides: Partial<ForumThread> = {}): ForumThread {
  return {
    id: ID(1),
    city: { id: ID(50), name: 'Toronto', slug: 'toronto' },
    category: { id: ID(60), name: 'Restaurants', slug: 'restaurants' },
    author: { id: ID(70), displayName: 'Ada' },
    title: 'Best ramen?',
    body: 'Where do you go?',
    status: 'published',
    locked: false,
    replyCount: 1,
    canEdit: false,
    canDelete: false,
    canReply: true,
    canReport: true,
    lastActivityAt: '2026-09-25T10:00:00.000Z',
    editedAt: null,
    createdAt: '2026-09-25T09:00:00.000Z',
    ...overrides,
  };
}

function reply(overrides: Partial<ForumReply> = {}): ForumReply {
  return {
    id: ID(2),
    threadId: ID(1),
    author: { id: ID(71), displayName: 'Grace' },
    body: 'Try the one on Queen.',
    status: 'published',
    canEdit: false,
    canDelete: false,
    canReport: true,
    editedAt: null,
    createdAt: '2026-09-25T09:30:00.000Z',
    ...overrides,
  };
}

function refusal(status: number, details: Record<string, unknown>): ApiError {
  return new ApiError(status, {
    code: 'forbidden',
    message: 'Refused.',
    fieldErrors: [],
    details,
  } as unknown as ErrorEnvelope);
}

/** A promise the test settles by hand (the app's lib has no `Promise.withResolvers`). */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let settle: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, resolve: (value) => settle?.(value) };
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockForum.forumRules.mockResolvedValue(RULES);
  mockForum.forumCities.mockResolvedValue({
    cities: [{ id: ID(50), name: 'Toronto' }],
    total: 1,
  });
  mockForum.forumCategoryGroups.mockResolvedValue([
    { kind: 'business', options: [{ id: ID(60), name: 'Restaurants', depth: 0 }] },
  ]);
  mockForum.forumBoard.mockResolvedValue({ items: [thread()], total: 1, sort: 'activity' });
  mockForum.forumThread.mockResolvedValue(thread());
  mockForum.forumRepliesUpTo.mockResolvedValue({ items: [reply()], total: 1 });
  mockForum.forumReportReasons.mockResolvedValue([]);
});

/* ------------------------------------------------------------- broadcast */

describe('the received broadcast', () => {
  const BROADCAST = {
    id: ID(9),
    subjectType: 'event' as const,
    subjectId: ID(8),
    subjectName: 'Harbour cleanup',
    senderName: 'JEIGER Community',
    title: 'Bring gloves',
    body: 'We start at nine.\nMeet by the pier.',
    sentAt: '2026-09-25T08:00:00.000Z',
  };

  it('shows what it was sent — the sender’s name included — and opens its subject', async () => {
    mockParams['broadcastId'] = ID(9);
    mockBroadcast.mockResolvedValue(BROADCAST);
    await render(wrap(<BroadcastScreen />));

    expect(await screen.findByText('Bring gloves')).toBeTruthy();
    expect(screen.getByText('About Harbour cleanup')).toBeTruthy();
    expect(screen.getByTestId('broadcast-from').props.children).toMatch(/^JEIGER Community · /u);
    expect(screen.getByText('We start at nine.\nMeet by the pier.')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('broadcast-subject-link'));
    expect(mockRouter.push).toHaveBeenCalledWith(`/events/${ID(8)}`);
  });

  it('offers nothing to open for a network broadcast — a network has no consumer page (P100b)', async () => {
    mockParams['broadcastId'] = ID(9);
    mockBroadcast.mockResolvedValue({
      ...BROADCAST,
      subjectType: 'network' as const,
      subjectName: 'Harbour Clubs',
    });
    await render(wrap(<BroadcastScreen />));

    expect(await screen.findByText('Bring gloves')).toBeTruthy();
    expect(screen.getByText('From Harbour Clubs')).toBeTruthy();
    expect(screen.queryByTestId('broadcast-subject-link')).toBeNull();
  });

  it('says neither "missing" nor "not yours" apart, and asks a signed-out reader to sign in', async () => {
    mockParams['broadcastId'] = ID(9);
    mockBroadcast.mockResolvedValueOnce(null);
    await render(wrap(<BroadcastScreen />));
    expect(
      await screen.findByText('This broadcast could not be found, or it was not sent to you.'),
    ).toBeTruthy();

    mockBroadcast.mockRejectedValueOnce(refusal(401, {}));
    await render(wrap(<BroadcastScreen />));
    await fireEvent.press(await screen.findByTestId('broadcast-sign-in'));
    expect(mockRouter.push).toHaveBeenCalledWith(
      `/(auth)/login?next=${encodeURIComponent(`/broadcasts/${ID(9)}`)}`,
    );
  });
});

/* ----------------------------------------------------------------- board */

describe('the board', () => {
  it('lists threads and offers the composer where the city’s board is open', async () => {
    await render(wrap(<BoardScreen />));
    expect(await screen.findByText('Best ramen?')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('talk-start'));
    expect(mockRouter.push).toHaveBeenCalledWith('/talk/new');
    await fireEvent.press(screen.getByTestId(`talk-thread-${ID(1)}`));
    expect(mockRouter.push).toHaveBeenCalledWith(`/talk/${ID(1)}`);
  });

  it('says "choose a city" rather than "closed" when no city is chosen, and "closed" for a city', async () => {
    mockForum.forumRules.mockResolvedValue({ ...RULES, open: false, canPost: false });
    await render(wrap(<BoardScreen />));
    expect((await screen.findByTestId('talk-closed')).props.children).toMatch(/Choose a city/u);

    mockParams['city'] = ID(50);
    await render(wrap(<BoardScreen />));
    await waitFor(() => expect(mockForum.forumRules).toHaveBeenLastCalledWith(ID(50)));
    expect((await screen.findByTestId('talk-closed')).props.children).toMatch(
      /not taking new threads/u,
    );
    expect(screen.queryByTestId('talk-start')).toBeNull();
  });

  it('offers a sign-in, never a form, to a reader with no session where the board is open', async () => {
    mockForum.forumRules.mockResolvedValue({ ...RULES, canPost: false });
    await render(wrap(<BoardScreen />));
    expect(await screen.findByTestId('talk-sign-in')).toBeTruthy();
    expect(screen.queryByTestId('talk-start')).toBeNull();
  });

  it('draws a tombstone’s title in the words for what happened to it', async () => {
    mockForum.forumBoard.mockResolvedValue({
      items: [thread({ status: 'removed', title: null, body: null })],
      total: 1,
      sort: 'activity',
    });
    await render(wrap(<BoardScreen />));
    expect(await screen.findByText('Removed by a moderator')).toBeTruthy();
  });
});

/* -------------------------------------------------------------- composer */

describe('the composer', () => {
  it('draws nothing to type into until the chosen city’s rules answer', async () => {
    mockParams['city'] = ID(50);
    mockParams['category'] = ID(60);
    const pending = deferred<ForumRules>();
    mockForum.forumRules.mockReturnValue(pending.promise);
    await render(wrap(<NewThreadScreen />));
    expect(screen.queryByTestId('talk-new-title')).toBeNull();
    pending.resolve(RULES);
    expect(await screen.findByTestId('talk-new-title')).toBeTruthy();
    expect(screen.getByTestId('talk-new-title').props.maxLength).toBe(120);
  });

  it('keeps every field after a refusal, and says how long the allowance lasts', async () => {
    mockParams['city'] = ID(50);
    mockParams['category'] = ID(60);
    mockForum.startThread.mockRejectedValue(
      refusal(403, {
        reason: 'quota',
        max: 3,
        resetsAt: new Date(Date.now() + 90 * 60_000).toISOString(),
      }),
    );
    await render(wrap(<NewThreadScreen />));
    await fireEvent.changeText(await screen.findByTestId('talk-new-title'), 'A title');
    await fireEvent.changeText(screen.getByTestId('talk-new-body'), 'A body');
    await fireEvent.press(screen.getByTestId('talk-new-post'));

    expect((await screen.findByTestId('talk-new-problem')).props.children).toMatch(
      /today's limit of 3\. You can post again in 1 hour 30 minutes\./u,
    );
    expect(screen.getByTestId('talk-new-title').props.value).toBe('A title');
    expect(screen.getByTestId('talk-new-body').props.value).toBe('A body');
    expect(mockForum.startThread).toHaveBeenCalledWith({
      cityId: ID(50),
      categoryId: ID(60),
      title: 'A title',
      body: 'A body',
    });
  });

  it('replaces itself with the thread it posted', async () => {
    mockParams['city'] = ID(50);
    mockParams['category'] = ID(60);
    mockForum.startThread.mockResolvedValue(thread({ id: ID(3) }));
    await render(wrap(<NewThreadScreen />));
    await fireEvent.changeText(await screen.findByTestId('talk-new-title'), 'T');
    await fireEvent.changeText(screen.getByTestId('talk-new-body'), 'B');
    await fireEvent.press(screen.getByTestId('talk-new-post'));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith(`/talk/${ID(3)}`));
  });
});

/* ---------------------------------------------------------------- thread */

describe('the thread', () => {
  beforeEach(() => {
    mockParams['threadId'] = ID(1);
  });

  it('asks the rules for the thread’s own city', async () => {
    await render(wrap(<ThreadScreen />));
    expect(await screen.findByText('Where do you go?')).toBeTruthy();
    expect(mockForum.forumRules).toHaveBeenCalledWith(ID(50));
    expect(screen.getByText('Try the one on Queen.')).toBeTruthy();
  });

  it.each([
    ['locked', { locked: true, canReply: false }, RULES, /locked this thread/u],
    ['gone', { status: 'deleted' as const, canReply: false }, RULES, /withdrawn or removed/u],
    [
      'closed',
      { canReply: false },
      { ...RULES, open: false, canPost: false },
      /not taking replies/u,
    ],
    ['signIn', { canReply: false }, { ...RULES, canPost: false }, /Sign in to reply/u],
  ])('draws the %s sentence where the reply form would be', async (box, overrides, rules, text) => {
    mockForum.forumThread.mockResolvedValue(thread(overrides));
    mockForum.forumRules.mockResolvedValue(rules);
    await render(wrap(<ThreadScreen />));
    expect((await screen.findByTestId(`talk-reply-box-${box}`)).props.children).toMatch(text);
    expect(screen.queryByTestId('talk-reply-body')).toBeNull();
  });

  it('posts a reply, re-reads one more than it showed, and keeps the words on a refusal', async () => {
    await render(wrap(<ThreadScreen />));
    const box = await screen.findByTestId('talk-reply-body');
    await fireEvent.changeText(box, 'Me too');

    mockForum.replyToThread.mockRejectedValueOnce(refusal(403, { reason: 'flag' }));
    await fireEvent.press(screen.getByTestId('talk-reply-send'));
    expect((await screen.findByTestId('talk-reply-problem')).props.children).toBe(
      "This city's board is not taking new posts right now.",
    );
    expect(screen.getByTestId('talk-reply-body').props.value).toBe('Me too');

    mockForum.replyToThread.mockResolvedValueOnce(reply({ id: ID(4) }));
    await fireEvent.press(screen.getByTestId('talk-reply-send'));
    await waitFor(() => expect(mockForum.replyToThread).toHaveBeenLastCalledWith(ID(1), 'Me too'));
    // One reply was on screen; the re-read asks for at least that plus the new one.
    await waitFor(() =>
      expect(mockForum.forumRepliesUpTo).toHaveBeenLastCalledWith(ID(1), expect.any(Number)),
    );
    const wants = mockForum.forumRepliesUpTo.mock.calls.map((call) => call[1] as number);
    expect(Math.max(...wants)).toBeGreaterThanOrEqual(2);
    await waitFor(() => expect(screen.getByTestId('talk-reply-body').props.value).toBe(''));
  });

  it('draws only the controls the API said this viewer may use', async () => {
    mockForum.forumThread.mockResolvedValue(
      thread({ canEdit: true, canDelete: true, canReport: false }),
    );
    mockForum.forumRepliesUpTo.mockResolvedValue({
      items: [reply({ canEdit: false, canDelete: false, canReport: true })],
      total: 1,
    });
    await render(wrap(<ThreadScreen />));
    await screen.findByText('Where do you go?');
    expect(screen.getByTestId(`thread-${ID(1)}-edit`)).toBeTruthy();
    expect(screen.getByTestId(`thread-${ID(1)}-withdraw`)).toBeTruthy();
    expect(screen.queryByTestId(`thread-${ID(1)}-report`)).toBeNull();
    expect(screen.getByTestId(`reply-${ID(2)}-report`)).toBeTruthy();
    expect(screen.queryByTestId(`reply-${ID(2)}-edit`)).toBeNull();
  });

  it('tells the author a thread with replies keeps its page, and lands on the board after', async () => {
    mockForum.forumThread.mockResolvedValue(thread({ canDelete: true }));
    mockForum.withdrawThread.mockResolvedValue(undefined);
    await render(wrap(<ThreadScreen />));
    await fireEvent.press(await screen.findByTestId(`thread-${ID(1)}-withdraw`));
    expect(screen.getByText(/Its page stays, so the replies can still be read/u)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('forum-withdraw-confirm'));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/talk?done=withdrawn'));
  });

  it('files a report as `other` with a required note when nothing is catalogued', async () => {
    mockForum.reportPost.mockResolvedValue({ caseId: ID(5) });
    await render(wrap(<ThreadScreen />));
    await fireEvent.press(await screen.findByTestId(`reply-${ID(2)}-report`));
    const send = await screen.findByTestId('forum-report-send');
    await waitFor(() => expect(mockForum.forumReportReasons).toHaveBeenCalled());
    expect(send.props.accessibilityState?.disabled ?? send.props.disabled).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('forum-report-note'), 'Spam link');
    await fireEvent.press(screen.getByTestId('forum-report-send'));
    await waitFor(() =>
      expect(mockForum.reportPost).toHaveBeenCalledWith('reply', ID(2), {
        reason: 'other',
        note: 'Spam link',
      }),
    );
    expect(await screen.findByTestId('forum-report-filed')).toBeTruthy();
  });
});
