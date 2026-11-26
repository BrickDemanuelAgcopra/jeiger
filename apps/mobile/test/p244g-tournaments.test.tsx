/**
 * Tournaments on the phone — the screens (TASK-244g · `TRN-1`, `TRN-4`, `TRN-9`).
 *
 * What the phone decides, and nothing the API decides: which controls a
 * division draws for a viewer in each state (Register; a partner's Accept and
 * Decline; a waitlist offer; Withdraw, confirmed first), what a registration
 * sends (the partner by account, an idempotency key), how a refusal reads
 * (a refusal a player can meet in words, otherwise the API's sentence), how a locked draw is
 * laid out (bracket rounds, pools), that the list says when the flag is off,
 * and that both deep links resolve to the screen file. The acceptance case —
 * a player registers for a free doubles division and the partner accepts from
 * the phone — is the third `describe`.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import { tournamentBracketRounds, tournamentPools } from '@jeiger/contracts';
import type {
  MyTournamentEntryView,
  TournamentDivisionView,
  TournamentEntryView,
  TournamentStageView,
  TournamentView,
} from '@jeiger/contracts';

const mockTournaments = {
  tournament: jest.fn(),
  myTournamentEntries: jest.fn(),
  myOrganizedTournaments: jest.fn(),
  divisionDraw: jest.fn(),
  divisionEntries: jest.fn(),
  registerForDivision: jest.fn(),
  acceptPartnerInvite: jest.fn(),
  declinePartnerInvite: jest.fn(),
  acceptWaitlistOffer: jest.fn(),
  withdrawEntry: jest.fn(),
  browseTournaments: jest.fn(),
  claimPartnerInvitation: jest.fn(),
  myMatches: jest.fn(),
  replayOfflineScores: jest.fn(),
};
jest.mock('@/lib/api/tournaments', () =>
  Object.fromEntries(
    [
      'tournament',
      'myTournamentEntries',
      'myOrganizedTournaments',
      'divisionDraw',
      'divisionEntries',
      'registerForDivision',
      'acceptPartnerInvite',
      'declinePartnerInvite',
      'acceptWaitlistOffer',
      'withdrawEntry',
      'browseTournaments',
      'claimPartnerInvitation',
      'myMatches',
      'replayOfflineScores',
    ].map((name) => [
      name,
      (...args: unknown[]) =>
        (mockTournaments as Record<string, (...a: unknown[]) => unknown>)[name]?.(...args),
    ]),
  ),
);

const mockSocial = { friends: jest.fn() };
jest.mock('@/lib/api/social', () => ({
  friends: (...a: unknown[]) => mockSocial.friends(...a),
}));
const mockProfile = { publicProfile: jest.fn() };
jest.mock('@/lib/api/profile', () => ({
  publicProfile: (...a: unknown[]) => mockProfile.publicProfile(...a),
}));
const mockFlags = { myFlagsOf: jest.fn() };
jest.mock('@/lib/api/flags', () => ({
  myFlagsOf: (...a: unknown[]) => mockFlags.myFlagsOf(...a),
}));
const mockMe = { id: '' };
jest.mock('@/lib/session/me', () => ({ myUserId: async () => mockMe.id }));

const mockRouter = { push: jest.fn(), replace: jest.fn() };
const mockParams: Record<string, string | undefined> = {};
// Delegated through arrows: a `jest.mock` factory runs before this file's consts.
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockRouter.push(...args),
    replace: (...args: unknown[]) => mockRouter.replace(...args),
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
import { APP_SCHEME, pathFromDeepLink } from '@/lib/deep-links';
import {
  TOURNAMENT_COPY,
  TOURNAMENT_PLAYER_REFUSALS,
  tournamentCopy,
  tournamentLanguage,
  tournamentProblemOf,
} from '@/lib/tournament-copy';
import MyTournamentsScreen from '../app/tournaments/index';
import TournamentScreen from '../app/tournaments/[tournamentId]/index';

const ID = (n: number): string => `7a555555-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TOURNAMENT = ID(1);
const SINGLES = ID(2);
const DOUBLES = ID(3);
const PAID = ID(4);
const ANA = ID(10);
const BO = ID(11);
const ENTRY = ID(20);
const LATER = '2099-01-01T10:00:00.000Z';
const copy = tournamentCopy();

async function draw(node: React.ReactElement): Promise<void> {
  await render(<ThemeProvider>{node}</ThemeProvider>);
}

function division(overrides: Partial<TournamentDivisionView>): TournamentDivisionView {
  return {
    id: SINGLES,
    tournamentId: TOURNAMENT,
    name: 'Open singles',
    entryKind: 'singles',
    teamSize: 1,
    format: 'single_elimination',
    formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
    capacity: 8,
    entryFeeMinor: 0,
    status: 'active',
    ordinal: 0,
    placesTaken: 2,
    waitlisted: 0,
    ...overrides,
  };
}

function tournamentView(overrides: Partial<TournamentView> = {}): TournamentView {
  return {
    id: TOURNAMENT,
    organizerUserId: ID(99),
    organizerName: 'Coach Rae',
    sport: 'pickleball',
    title: 'Winter Open',
    description: null,
    region: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    startsAt: '2099-02-06T14:00:00.000Z',
    endsAt: '2099-02-07T22:00:00.000Z',
    status: 'registration_open',
    rulesetId: ID(98),
    rulesetSnapshot: {
      sport: 'pickleball',
      scoring: 'side_out',
      gamesPerMatch: 3,
      finalGamesPerMatch: null,
      pointsToWin: 11,
      winBy: 2,
      pointCap: null,
      formats: ['round_robin', 'single_elimination', 'pools_knockout'],
      entryKinds: ['singles', 'doubles'],
      tiebreakOrder: ['matches_won', 'head_to_head', 'game_ratio', 'point_ratio', 'lot'],
      matchMinutes: 25,
    },
    completionGrantAt: null,
    feePayer: 'organizer',
    divisions: [
      division({}),
      division({
        id: DOUBLES,
        name: 'Mixed doubles',
        entryKind: 'doubles',
        teamSize: 2,
        ordinal: 1,
      }),
      division({ id: PAID, name: 'Pro singles', entryFeeMinor: 2500, ordinal: 2 }),
    ],
    createdAt: '2098-12-01T10:00:00.000Z',
    updatedAt: '2098-12-01T10:00:00.000Z',
    ...overrides,
  };
}

function entry(overrides: Partial<TournamentEntryView> = {}): TournamentEntryView {
  return {
    id: ENTRY,
    tournamentId: TOURNAMENT,
    divisionId: SINGLES,
    displayName: 'Ana',
    admission: 'confirmed',
    paymentRail: null,
    paymentDueAt: null,
    payments: [],
    payment: 'not_required',
    seed: null,
    offerExpiresAt: null,
    members: [
      {
        userId: ANA,
        displayName: 'Ana',
        role: 'captain',
        status: 'accepted',
        inviteExpiresAt: null,
      },
    ],
    createdAt: '2098-12-02T10:00:00.000Z',
    ...overrides,
  };
}

const doublesEntry = (
  admission: TournamentEntryView['admission'],
  partner: 'invited' | 'accepted',
): TournamentEntryView =>
  entry({
    divisionId: DOUBLES,
    displayName: partner === 'accepted' ? 'Ana / Bo' : 'Ana',
    admission,
    members: [
      {
        userId: ANA,
        displayName: 'Ana',
        role: 'captain',
        status: 'accepted',
        inviteExpiresAt: null,
      },
      {
        userId: BO,
        displayName: 'Bo',
        role: 'partner',
        status: partner,
        inviteExpiresAt: partner === 'invited' ? LATER : null,
      },
    ],
  });

const mine = (view: TournamentEntryView): MyTournamentEntryView => ({
  entry: view,
  tournamentTitle: 'Winter Open',
  tournamentStatus: 'registration_open',
  divisionName: view.divisionId === DOUBLES ? 'Mixed doubles' : 'Open singles',
});

function refusal(status: number, reason: string, message: string): ApiError {
  return new ApiError(status, {
    code: status === 409 ? 'conflict' : 'validation_failed',
    message,
    fieldErrors: [],
    details: { reason },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockParams['tournamentId'] = TOURNAMENT;
  mockMe.id = ANA;
  mockTournaments.tournament.mockResolvedValue(tournamentView());
  mockTournaments.myTournamentEntries.mockResolvedValue([]);
  mockTournaments.myOrganizedTournaments.mockResolvedValue([]);
  mockTournaments.divisionDraw.mockResolvedValue([]);
  mockTournaments.divisionEntries.mockResolvedValue([]);
  mockTournaments.browseTournaments.mockResolvedValue({ items: [], nextCursor: null });
  mockTournaments.myMatches.mockResolvedValue([]);
  mockSocial.friends.mockResolvedValue({
    items: [
      {
        userId: BO,
        state: 'accepted',
        requestedBy: ANA,
        requestedAt: '2098-01-01T00:00:00.000Z',
        respondedAt: null,
      },
    ],
    total: 1,
  });
  mockProfile.publicProfile.mockResolvedValue({ displayName: 'Bo' });
  mockFlags.myFlagsOf.mockResolvedValue({ tournaments: true });
});

describe('the tournament screen', () => {
  it('draws the header, the frozen rules and each division with its fee', async () => {
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId('tournament-header')).toBeTruthy());

    expect(screen.getByText('Winter Open')).toBeTruthy();
    expect(screen.getByTestId('tournament-status')).toHaveTextContent(
      copy.tournamentStatus.registration_open,
    );
    expect(screen.getByText(copy.scoring.side_out)).toBeTruthy();
    expect(screen.getByTestId(`fee-${SINGLES}`)).toHaveTextContent(copy.free);
    // The price is said, in the tournament's own currency.
    expect(screen.getByTestId(`fee-${PAID}`)).toHaveTextContent(/\$25\.00/u);
    expect(screen.getByTestId(`places-${SINGLES}`)).toHaveTextContent(/2 .* 8/u);
    // No entry yet: Register on every division while registration is open.
    for (const id of [SINGLES, DOUBLES, PAID]) {
      expect(screen.getByTestId(`register-${id}`)).toBeTruthy();
    }
  });

  it('draws no Register before registration opens', async () => {
    mockTournaments.tournament.mockResolvedValue(tournamentView({ status: 'published' }));
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`division-${SINGLES}`)).toBeTruthy());
    expect(screen.queryByTestId(`register-${SINGLES}`)).toBeNull();
  });

  it('registers for a free singles division, then shows the entry with Withdraw', async () => {
    mockTournaments.registerForDivision.mockImplementation(async () => {
      mockTournaments.myTournamentEntries.mockResolvedValue([mine(entry())]);
      return entry();
    });
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`register-${SINGLES}`)).toBeTruthy());

    await fireEvent.press(screen.getByTestId(`register-${SINGLES}`));

    await waitFor(() => expect(screen.getByTestId(`my-entry-${SINGLES}`)).toBeTruthy());
    const [tournamentId, divisionId, partner, key] = mockTournaments.registerForDivision.mock
      .calls[0] as [string, string, unknown, string];
    expect([tournamentId, divisionId, partner]).toEqual([TOURNAMENT, SINGLES, null]);
    expect(key).toMatch(/^[A-Za-z0-9_.:-]{8,255}$/u);
    expect(screen.getByTestId(`admission-${SINGLES}`)).toHaveTextContent(copy.admission.confirmed);
    expect(screen.getByTestId(`withdraw-${SINGLES}`)).toBeTruthy();
    expect(screen.queryByTestId(`register-${SINGLES}`)).toBeNull();
  });

  it('words a refused paid registration (TASK-244i: no more "paid entry opens soon")', async () => {
    mockTournaments.registerForDivision.mockRejectedValue(
      refusal(422, 'payee_unpayable', 'The organizer cannot take cards.'),
    );
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`register-${PAID}`)).toBeTruthy());

    await fireEvent.press(screen.getByTestId(`register-${PAID}`));

    await waitFor(() =>
      expect(screen.getByTestId(`problem-${PAID}`)).toHaveTextContent(copy.refusal.payee_unpayable),
    );
    expect(screen.getByTestId(`register-${PAID}`)).toBeTruthy();
  });

  it('keeps the API’s own sentence for a refusal it has no words for', async () => {
    mockTournaments.registerForDivision.mockRejectedValue(
      refusal(422, 'something_new', 'A brand new rule said no.'),
    );
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`register-${SINGLES}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`register-${SINGLES}`));
    await waitFor(() =>
      expect(screen.getByTestId(`problem-${SINGLES}`)).toHaveTextContent(
        'A brand new rule said no.',
      ),
    );
  });

  it('confirms Withdraw before sending it, and Keep sends nothing', async () => {
    mockTournaments.myTournamentEntries.mockResolvedValue([mine(entry())]);
    mockTournaments.withdrawEntry.mockResolvedValue(entry({ admission: 'withdrawn' }));
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`withdraw-${SINGLES}`)).toBeTruthy());

    await fireEvent.press(screen.getByTestId(`withdraw-${SINGLES}`));
    expect(screen.getByTestId(`withdraw-confirm-${SINGLES}`)).toBeTruthy();
    await fireEvent.press(screen.getByTestId(`withdraw-keep-${SINGLES}`));
    expect(mockTournaments.withdrawEntry).not.toHaveBeenCalled();
    expect(screen.queryByTestId(`withdraw-confirm-${SINGLES}`)).toBeNull();

    await fireEvent.press(screen.getByTestId(`withdraw-${SINGLES}`));
    await fireEvent.press(screen.getByTestId(`withdraw-submit-${SINGLES}`));
    await waitFor(() =>
      expect(mockTournaments.withdrawEntry).toHaveBeenCalledWith(TOURNAMENT, ENTRY),
    );
  });

  it('offers the captain the waitlist place, and says until when', async () => {
    mockTournaments.myTournamentEntries.mockResolvedValue([
      mine(entry({ admission: 'offered', offerExpiresAt: LATER })),
    ]);
    mockTournaments.acceptWaitlistOffer.mockResolvedValue(entry());
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`accept-offer-${SINGLES}`)).toBeTruthy());
    expect(screen.getByTestId(`offer-${SINGLES}`)).toBeTruthy();

    await fireEvent.press(screen.getByTestId(`accept-offer-${SINGLES}`));
    await waitFor(() =>
      expect(mockTournaments.acceptWaitlistOffer).toHaveBeenCalledWith(TOURNAMENT, ENTRY),
    );
  });

  it('says a lapsed offer withdrew the entry, after the re-read moves the row', async () => {
    mockTournaments.myTournamentEntries.mockResolvedValue([
      mine(entry({ admission: 'offered', offerExpiresAt: LATER })),
    ]);
    mockTournaments.acceptWaitlistOffer.mockImplementation(async () => {
      mockTournaments.myTournamentEntries.mockResolvedValue([
        mine(entry({ admission: 'withdrawn' })),
      ]);
      throw refusal(409, 'offer_expired', 'This offer has lapsed.');
    });
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`accept-offer-${SINGLES}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`accept-offer-${SINGLES}`));

    await waitFor(() => expect(screen.queryByTestId(`my-entry-${SINGLES}`)).toBeNull());
    expect(screen.getByTestId(`problem-${SINGLES}`)).toHaveTextContent(copy.refusal.offer_expired);
  });

  it('says the tournament is missing for a 404 (a draft or a switched-off sport alike)', async () => {
    mockTournaments.tournament.mockResolvedValue(null);
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId('tournament-missing')).toBeTruthy());
    expect(screen.getByTestId('tournament-missing')).toHaveTextContent(copy.missing);
  });
});

describe('a locked draw', () => {
  const stage = (overrides: Partial<TournamentStageView>): TournamentStageView => ({
    id: ID(60),
    ordinal: 1,
    kind: 'single_elimination',
    status: 'generated',
    matches: [],
    ...overrides,
  });
  const match = (
    n: number,
    overrides: Partial<TournamentStageView['matches'][number]>,
  ): TournamentStageView['matches'][number] => ({
    id: ID(70 + n),
    pool: null,
    round: 1,
    slot: 0,
    entryA: null,
    entryB: null,
    sourceA: { kind: 'seed', seed: 1 },
    sourceB: { kind: 'seed', seed: 2 },
    thirdPlace: false,
    status: 'unassigned',
    winnerEntry: null,
    ...overrides,
  });

  it('draws a bracket by rounds, naming who will fill an empty side', async () => {
    mockTournaments.tournament.mockResolvedValue(
      tournamentView({
        status: 'draw_locked',
        divisions: [division({ status: 'drawn' })],
      }),
    );
    mockTournaments.divisionEntries.mockResolvedValue([
      { id: ID(81), displayName: 'Ana', admission: 'confirmed', seed: 1 },
      { id: ID(82), displayName: 'Cy', admission: 'confirmed', seed: 4 },
    ]);
    mockTournaments.divisionDraw.mockResolvedValue([
      stage({
        matches: [
          match(1, { round: 1, slot: 0, entryA: ID(81), entryB: ID(82), winnerEntry: ID(81) }),
          match(2, { round: 1, slot: 1 }),
          match(3, {
            round: 2,
            slot: 0,
            entryA: ID(81),
            sourceB: { kind: 'winner', round: 1, slot: 1 },
          }),
        ],
      }),
    ]);
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`bracket-${ID(60)}`)).toBeTruthy());

    expect(screen.getByTestId('bracket-round-1')).toBeTruthy();
    expect(screen.getByTestId('bracket-round-2')).toHaveTextContent(new RegExp(copy.final, 'u'));
    expect(screen.getByLabelText(new RegExp(`${copy.winner}: Ana`, 'u'))).toBeTruthy();
    expect(screen.getByTestId(`match-${ID(73)}`)).toHaveTextContent(
      /round 1, match 2|ronda 1, partido 2/u,
    );
    // The draw is a view: no Register after the lock.
    expect(screen.queryByTestId(`register-${SINGLES}`)).toBeNull();
  });

  it('draws pools as pair lists', async () => {
    mockTournaments.tournament.mockResolvedValue(
      tournamentView({
        status: 'draw_locked',
        divisions: [division({ status: 'drawn', format: 'pools_knockout' })],
      }),
    );
    mockTournaments.divisionDraw.mockResolvedValue([
      stage({
        kind: 'pools',
        matches: [match(1, { pool: 0 }), match(2, { pool: 1 })],
      }),
    ]);
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`pool-${ID(60)}-0`)).toBeTruthy());
    expect(screen.getByTestId(`pool-${ID(60)}-1`)).toBeTruthy();
    expect(screen.queryByTestId(`bracket-${ID(60)}`)).toBeNull();
  });

  it('says so when the draw cannot be read, without taking the page down', async () => {
    mockTournaments.tournament.mockResolvedValue(
      tournamentView({ status: 'draw_locked', divisions: [division({ status: 'drawn' })] }),
    );
    mockTournaments.divisionDraw.mockRejectedValue(new Error('offline'));
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`draw-failed-${SINGLES}`)).toBeTruthy());
    expect(screen.getByTestId('tournament-header')).toBeTruthy();
  });
});

describe('a free doubles division: register, then the partner accepts (acceptance)', () => {
  it('names the partner from my friends and sends them by account', async () => {
    mockTournaments.registerForDivision.mockImplementation(async () => {
      mockTournaments.myTournamentEntries.mockResolvedValue([
        mine(doublesEntry('pending_partner', 'invited')),
      ]);
      return doublesEntry('pending_partner', 'invited');
    });
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`register-${DOUBLES}`)).toBeTruthy());

    await fireEvent.press(screen.getByTestId(`register-${DOUBLES}`));
    await waitFor(() => expect(screen.getByLabelText('Bo')).toBeTruthy());
    // Nothing is sent until a partner is chosen.
    expect(mockTournaments.registerForDivision).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText('Bo'));
    await fireEvent.press(screen.getByTestId(`register-send-${DOUBLES}`));

    await waitFor(() => expect(screen.getByTestId(`my-entry-${DOUBLES}`)).toBeTruthy());
    expect(mockTournaments.registerForDivision).toHaveBeenCalledWith(
      TOURNAMENT,
      DOUBLES,
      { kind: 'account', userId: BO },
      expect.any(String),
    );
    expect(screen.getByTestId(`admission-${DOUBLES}`)).toHaveTextContent(
      copy.admission.pending_partner,
    );
    // The captain waits; only the partner answers.
    expect(screen.queryByTestId(`accept-invite-${DOUBLES}`)).toBeNull();
  });

  it('lets the invited partner accept from the phone, which confirms the entry', async () => {
    mockMe.id = BO;
    mockTournaments.myTournamentEntries.mockResolvedValue([
      mine(doublesEntry('pending_partner', 'invited')),
    ]);
    mockTournaments.acceptPartnerInvite.mockImplementation(async () => {
      mockTournaments.myTournamentEntries.mockResolvedValue([
        mine(doublesEntry('confirmed', 'accepted')),
      ]);
      return doublesEntry('confirmed', 'accepted');
    });
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`accept-invite-${DOUBLES}`)).toBeTruthy());
    expect(screen.getByTestId(`invite-${DOUBLES}`)).toHaveTextContent(/Ana/u);
    expect(screen.getByTestId(`decline-invite-${DOUBLES}`)).toBeTruthy();
    // An invited partner has not accepted, so cannot withdraw the captain's entry.
    expect(screen.queryByTestId(`withdraw-${DOUBLES}`)).toBeNull();

    await fireEvent.press(screen.getByTestId(`accept-invite-${DOUBLES}`));

    await waitFor(() =>
      expect(screen.getByTestId(`admission-${DOUBLES}`)).toHaveTextContent(
        copy.admission.confirmed,
      ),
    );
    expect(mockTournaments.acceptPartnerInvite).toHaveBeenCalledWith(TOURNAMENT, ENTRY);
    expect(screen.queryByTestId(`accept-invite-${DOUBLES}`)).toBeNull();
    expect(screen.getByTestId(`withdraw-${DOUBLES}`)).toBeTruthy();
  });

  it('declines without a confirmation step, and the division offers Register again', async () => {
    mockMe.id = BO;
    mockTournaments.myTournamentEntries.mockResolvedValue([
      mine(doublesEntry('pending_partner', 'invited')),
    ]);
    mockTournaments.declinePartnerInvite.mockImplementation(async () => {
      mockTournaments.myTournamentEntries.mockResolvedValue([]);
      return doublesEntry('withdrawn', 'invited');
    });
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`decline-invite-${DOUBLES}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`decline-invite-${DOUBLES}`));
    await waitFor(() => expect(screen.getByTestId(`register-${DOUBLES}`)).toBeTruthy());
    expect(mockTournaments.declinePartnerInvite).toHaveBeenCalledWith(TOURNAMENT, ENTRY);
  });

  it('says choosing a partner needs friends when the friends list is refused', async () => {
    mockSocial.friends.mockRejectedValue(refusal(409, 'flag', 'Friends are off.'));
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`register-${DOUBLES}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`register-${DOUBLES}`));
    await waitFor(() => expect(screen.getByTestId(`partner-${DOUBLES}-off`)).toBeTruthy());
  });
});

describe('my tournaments', () => {
  it('says tournaments are not open when the flag is off, and reads nothing into rows', async () => {
    mockFlags.myFlagsOf.mockResolvedValue({ tournaments: false });
    await draw(<MyTournamentsScreen />);
    await waitFor(() => expect(screen.getByTestId('tournaments-closed')).toBeTruthy());
    expect(mockFlags.myFlagsOf).toHaveBeenCalledWith(['tournaments']);
  });

  it('lists my entries, an invitation first-class, and opens the tournament', async () => {
    mockMe.id = BO;
    mockTournaments.myTournamentEntries.mockResolvedValue([
      mine(doublesEntry('pending_partner', 'invited')),
    ]);
    await draw(<MyTournamentsScreen />);
    await waitFor(() => expect(screen.getByTestId(`tournament-entry-${ENTRY}`)).toBeTruthy());
    expect(screen.getByTestId(`tournament-entry-${ENTRY}`)).toHaveTextContent(
      new RegExp(copy.acceptInvite, 'u'),
    );
    await fireEvent.press(screen.getByTestId(`tournament-entry-${ENTRY}`));
    expect(mockRouter.push).toHaveBeenCalledWith(`/tournaments/${TOURNAMENT}`);
  });

  it('says there is nothing yet, and lists what I organize without opening a draft', async () => {
    mockTournaments.myOrganizedTournaments.mockResolvedValue([
      tournamentView({ id: ID(50), title: 'Spring Cup', status: 'draft' }),
    ]);
    await draw(<MyTournamentsScreen />);
    await waitFor(() => expect(screen.getByTestId('tournament-entries-empty')).toBeTruthy());
    expect(screen.getByTestId('tournaments-organized')).toBeTruthy();
    await fireEvent.press(screen.getByTestId(`organized-${ID(50)}`));
    expect(mockRouter.push).not.toHaveBeenCalled();
  });
});

describe('words and links', () => {
  it('lays a draw out without the ES2023 copy methods Hermes lacks (q856)', () => {
    const methods = ['toSorted', 'toReversed', 'toSpliced', 'with'] as const;
    const proto = Array.prototype as unknown as Record<string, unknown>;
    const saved = methods.map((name) => [name, proto[name]] as const);
    const stage: TournamentStageView = {
      id: ID(60),
      ordinal: 1,
      kind: 'pools',
      status: 'generated',
      matches: [2, 1, 0].map((n) => ({
        id: ID(90 + n),
        pool: n % 2,
        round: n + 1,
        slot: 0,
        entryA: null,
        entryB: null,
        sourceA: { kind: 'seed', seed: 1 },
        sourceB: { kind: 'seed', seed: 2 },
        thirdPlace: false,
        status: 'unassigned',
        winnerEntry: null,
      })),
    };
    try {
      for (const name of methods) delete proto[name];
      expect(tournamentPools(stage).map((pool) => pool.pool)).toEqual([0, 1]);
      expect(tournamentBracketRounds(stage).map((round) => round.round)).toEqual([1, 2, 3]);
    } finally {
      for (const [name, value] of saved) proto[name] = value;
    }
  });

  it('speaks Spanish on a Spanish device and English elsewhere', () => {
    expect(tournamentLanguage('es-MX')).toBe('es');
    expect(tournamentLanguage('en-GB')).toBe('en');
    expect(tournamentLanguage('fr-FR')).toBe('en');
  });

  it('words every refusal a player can meet in both languages, never as its code', () => {
    for (const language of ['en', 'es'] as const) {
      for (const code of TOURNAMENT_PLAYER_REFUSALS) {
        const words = tournamentProblemOf(
          { code, message: 'server sentence' },
          TOURNAMENT_COPY[language],
        );
        expect(words.length).toBeGreaterThan(0);
        expect(words).not.toBe(code);
        expect(words).not.toBe('server sentence');
      }
    }
  });

  it('resolves both deep links to the screen file', () => {
    const path = `/tournaments/${TOURNAMENT}`;
    expect(pathFromDeepLink(`${APP_SCHEME}://tournaments/${TOURNAMENT}`)).toBe(path);
    expect(pathFromDeepLink(`https://jeiger.test/tournaments/${TOURNAMENT}`)).toBe(path);
    // Expo Router's typed routes are not checked in CI (q687): the file is.
    expect(
      existsSync(join(__dirname, '..', 'app', 'tournaments', '[tournamentId]', 'index.tsx')),
    ).toBe(true);
  });

  it('is claimed in the iOS association the web serves', () => {
    const source = readFileSync(
      join(
        __dirname,
        '..',
        '..',
        'web',
        'src',
        'app',
        '.well-known',
        'apple-app-site-association',
        'route.ts',
      ),
      'utf8',
    );
    expect(source).toContain("'/tournaments/*',");
  });
});
