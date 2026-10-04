/**
 * Bee and the experiment arms on the phone — the screens (TASK-105e ·
 * `DATE-7`, `FLAG-1`; ADR-160 §7, ADR-161), with the API mocked at the modules
 * the screens import:
 *
 * - **People:** the invitation sits above the deck only where Bee is offered;
 *   a Bee failure leaves the deck standing.
 * - **Bee:** "not open to you" asks no proposals and draws no question; the
 *   questionnaire's picks — one option, several, a scale point — are sent in
 *   the questions' order, a refusal of `answers.N` lands on the question sent
 *   N-th and keeps every pick, and the proposals are asked only once the
 *   questionnaire is complete; Accept is named with the person and its answer
 *   is the section's outcome; a waiting card has no buttons.
 * - **Liked You:** the `list` arm lays the blurred tiles out as rows and posts
 *   the exposure once; no arm or nobody drawn posts nothing.
 * - **Suggest a Date:** `hidden` holds the button back (and is exposed where an
 *   active match is drawn), no arm keeps today's button and posts nothing, and
 *   no arm widens the flag.
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type {
  BeeAnswer,
  BeeHome,
  BeeProposal,
  DatingMatch,
  ErrorEnvelope,
} from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

const IDS = {
  alice: '9c000000-0000-4000-8000-000000000002',
  ben: '9c000000-0000-4000-8000-000000000003',
  match: '9c000000-0000-4000-8000-000000000004',
  convo: '9c000000-0000-4000-8000-000000000005',
  proposal: '9c000000-0000-4000-8000-000000000006',
};

const mockDating = {
  candidates: jest.fn(),
  swipeStatus: jest.fn(),
  wallet: jest.fn(),
  spotlight: jest.fn(),
  personCards: jest.fn(),
  likedYou: jest.fn(),
  matches: jest.fn(),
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
    likedYou: (...a: unknown[]) => mockDating.likedYou(...a),
    matches: (...a: unknown[]) => mockDating.matches(...a),
    userReportReasons: async () => [],
  };
});
const mockBee = {
  beeHome: jest.fn(),
  beeProposals: jest.fn(),
  saveBeeAnswers: jest.fn(),
  respondToBee: jest.fn(),
};
jest.mock('@/lib/api/bee', () => ({
  beeHome: (...a: unknown[]) => mockBee.beeHome(...a),
  beeProposals: (...a: unknown[]) => mockBee.beeProposals(...a),
  saveBeeAnswers: (...a: unknown[]) => mockBee.saveBeeAnswers(...a),
  respondToBee: (...a: unknown[]) => mockBee.respondToBee(...a),
}));
const mockExperiments = { myArmOf: jest.fn(), postExposure: jest.fn() };
jest.mock('@/lib/api/experiments', () => ({
  myArmOf: (...a: unknown[]) => mockExperiments.myArmOf(...a),
  postExposure: (...a: unknown[]) => mockExperiments.postExposure(...a),
}));
const mockFlags = { myFlagsOf: jest.fn() };
jest.mock('@/lib/api/flags', () => ({ myFlagsOf: (...a: unknown[]) => mockFlags.myFlagsOf(...a) }));
jest.mock('@/lib/api/discovery', () => ({ catalogOptions: jest.fn(async () => []) }));
jest.mock('@/lib/api/location', () => ({ reportLocationFix: jest.fn(async () => undefined) }));
jest.mock('@/lib/billing/store-session', () => ({ storeSession: async () => null }));
jest.mock('@/lib/dating/device-location', () => ({
  deviceLocation: { requestPermission: async () => false, currentFix: async () => null },
}));
jest.mock('@/components/dating/SwipeCard', () => ({
  SwipeCard: ({ children }: { children: React.ReactNode }) => children,
}));
const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('expo-router', () => ({
  router: {
    push: (...a: unknown[]) => mockRouter.push(...a),
    replace: (...a: unknown[]) => mockRouter.replace(...a),
  },
  usePathname: () => '/dating',
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));

import { ApiError } from '@/lib/api/client';
import { DatingOutcomeBanner, DatingOutcomeProvider } from '@/components/dating/outcome';
import BeeScreen from '../app/dating/bee';
import DeckScreen from '../app/dating/index';
import LikedYouScreen from '../app/dating/liked-you';
import MatchesScreen from '../app/dating/matches';

const wrap = (element: React.ReactElement) => (
  <ThemeProvider>
    <DatingOutcomeProvider>
      <DatingOutcomeBanner />
      {element}
    </DatingOutcomeProvider>
  </ThemeProvider>
);

const card = (userId: string, name: string) => ({
  userId,
  name,
  bio: null,
  badges: [],
  verified: false,
  photoUrl: null,
  distanceKm: null,
  relaxed: false,
  openingMoves: [],
});
const AT = '2026-10-04T12:00:00.000Z';
const LATER = '2026-10-05T12:00:00.000Z';

const QUESTIONS: Extract<BeeHome, { offered: true }>['questions'] = [
  {
    key: 'weekend',
    kind: 'single',
    prompt: { en: 'Your weekend?', es: '¿Tu fin de semana?' },
    options: [
      { key: 'hike', labels: { en: 'A hike' } },
      { key: 'read', labels: { en: 'A book' } },
    ],
    required: true,
    scale: null,
  },
  {
    key: 'cuisines',
    kind: 'multi',
    prompt: { en: 'Food you love' },
    options: [
      { key: 'thai', labels: { en: 'Thai' } },
      { key: 'ramen', labels: { en: 'Ramen' } },
    ],
    required: false,
    scale: null,
  },
  {
    key: 'outdoors',
    kind: 'scale',
    prompt: { en: 'How outdoorsy?' },
    options: [],
    required: true,
    scale: { min: 1, max: 5 },
  },
];

const home = (complete: boolean, answers: BeeAnswer[] = []): BeeHome => ({
  offered: true,
  questions: QUESTIONS,
  answers,
  complete,
});

const proposal = (overrides: Partial<BeeProposal> = {}): BeeProposal => ({
  id: IDS.proposal,
  counterpartId: IDS.ben,
  reason: 'You both like the outdoors.',
  rankedBy: 'model',
  status: 'open',
  myDecision: 'pending',
  matchId: null,
  expiresAt: LATER,
  createdAt: AT,
  ...overrides,
});

function datingMatch(overrides: Partial<DatingMatch> = {}): DatingMatch {
  return {
    id: IDS.match,
    otherUserId: IDS.alice,
    status: 'active',
    conversationId: IDS.convo,
    firstMove: { mover: 'either', bypass: false, madeAt: null },
    expiresAt: LATER,
    pausedAt: null,
    extend: { count: 0, limit: 1, hours: 24, allowed: true },
    rematch: { count: 0, allowed: false, reason: 'not_expired' },
    chat: { writable: true, lock: null },
    counterpartAway: null,
    origin: 'mutual_like',
    originEventId: null,
    createdAt: AT,
    ...overrides,
  } as DatingMatch;
}

function deckAnswers(): void {
  mockDating.candidates.mockResolvedValue({
    items: [{ userId: IDS.alice, distanceKm: 3, relaxed: false }],
    nextCursor: null,
    reason: null,
  });
  mockDating.swipeStatus.mockResolvedValue(null);
  mockDating.wallet.mockResolvedValue(null);
  mockDating.spotlight.mockResolvedValue(null);
  mockDating.personCards.mockResolvedValue([card(IDS.alice, 'Alice')]);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFlags.myFlagsOf.mockImplementation(async (keys: string[]) =>
    Object.fromEntries(keys.map((key) => [key, true])),
  );
  mockExperiments.myArmOf.mockResolvedValue(null);
  mockExperiments.postExposure.mockResolvedValue({ surface: 'liked_you_layout', variant: null });
});

describe('People', () => {
  it('invites to Bee above the deck where Bee is offered', async () => {
    deckAnswers();
    mockBee.beeHome.mockResolvedValue(home(false));
    await render(wrap(<DeckScreen />));

    const invite = await screen.findByTestId('bee-invite');
    expect(within(invite).getByText("Answer Bee's questions")).toBeTruthy();
    expect(await screen.findByTestId('deck-like')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('bee-invite-open'));
    expect(mockRouter.push).toHaveBeenCalledWith('/dating/bee');
  });

  it('draws the deck alone outside the pilot, and when Bee cannot be read', async () => {
    deckAnswers();
    mockBee.beeHome.mockResolvedValueOnce({ offered: false });
    const first = await render(wrap(<DeckScreen />));
    expect(await screen.findByTestId('deck-like')).toBeTruthy();
    expect(screen.queryByTestId('bee-invite')).toBeNull();
    await first.unmount();

    mockBee.beeHome.mockRejectedValueOnce(new Error('down'));
    await render(wrap(<DeckScreen />));
    expect(await screen.findByTestId('deck-like')).toBeTruthy();
    expect(screen.queryByTestId('bee-invite')).toBeNull();
  });
});

describe('Bee', () => {
  it('says the pilot is not open, asking no proposals and drawing no question', async () => {
    mockBee.beeHome.mockResolvedValue({ offered: false });
    await render(wrap(<BeeScreen />));
    expect(await screen.findByTestId('bee-not-offered')).toHaveTextContent(
      /^Bee is an invite-only pilot/,
    );
    expect(screen.queryByTestId('bee-questionnaire')).toBeNull();
    expect(mockBee.beeProposals).not.toHaveBeenCalled();
  });

  it('sends the picks in the questions’ order, and keeps them when a save is refused', async () => {
    mockBee.beeHome.mockResolvedValue(home(false));
    // The optional question is left out, so `answers.1` is the scale — the second sent, third drawn.
    mockBee.saveBeeAnswers.mockRejectedValueOnce(
      new ApiError(422, {
        code: 'validation_failed',
        message: 'Some answers do not fit.',
        fieldErrors: [],
        details: {
          fieldErrors: [{ field: 'answers.1.value', message: 'Pick a point from 1 to 5.' }],
        },
      } as ErrorEnvelope),
    );
    await render(wrap(<BeeScreen />));

    expect(await screen.findByTestId('bee-incomplete')).toBeTruthy();
    expect(mockBee.beeProposals).not.toHaveBeenCalled();
    expect(screen.getByTestId('bee-missing')).toHaveTextContent(
      '2 required questions are unanswered.',
    );

    await fireEvent.press(screen.getByRole('radio', { name: 'A hike' }));
    await fireEvent.press(
      within(screen.getByTestId('bee-question-outdoors')).getByRole('radio', { name: '4' }),
    );
    expect(screen.queryByTestId('bee-missing')).toBeNull();
    await fireEvent.press(screen.getByTestId('bee-save'));

    await waitFor(() =>
      expect(mockBee.saveBeeAnswers).toHaveBeenCalledWith([
        { questionKey: 'weekend', value: ['hike'] },
        { questionKey: 'outdoors', value: 4 },
      ]),
    );
    expect(await screen.findByTestId('bee-error-outdoors')).toHaveTextContent(
      'Pick a point from 1 to 5.',
    );
    expect(screen.queryByTestId('bee-error-cuisines')).toBeNull();
    expect(screen.getByTestId('bee-save-refused')).toHaveTextContent('Some answers do not fit.');
    // Every pick is still there.
    expect(screen.getByRole('radio', { name: 'A hike' })).toBeSelected();

    // Several options, in the order picked, between the two others.
    mockBee.saveBeeAnswers.mockResolvedValueOnce(home(true));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Ramen' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Thai' }));
    await fireEvent.press(screen.getByTestId('bee-save'));
    await waitFor(() =>
      expect(mockBee.saveBeeAnswers).toHaveBeenLastCalledWith([
        { questionKey: 'weekend', value: ['hike'] },
        { questionKey: 'cuisines', value: ['ramen', 'thai'] },
        { questionKey: 'outdoors', value: 4 },
      ]),
    );
    expect(await screen.findByTestId('bee-saved')).toHaveTextContent('Your answers are saved.');
  });

  it('asks for the proposals once complete; Accept is named with the person and its answer is the outcome', async () => {
    mockBee.beeHome.mockResolvedValue(
      home(true, [
        { questionKey: 'weekend', value: ['hike'] },
        { questionKey: 'outdoors', value: 3 },
      ]),
    );
    mockBee.beeProposals.mockResolvedValue({
      day: '2026-10-04',
      items: [proposal()],
      reason: null,
    });
    mockDating.personCards.mockResolvedValue([card(IDS.ben, 'Ben')]);
    mockBee.respondToBee.mockResolvedValueOnce({
      proposal: proposal({ myDecision: 'accepted' }),
      matched: false,
    });
    await render(wrap(<BeeScreen />));

    expect(await screen.findByTestId('bee-complete')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'A hike' })).toBeSelected();
    expect(await screen.findByTestId('bee-why')).toHaveTextContent(
      'Bee: You both like the outdoors.',
    );
    expect(screen.getByLabelText('Decline Ben')).toBeTruthy();

    mockBee.beeProposals.mockResolvedValue({
      day: '2026-10-04',
      items: [proposal({ myDecision: 'accepted' })],
      reason: null,
    });
    await fireEvent.press(screen.getByLabelText('Accept Ben'));

    await waitFor(() => expect(mockBee.respondToBee).toHaveBeenCalledWith(IDS.proposal, 'accept'));
    expect(
      await screen.findByText("You accepted Ben. If they accept too, it's a match."),
    ).toBeTruthy();
    expect(await screen.findByTestId('bee-step-waiting')).toHaveTextContent(
      'You said yes. Waiting for Ben.',
    );
    expect(screen.queryByLabelText('Accept Ben')).toBeNull();
  });

  it('announces a match, and says why there is nobody to draw', async () => {
    mockBee.beeHome.mockResolvedValue(home(true));
    mockBee.beeProposals.mockResolvedValueOnce({
      day: '2026-10-04',
      items: [proposal({ reason: null, rankedBy: 'answers' })],
      reason: null,
    });
    mockDating.personCards.mockResolvedValue([card(IDS.ben, 'Ben')]);
    mockBee.respondToBee.mockResolvedValueOnce({
      proposal: proposal({ status: 'matched', myDecision: 'accepted', matchId: IDS.match }),
      matched: true,
    });
    mockBee.beeProposals.mockResolvedValue({ day: '2026-10-04', items: [], reason: 'no_location' });
    await render(wrap(<BeeScreen />));

    expect(await screen.findByTestId('bee-why')).toHaveTextContent(
      'Proposed because your answers are alike.',
    );
    await fireEvent.press(screen.getByLabelText('Accept Ben'));
    expect(await screen.findByText("It's a match with Ben!")).toBeTruthy();
    expect(await screen.findByTestId('bee-proposals-reason')).toHaveTextContent(
      /^Bee looks for people near you/,
    );
    expect(screen.queryByTestId('bee-no-proposals')).toBeNull();
  });
});

describe('Liked You', () => {
  const blurred = {
    mode: 'blurred',
    total: 2,
    items: [
      { signal: null, likedAt: AT },
      { signal: 'superswipe', likedAt: AT },
    ],
    nextCursor: null,
    reason: 'plan',
  } as const;

  it('lays the blurred tiles out as rows for the list arm, and posts the exposure once', async () => {
    mockExperiments.myArmOf.mockResolvedValue('list');
    mockDating.likedYou.mockResolvedValue(blurred);
    await render(wrap(<LikedYouScreen />));

    expect(await screen.findByTestId('liked-you-blurred-list')).toBeTruthy();
    expect(mockExperiments.myArmOf).toHaveBeenCalledWith('liked_you_layout');
    await waitFor(() => expect(mockExperiments.postExposure).toHaveBeenCalledTimes(1));
    expect(mockExperiments.postExposure).toHaveBeenCalledWith('liked_you_layout');
  });

  it('keeps today’s grid and posts nothing with no arm, or with nobody to lay out', async () => {
    mockDating.likedYou.mockResolvedValue(blurred);
    const first = await render(wrap(<LikedYouScreen />));
    expect(await screen.findByTestId('liked-you-blurred-grid')).toBeTruthy();
    await first.unmount();

    mockExperiments.myArmOf.mockResolvedValue('list');
    mockDating.likedYou.mockResolvedValue({ ...blurred, total: 0, items: [] });
    await render(wrap(<LikedYouScreen />));
    expect(await screen.findByTestId('liked-you-count')).toHaveTextContent('Nobody new yet.');
    expect(mockExperiments.postExposure).not.toHaveBeenCalled();
  });
});

describe('Suggest a Date', () => {
  const page = (status: DatingMatch['status'] = 'active') => ({
    items: [datingMatch({ status })],
    nextCursor: null,
  });

  beforeEach(() => {
    mockDating.personCards.mockResolvedValue([card(IDS.alice, 'Alice')]);
  });

  it('is held back by the hidden arm, which is exposed where an active match is drawn', async () => {
    mockExperiments.myArmOf.mockResolvedValue('hidden');
    mockDating.matches.mockResolvedValue(page());
    await render(wrap(<MatchesScreen />));

    expect(await screen.findByText('Alice')).toBeTruthy();
    expect(screen.queryByTestId('match-suggest-date')).toBeNull();
    await waitFor(() =>
      expect(mockExperiments.postExposure).toHaveBeenCalledWith('suggest_a_date'),
    );
  });

  it('keeps today’s button with no arm and posts nothing; an arm never widens the flag', async () => {
    mockDating.matches.mockResolvedValue(page());
    const first = await render(wrap(<MatchesScreen />));
    expect(await screen.findByTestId('match-suggest-date')).toBeTruthy();
    expect(mockExperiments.postExposure).not.toHaveBeenCalled();
    await first.unmount();

    mockExperiments.myArmOf.mockResolvedValue('shown');
    mockFlags.myFlagsOf.mockImplementation(async (keys: string[]) =>
      Object.fromEntries(keys.map((key) => [key, false])),
    );
    await render(wrap(<MatchesScreen />));
    expect(await screen.findByText('Alice')).toBeTruthy();
    expect(screen.queryByTestId('match-suggest-date')).toBeNull();
  });

  it('posts nothing where no active match is drawn', async () => {
    mockExperiments.myArmOf.mockResolvedValue('hidden');
    mockDating.matches.mockResolvedValue(page('expired'));
    await render(wrap(<MatchesScreen />));
    expect(await screen.findByText('Alice')).toBeTruthy();
    expect(mockExperiments.postExposure).not.toHaveBeenCalled();
  });
});
