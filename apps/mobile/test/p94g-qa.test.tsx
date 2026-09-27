/**
 * Q&A, the AI answer and voice search on the phone — the screens (TASK-094g,
 * `QA-1`, `SRCH-2`).
 *
 * What the phone decides, and nothing the API decides: that `business_qa` off
 * is one sentence and a category without Q&A replaces the composer with the
 * reason; which controls a question and an answer offer (drawn through
 * `qaQuestionControls`/`qaAnswerControls`, swept here over the rendered cards);
 * that every write re-reads rather than patching; that the AI answer is asked
 * **only** on a press and its "no answer" is a sentence while a grounded one
 * shows its sources; that the question a push opens is read by its id; and
 * that the voice button asks the microphone on the press, words a refused
 * recording, never searches silence, and deletes the recording whatever the
 * API answered.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { QaAnswer, QaQuestion } from '@jeiger/contracts';

const QA_FUNCTIONS = [
  'qaRules',
  'qaQuestions',
  'qaQuestionsUpTo',
  'qaQuestion',
  'askQuestion',
  'answerQuestion',
  'voteQaAnswer',
  'followQaQuestion',
  'qaReportReasons',
  'reportQaPost',
  'askAi',
] as const;
const mockQa = Object.fromEntries(QA_FUNCTIONS.map((name) => [name, jest.fn()])) as Record<
  (typeof QA_FUNCTIONS)[number],
  jest.Mock
>;
jest.mock('@/lib/api/qa', () => ({
  ...Object.fromEntries(
    [
      'qaRules',
      'qaQuestions',
      'qaQuestionsUpTo',
      'qaQuestion',
      'askQuestion',
      'answerQuestion',
      'voteQaAnswer',
      'followQaQuestion',
      'qaReportReasons',
      'reportQaPost',
      'askAi',
    ].map((name) => [
      name,
      (...args: unknown[]) =>
        (mockQa as Record<string, (...a: unknown[]) => unknown>)[name]?.(...args),
    ]),
  ),
  QA_PAGE_SIZE: 10,
}));

const mockDiscovery = { business: jest.fn(), voiceSearch: jest.fn() };
jest.mock('@/lib/api/discovery', () => ({
  business: (...a: unknown[]) => mockDiscovery.business(...a),
  voiceSearch: (...a: unknown[]) => mockDiscovery.voiceSearch(...a),
}));

const mockSignedIn = { value: true };
jest.mock('@/lib/session/session-store', () => ({
  sessionState: () => ({
    tokens: mockSignedIn.value ? { accessToken: 'a', refreshToken: 'r' } : null,
  }),
}));

const mockRecorder = {
  prepareToRecordAsync: jest.fn(async () => undefined),
  record: jest.fn(),
  stop: jest.fn(async () => undefined),
  uri: 'file:///cache/recording.m4a' as string | null,
};
const mockPermission = { granted: true };
jest.mock('expo-audio', () => ({
  RecordingPresets: { HIGH_QUALITY: {} },
  requestRecordingPermissionsAsync: jest.fn(async () => ({ granted: mockPermission.granted })),
  setAudioModeAsync: jest.fn(async () => undefined),
  useAudioRecorder: () => mockRecorder,
}));
const mockDeleted: string[] = [];
jest.mock('expo-file-system', () => ({
  File: class {
    readonly exists = true;
    readonly mockUri: string;
    constructor(at: string) {
      this.mockUri = at;
    }
    delete(): void {
      mockDeleted.push(this.mockUri);
    }
  },
}));

const mockRouter = { push: jest.fn() };
const mockParams: Record<string, string | undefined> = {};
// Delegated through arrows: a `jest.mock` factory runs before this file's consts.
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockRouter.push(...args) },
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
import { VoiceSearchButton } from '@/components/search/VoiceSearchButton';
import { QA_AI_COPY, QA_COPY, VOICE_COPY } from '@/lib/qa-copy';
import BusinessQaScreen from '../app/biz/[slug]/qa/index';
import QaQuestionScreen from '../app/biz/[slug]/qa/[questionId]';

const ID = (n: number): string => `9a888888-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BUSINESS = ID(100);
const LISTING = { id: BUSINESS, slug: 'nori-ramen', name: 'Nori Ramen' };
const RULES = { canAsk: true, questionMax: 500, answerMax: 2_000 };

async function draw(node: React.ReactElement): Promise<void> {
  await render(<ThemeProvider>{node}</ThemeProvider>);
}

function answer(n: number, overrides: Partial<QaAnswer> = {}): QaAnswer {
  return {
    id: ID(n),
    questionId: ID(1),
    author: { id: ID(300), displayName: 'The owner', roleLabel: 'Owner', isOwner: true },
    body: 'Yes, round the back.',
    status: 'published',
    helpfulCount: 2,
    votedHelpful: false,
    canEdit: false,
    canDelete: false,
    canModerate: false,
    canVote: true,
    editedAt: null,
    createdAt: '2026-09-02T10:00:00.000Z',
    ...overrides,
  };
}

function question(n: number, overrides: Partial<QaQuestion> = {}): QaQuestion {
  return {
    id: ID(n),
    businessId: BUSINESS,
    author: { id: ID(200), displayName: 'Ana', roleLabel: null, isOwner: false },
    body: `Is there parking ${String(n)}?`,
    status: 'published',
    answerCount: 1,
    followedByViewer: false,
    canEdit: false,
    canDelete: false,
    canModerate: false,
    canAnswer: true,
    editedAt: null,
    createdAt: '2026-09-01T10:00:00.000Z',
    answers: [answer(50)],
    ...overrides,
  };
}

function page(items: QaQuestion[], hasMore = false) {
  return { items, total: items.length, hasMore };
}

beforeEach(() => {
  for (const fn of Object.values(mockQa)) fn.mockReset();
  mockDiscovery.business.mockReset().mockResolvedValue(LISTING);
  mockDiscovery.voiceSearch.mockReset();
  mockRouter.push.mockReset();
  mockSignedIn.value = true;
  mockPermission.granted = true;
  mockRecorder.uri = 'file:///cache/recording.m4a';
  mockDeleted.length = 0;
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockParams['slug'] = 'nori-ramen';
  mockQa.qaRules.mockResolvedValue(RULES);
  mockQa.qaQuestionsUpTo.mockResolvedValue(page([question(1)]));
});

describe('the Q&A tab', () => {
  it('is one sentence when `business_qa` is off, and asks no model on the way', async () => {
    mockQa.qaRules.mockResolvedValue({
      refused: true,
      status: 503,
      reason: undefined,
      message: '',
    });
    await draw(<BusinessQaScreen />);
    await waitFor(() =>
      expect(screen.getByTestId('qa-no-section')).toHaveTextContent(QA_COPY.noSection),
    );
    expect(mockQa.askAi).not.toHaveBeenCalled();
  });

  it('replaces the composer with the reason when the category takes no questions', async () => {
    mockQa.qaRules.mockResolvedValue({ ...RULES, canAsk: false });
    await draw(<BusinessQaScreen />);
    await waitFor(() => expect(screen.getByTestId('qa-category-off')).toBeTruthy());
    expect(screen.queryByTestId('qa-ask-input')).toBeNull();
    // What people asked before is still listed.
    expect(screen.getByTestId(`qa-question-${ID(1)}`)).toBeTruthy();
  });

  it('asks, then re-reads every page shown rather than patching the list', async () => {
    mockQa.askQuestion.mockResolvedValue(question(2));
    await draw(<BusinessQaScreen />);
    await waitFor(() => expect(screen.getByTestId('qa-ask-input')).toBeTruthy());
    expect(mockQa.qaQuestionsUpTo).toHaveBeenCalledWith(BUSINESS, { sort: 'helpful', pages: 1 });

    await fireEvent.changeText(screen.getByTestId('qa-ask-input'), 'Do you take cards?');
    await fireEvent.press(screen.getByTestId('qa-ask-submit'));
    await waitFor(() =>
      expect(mockQa.askQuestion).toHaveBeenCalledWith(BUSINESS, 'Do you take cards?'),
    );
    await waitFor(() => expect(mockQa.qaQuestionsUpTo).toHaveBeenCalledTimes(2));
  });

  it('keeps what was written when the ask is refused', async () => {
    mockQa.askQuestion.mockRejectedValue(
      new ApiError(429, {
        code: 'rate_limited',
        message: 'You have asked enough for today.',
        fieldErrors: [],
      }),
    );
    await draw(<BusinessQaScreen />);
    await waitFor(() => expect(screen.getByTestId('qa-ask-input')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('qa-ask-input'), 'Do you take cards?');
    await fireEvent.press(screen.getByTestId('qa-ask-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('qa-ask-problem')).toHaveTextContent(
        'You have asked enough for today.',
      ),
    );
    expect(screen.getByTestId('qa-ask-input')).toHaveProp('value', 'Do you take cards?');
  });

  it('draws the owner indicator, votes then re-reads, and follows then re-reads', async () => {
    mockQa.voteQaAnswer.mockResolvedValue(3);
    mockQa.followQaQuestion.mockResolvedValue(undefined);
    await draw(<BusinessQaScreen />);
    await waitFor(() => expect(screen.getByTestId(`qa-owner-badge-${ID(50)}`)).toBeTruthy());

    await fireEvent.press(screen.getByTestId(`qa-vote-${ID(50)}`));
    await waitFor(() => expect(mockQa.voteQaAnswer).toHaveBeenCalledWith(ID(50), true));
    await waitFor(() => expect(mockQa.qaQuestionsUpTo).toHaveBeenCalledTimes(2));

    await fireEvent.press(screen.getByTestId(`qa-follow-${ID(1)}`));
    await waitFor(() => expect(mockQa.followQaQuestion).toHaveBeenCalledWith(ID(1), true));
    await waitFor(() => expect(mockQa.qaQuestionsUpTo).toHaveBeenCalledTimes(3));
  });

  it('offers exactly the controls the contracts rule allows', async () => {
    mockQa.qaQuestionsUpTo.mockResolvedValue(
      page([
        // Mine: no Report; my own answer: no vote, no Report.
        question(1, { canEdit: true, answers: [answer(51, { canEdit: true, canVote: false })] }),
        // A tombstone: no Follow, no Report.
        question(2, { body: null, status: 'removed', canAnswer: false, answers: [] }),
        // Somebody else's, with more answers than the list carries.
        question(3, { answerCount: 4 }),
      ]),
    );
    await draw(<BusinessQaScreen />);
    await waitFor(() => expect(screen.getByTestId(`qa-question-${ID(3)}`)).toBeTruthy());

    expect(screen.queryByTestId(`qa-report-question-${ID(1)}`)).toBeNull();
    expect(screen.getByTestId(`qa-follow-${ID(1)}`)).toBeTruthy();
    expect(screen.queryByTestId(`qa-vote-${ID(51)}`)).toBeNull();
    expect(screen.queryByTestId(`qa-report-answer-${ID(51)}`)).toBeNull();

    expect(screen.queryByTestId(`qa-follow-${ID(2)}`)).toBeNull();
    expect(screen.queryByTestId(`qa-report-question-${ID(2)}`)).toBeNull();
    expect(screen.queryByTestId(`qa-answer-toggle-${ID(2)}`)).toBeNull();
    expect(screen.getByText('This question was removed by Trust & Safety.')).toBeTruthy();

    expect(screen.getByTestId(`qa-report-question-${ID(3)}`)).toBeTruthy();
    expect(screen.getByTestId(`qa-see-all-${ID(3)}`)).toHaveTextContent('See all 4 answers');
    await fireEvent.press(screen.getByTestId(`qa-see-all-${ID(3)}`));
    expect(mockRouter.push).toHaveBeenCalledWith(`/biz/nori-ramen/qa/${ID(3)}`);
  });

  it('draws no AI panel, composer, Follow or Report for a signed-out reader', async () => {
    mockSignedIn.value = false;
    mockQa.qaQuestionsUpTo.mockResolvedValue(page([question(1, { canAnswer: false })]));
    await draw(<BusinessQaScreen />);
    await waitFor(() => expect(screen.getByText(QA_COPY.signInToAsk)).toBeTruthy());
    expect(screen.queryByTestId('qa-ai')).toBeNull();
    expect(screen.queryByTestId(`qa-follow-${ID(1)}`)).toBeNull();
    expect(screen.queryByTestId(`qa-report-question-${ID(1)}`)).toBeNull();
  });
});

describe('the AI answer', () => {
  it('is asked only on a press; "no answer" is a sentence', async () => {
    mockQa.askAi.mockResolvedValue({ available: false, answer: null, citations: [] });
    await draw(<BusinessQaScreen />);
    await waitFor(() => expect(screen.getByTestId('qa-ai-input')).toBeTruthy());
    expect(mockQa.askAi).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId('qa-ai-input'), 'Open on Sunday?');
    await fireEvent.press(screen.getByTestId('qa-ai-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('qa-ai-unavailable')).toHaveTextContent(QA_AI_COPY.unavailable),
    );
    expect(mockQa.askAi).toHaveBeenCalledWith(BUSINESS, 'Open on Sunday?');
  });

  it('shows a grounded answer with the words it came from', async () => {
    mockQa.askAi.mockResolvedValue({
      available: true,
      answer: 'Yes, from noon.',
      citations: [{ kind: 'listing', id: null, excerpt: 'Sun 12:00–22:00' }],
    });
    await draw(<BusinessQaScreen />);
    await waitFor(() => expect(screen.getByTestId('qa-ai-input')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('qa-ai-input'), 'Open on Sunday?');
    await fireEvent.press(screen.getByTestId('qa-ai-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('qa-ai-answer')).toHaveTextContent(/Yes, from noon\./u),
    );
    expect(screen.getByTestId('qa-ai-answer')).toHaveTextContent(
      /From the listing · “Sun 12:00–22:00”/u,
    );
  });
});

describe('the question a push opens', () => {
  it('reads the question by its id and bounds the answer by the listing’s rules', async () => {
    mockParams['questionId'] = ID(1);
    mockQa.qaQuestion.mockResolvedValue(question(1, { answerCount: 4 }));
    await draw(<QaQuestionScreen />);
    await waitFor(() => expect(screen.getByTestId(`qa-question-${ID(1)}`)).toBeTruthy());
    expect(mockQa.qaQuestion).toHaveBeenCalledWith(ID(1));
    expect(mockQa.qaRules).toHaveBeenCalledWith(BUSINESS);
    // Every answer is here: no "see all".
    expect(screen.queryByTestId(`qa-see-all-${ID(1)}`)).toBeNull();
  });

  it('offers no answer composer when the rules cannot be read', async () => {
    mockParams['questionId'] = ID(1);
    mockQa.qaQuestion.mockResolvedValue(question(1));
    mockQa.qaRules.mockResolvedValue(null);
    await draw(<QaQuestionScreen />);
    await waitFor(() => expect(screen.getByTestId(`qa-question-${ID(1)}`)).toBeTruthy());
    expect(screen.queryByTestId(`qa-answer-toggle-${ID(1)}`)).toBeNull();
  });

  it('is one sentence for a question that is gone, and never asks for a bad id', async () => {
    mockParams['questionId'] = 'not-an-id';
    await draw(<QaQuestionScreen />);
    await waitFor(() => expect(screen.getByTestId('qa-question-missing')).toBeTruthy());
    expect(mockQa.qaQuestion).not.toHaveBeenCalled();
  });
});

describe('the voice button', () => {
  async function recordAndStop(): Promise<void> {
    await fireEvent.press(screen.getByTestId('voice-search'));
    await waitFor(() => expect(mockRecorder.record).toHaveBeenCalled());
    await fireEvent.press(screen.getByTestId('voice-search'));
  }

  beforeEach(() => {
    mockRecorder.record.mockClear();
    mockRecorder.stop.mockClear();
  });

  it('hands a transcript over and deletes the recording', async () => {
    const onResult = jest.fn();
    mockDiscovery.voiceSearch.mockResolvedValue({ text: 'ramen', interpretation: null });
    await draw(<VoiceSearchButton onResult={onResult} />);
    await recordAndStop();
    await waitFor(() =>
      expect(onResult).toHaveBeenCalledWith({ text: 'ramen', interpretation: null }),
    );
    expect(mockDiscovery.voiceSearch).toHaveBeenCalledWith('file:///cache/recording.m4a');
    expect(mockDeleted).toEqual(['file:///cache/recording.m4a']);
  });

  it('never searches silence', async () => {
    const onResult = jest.fn();
    mockDiscovery.voiceSearch.mockResolvedValue({ text: '  ', interpretation: null });
    await draw(<VoiceSearchButton onResult={onResult} />);
    await recordAndStop();
    await waitFor(() =>
      expect(screen.getByTestId('voice-search-status')).toHaveTextContent(VOICE_COPY.heardNothing),
    );
    expect(onResult).not.toHaveBeenCalled();
  });

  it('words a refused recording by status and still deletes it', async () => {
    mockDiscovery.voiceSearch.mockRejectedValue(
      new ApiError(503, {
        code: 'internal_error',
        message: 'An unexpected error occurred.',
        fieldErrors: [],
      }),
    );
    await draw(<VoiceSearchButton onResult={jest.fn()} />);
    await recordAndStop();
    await waitFor(() =>
      expect(screen.getByTestId('voice-search-status')).toHaveTextContent(
        /not available right now/u,
      ),
    );
    expect(mockDeleted).toEqual(['file:///cache/recording.m4a']);
  });

  it('records nothing without the microphone', async () => {
    mockPermission.granted = false;
    await draw(<VoiceSearchButton onResult={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('voice-search'));
    await waitFor(() =>
      expect(screen.getByTestId('voice-search-status')).toHaveTextContent(VOICE_COPY.noMicrophone),
    );
    expect(mockRecorder.record).not.toHaveBeenCalled();
    expect(mockDiscovery.voiceSearch).not.toHaveBeenCalled();
  });
});
