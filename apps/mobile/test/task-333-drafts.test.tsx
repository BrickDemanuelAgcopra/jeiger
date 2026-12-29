/**
 * TASK-333 · `INB-2`, `AI-1`: an AI draft of a reply, on the phone.
 *
 * That a draft is asked for by a press and never by opening a screen; that it
 * goes into the reply box and nothing sends it; that words already typed are
 * kept; and that "no draft", a lost answer and a refusal each say so beside the
 * button. The words are the dashboard's. Only the transport is mocked for the
 * draft and the review routes, so the dashboard's own paths are what is asked.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { Conversation, ErrorEnvelope, Message, MyBusiness, Review } from '@jeiger/contracts';

interface Asked {
  readonly path: string;
  readonly method?: string;
  readonly body?: unknown;
}
const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return {
    ...actual,
    // Parsed as the real client does, so a drifted shape fails here.
    api: async (request: Asked, schema: { parse: (value: unknown) => unknown }) =>
      schema.parse(await mockApi(request)),
  };
});
const mockDesk = { myBusinesses: jest.fn(), businessThread: jest.fn() };
jest.mock('@/lib/api/business-desk', () => ({
  myBusinesses: (...a: unknown[]) => mockDesk.myBusinesses(...a),
  businessThread: (...a: unknown[]) => mockDesk.businessThread(...a),
  setThreadStatus: jest.fn(),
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
jest.mock('@/lib/api/flags', () => ({ myFlagsOf: async () => ({ mobile_business: true }) }));
jest.mock('@/lib/chat-socket', () => ({
  connectChat: async () => ({
    join: () => undefined,
    leave: () => undefined,
    close: () => undefined,
  }),
}));
// A thread can hold a voice note, whose player has no native module under Jest.
jest.mock('expo-audio', () => ({ createAudioPlayer: jest.fn() }));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }));

let mockParams: Record<string, unknown> = {};
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), canGoBack: () => true },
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

import { ApiError, NetworkError } from '@/lib/api/client';
import {
  DRAFT_BUTTON,
  NO_DRAFT,
  REVIEW_DRAFT_WORDS,
  THREAD_DRAFT_WORDS,
} from '@/lib/business/draft-copy';
import BusinessThreadScreen from '../app/b/[businessId]/inbox/[conversationId]';
import BusinessReviewsScreen from '../app/b/[businessId]/reviews';

const ID = (n: number): string => `33300000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SHOP = ID(1);
const THREAD = ID(2);
const REVIEW = ID(3);
const CUSTOMER = ID(4);
const COLLEAGUE = ID(5);
const AT = '2026-12-29T09:00:00.000Z';

const DRAFT = 'Sorry about the coffee. The next one is on us.';
const SECOND = 'Thank you for telling us. We have fixed the machine.';

const review: Review = {
  id: REVIEW,
  entityType: 'business',
  entityId: SHOP,
  userId: ID(11),
  rating: 2,
  text: 'Cold coffee.',
  mediaIds: [],
  status: 'published',
  recommended: true,
  helpfulCount: 0,
  votedHelpful: false,
  feedback: [],
  replies: [],
  createdAt: AT,
  updatedAt: AT,
  editedAt: null,
};

function thread(): Conversation {
  const state = { lastReadAt: null, archivedAt: null, mutedUntil: null, leftAt: null };
  return {
    id: THREAD,
    kind: 'user_business',
    businessId: SHOP,
    subjectType: null,
    subjectId: null,
    title: 'Table for ten',
    status: 'new',
    lastMessageAt: AT,
    messageCount: 1,
    participants: [
      { userId: CUSTOMER, role: 'member', ...state },
      { userId: COLLEAGUE, role: 'business', ...state },
    ],
    unreadCount: 1,
    aiSummary: null,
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
    sentAt: AT,
    editedAt: null,
    deletedAt: null,
    payload: null,
  };
}

function refused(status: number, text: string): ApiError {
  return new ApiError(status, {
    code: 'forbidden',
    message: text,
    fieldErrors: [],
    details: {},
  } as unknown as ErrorEnvelope);
}

const posts = (): Asked[] =>
  mockApi.mock.calls.map(([asked]) => asked as Asked).filter((asked) => asked.method === 'POST');

/** What the next `…/reply-draft` answers. */
let onDraft: () => unknown;

async function draw(node: React.ReactElement): Promise<void> {
  await render(<ThemeProvider>{node}</ThemeProvider>);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { businessId: SHOP, conversationId: THREAD };
  onDraft = () => ({ draft: DRAFT, aiAvailable: true });
  mockDesk.myBusinesses.mockResolvedValue([
    {
      id: SHOP,
      name: 'Harbour Shop',
      venueCapable: false,
      permissions: ['permission.inbox.manage', 'permission.business.edit'],
    } as unknown as MyBusiness,
  ]);
  mockDesk.businessThread.mockResolvedValue(thread());
  mockSocial.messages.mockResolvedValue({ items: [message(20, CUSTOMER, 'Are you open?')] });
  mockApi.mockImplementation(async ({ path, method }: Asked) => {
    if (method === 'POST') {
      if (path.endsWith('/reply-draft')) return onDraft();
      throw new Error(`An unexpected write: ${path}`);
    }
    if (path.includes('/summary')) {
      return { aggregate: { rating: 4.3, reviewCount: 1, displayed: true }, feedback: [] };
    }
    return { items: [review], total: 1 };
  });
});

describe('the words', () => {
  it('are the dashboard’s, and the button says the draft is AI’s', () => {
    const web = JSON.parse(
      readFileSync(join(__dirname, '../../business/messages/en.json'), 'utf8'),
    ) as Record<'inbox' | 'reviews', Record<string, string>>;
    expect(DRAFT_BUTTON).toBe(web.inbox['draftWithAi']);
    expect(DRAFT_BUTTON).toBe(web.reviews['draftWithAi']);
    expect(DRAFT_BUTTON).toMatch(/AI/u);
    expect(THREAD_DRAFT_WORDS).toEqual({
      hint: web.inbox['draftHint'],
      ready: web.inbox['draftReady'],
    });
    expect(REVIEW_DRAFT_WORDS).toEqual({
      hint: web.reviews['draftHint'],
      ready: web.reviews['draftReady'],
    });
  });
});

describe('a draft of a review reply', () => {
  const body = `review-${REVIEW}-body`;
  const button = `review-${REVIEW}-draft`;
  const outcome = `review-${REVIEW}-draft-outcome`;

  async function opened(): Promise<void> {
    await draw(<BusinessReviewsScreen />);
    await fireEvent.press(await screen.findByTestId(`review-${REVIEW}-reply`));
  }

  it('is asked for by a press only, fills the box and posts nothing', async () => {
    await opened();
    expect(posts()).toEqual([]);
    expect(screen.getByTestId(`${button}-hint`)).toHaveTextContent(REVIEW_DRAFT_WORDS.hint);

    await fireEvent.press(screen.getByTestId(button));
    expect(await screen.findByTestId(outcome)).toHaveTextContent(REVIEW_DRAFT_WORDS.ready);
    expect(screen.getByTestId(body).props['value']).toBe(DRAFT);
    // The dashboard's route, with no body: the review is named by the address.
    expect(posts()).toEqual([{ method: 'POST', path: `/reviews/${REVIEW}/reply-draft` }]);
  });

  it('still needs an audience and a press on Post reply', async () => {
    await opened();
    await fireEvent.press(screen.getByTestId(button));
    await screen.findByTestId(outcome);
    await fireEvent.press(screen.getByTestId(`review-${REVIEW}-send`));
    expect(await screen.findByText('Choose who will see your reply.')).toBeTruthy();
    expect(posts().filter((asked) => asked.path.endsWith('/replies'))).toEqual([]);
    expect(screen.getByTestId(body).props['value']).toBe(DRAFT);
  });

  it('goes below words already typed, and never replaces them', async () => {
    await opened();
    await fireEvent.changeText(screen.getByTestId(body), 'Hi Ana,');
    await fireEvent.press(screen.getByTestId(button));
    await screen.findByTestId(outcome);
    expect(screen.getByTestId(body).props['value']).toBe(`Hi Ana,\n\n${DRAFT}`);
  });

  it('replaces its own last draft when asked again, while that is untouched', async () => {
    await opened();
    await fireEvent.press(screen.getByTestId(button));
    await waitFor(() => expect(screen.getByTestId(body).props['value']).toBe(DRAFT));
    onDraft = () => ({ draft: SECOND, aiAvailable: true });
    await fireEvent.press(screen.getByTestId(button));
    await waitFor(() => expect(screen.getByTestId(body).props['value']).toBe(SECOND));
    expect(posts()).toHaveLength(2);
  });

  it.each([
    ['no draft is available', { draft: null, aiAvailable: false }],
    ['the answer is another shape', { words: DRAFT }],
  ])('says so when %s, and keeps the box', async (_name, answer) => {
    onDraft = () => answer;
    await opened();
    await fireEvent.changeText(screen.getByTestId(body), 'Half');
    await fireEvent.press(screen.getByTestId(button));
    expect(await screen.findByTestId(outcome)).toHaveTextContent(NO_DRAFT);
    expect(screen.getByTestId(body).props['value']).toBe('Half');
  });

  it('says no draft came back when the answer is lost, and keeps the box', async () => {
    onDraft = () => {
      throw new NetworkError('offline');
    };
    await opened();
    await fireEvent.changeText(screen.getByTestId(body), 'Half');
    await fireEvent.press(screen.getByTestId(button));
    expect(await screen.findByTestId(outcome)).toHaveTextContent(/there is no draft/u);
    expect(screen.getByTestId(body).props['value']).toBe('Half');
  });

  it('gives the API’s own sentence for a refusal', async () => {
    onDraft = () => {
      throw refused(403, 'You may not reply to this review.');
    };
    await opened();
    await fireEvent.press(screen.getByTestId(button));
    expect(await screen.findByTestId(outcome)).toHaveTextContent(
      'You may not reply to this review.',
    );
    expect(screen.getByTestId(body).props['value']).toBe('');
  });
});

describe('a draft of a reply to a thread', () => {
  it('is asked for by a press only, fills the box and sends nothing', async () => {
    await draw(<BusinessThreadScreen />);
    expect(await screen.findByText('Are you open?')).toBeTruthy();
    expect(posts()).toEqual([]);

    await fireEvent.press(screen.getByTestId('thread-draft'));
    expect(await screen.findByTestId('thread-draft-outcome')).toHaveTextContent(
      THREAD_DRAFT_WORDS.ready,
    );
    expect(screen.getByTestId('thread-reply').props['value']).toBe(DRAFT);
    expect(posts()).toEqual([
      { method: 'POST', path: `/businesses/${SHOP}/inbox/${THREAD}/reply-draft` },
    ]);
    expect(mockSocial.sendMessage).not.toHaveBeenCalled();
  });

  it('is sent by Send, as any reply is, once the person has changed it', async () => {
    await draw(<BusinessThreadScreen />);
    await fireEvent.press(await screen.findByTestId('thread-draft'));
    await waitFor(() => expect(screen.getByTestId('thread-reply').props['value']).toBe(DRAFT));
    await fireEvent.changeText(screen.getByTestId('thread-reply'), 'Yes, until ten.');
    mockSocial.sendMessage.mockResolvedValue(message(21, COLLEAGUE, 'Yes, until ten.'));
    await fireEvent.press(screen.getByTestId('thread-send'));
    await waitFor(() =>
      expect(mockSocial.sendMessage).toHaveBeenCalledWith(
        THREAD,
        expect.objectContaining({ body: 'Yes, until ten.' }),
      ),
    );
    expect(mockSocial.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('goes below words already typed', async () => {
    await draw(<BusinessThreadScreen />);
    await fireEvent.changeText(await screen.findByTestId('thread-reply'), 'Hello, ');
    await fireEvent.press(screen.getByTestId('thread-draft'));
    await screen.findByTestId('thread-draft-outcome');
    expect(screen.getByTestId('thread-reply').props['value']).toBe(`Hello,\n\n${DRAFT}`);
  });

  it('asks once while the model is writing, and says it is', async () => {
    const held: { answer?: (value: unknown) => void } = {};
    onDraft = () =>
      new Promise((resolve) => {
        held.answer = resolve;
      });
    await draw(<BusinessThreadScreen />);
    await fireEvent.press(await screen.findByTestId('thread-draft'));
    expect(await screen.findByText('Writing a draft…')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('thread-draft'));
    expect(posts()).toHaveLength(1);

    await act(async () => {
      held.answer?.({ draft: DRAFT, aiAvailable: true });
    });
    await waitFor(() => expect(screen.getByTestId('thread-reply').props['value']).toBe(DRAFT));
  });

  it('says no draft came back when the answer is lost, and keeps the box', async () => {
    onDraft = () => {
      throw new NetworkError('offline');
    };
    await draw(<BusinessThreadScreen />);
    await fireEvent.changeText(await screen.findByTestId('thread-reply'), 'Half');
    await fireEvent.press(screen.getByTestId('thread-draft'));
    expect(await screen.findByTestId('thread-draft-outcome')).toHaveTextContent(
      /there is no draft/u,
    );
    expect(screen.getByTestId('thread-reply').props['value']).toBe('Half');
    expect(mockSocial.sendMessage).not.toHaveBeenCalled();
  });
});
