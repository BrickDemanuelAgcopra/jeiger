/**
 * Tournaments on the phone, TASK-244i (`TRN-4`, `TRN-5`, `TRN-9`): the browse
 * list with its sport filter, the organizer's name, a partner named by email,
 * the emailed join link that claims an invitation, and a paid entry's share —
 * its amount, status and deadline, the card handed to the web (q688, q1369)
 * and the offline rail's instructions.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import {
  TABLE_TENNIS_ITTF_2026_PRESET,
  TENNIS_USTA_FAC_2025_PRESET,
  type MyTournamentEntryView,
  type TournamentDivisionView,
  type TournamentEntryPaymentView,
  type TournamentEntryView,
  type TournamentView,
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
const mockMe: { id: string | null } = { id: null };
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
  drawSourceWords,
  eliminationRoundName,
  fill,
  rulesSummary,
  tournamentCopy,
} from '@/lib/tournament-copy';
import { looksLikeEmail } from '@/components/tournaments/PartnerPicker';
import { BROWSABLE_SPORTS } from '@/components/tournaments/OpenTournaments';
import MyTournamentsScreen from '../app/tournaments/index';
import TournamentScreen from '../app/tournaments/[tournamentId]/index';
import TournamentJoinScreen from '../app/tournaments/[tournamentId]/join';

const ID = (n: number): string => `7a555555-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TOURNAMENT = ID(1);
const DOUBLES = ID(3);
const PAID = ID(4);
const ANA = ID(10);
const ENTRY = ID(20);
const SHARE = ID(21);
const TOKEN = 'abcDEF0123456789_-abcDEF0123456789_-abcde';
const LATER = '2099-01-01T10:00:00.000Z';
const copy = tournamentCopy();

let openURL: jest.SpyInstance;

async function draw(node: React.ReactElement): Promise<void> {
  await render(<ThemeProvider>{node}</ThemeProvider>);
}

function division(overrides: Partial<TournamentDivisionView>): TournamentDivisionView {
  return {
    id: DOUBLES,
    tournamentId: TOURNAMENT,
    name: 'Mixed doubles',
    entryKind: 'doubles',
    teamSize: 2,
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
    rulesetSnapshot: null,
    completionGrantAt: null,
    feePayer: 'organizer',
    divisions: [
      division({}),
      division({
        id: PAID,
        name: 'Pro singles',
        entryKind: 'singles',
        teamSize: 1,
        entryFeeMinor: 2500,
        ordinal: 1,
      }),
    ],
    createdAt: '2098-12-01T10:00:00.000Z',
    updatedAt: '2098-12-01T10:00:00.000Z',
    ...overrides,
  };
}

function share(overrides: Partial<TournamentEntryPaymentView> = {}): TournamentEntryPaymentView {
  return {
    id: SHARE,
    userId: ANA,
    rail: 'card',
    status: 'pending',
    shareMinor: 2500,
    feeMinor: 0,
    feePayer: 'organizer',
    amountMinor: 2500,
    currency: 'USD',
    refundMinor: 0,
    paidAt: null,
    paidByUserId: null,
    ...overrides,
  };
}

function entry(overrides: Partial<TournamentEntryView> = {}): TournamentEntryView {
  return {
    id: ENTRY,
    tournamentId: TOURNAMENT,
    divisionId: PAID,
    displayName: 'Ana',
    admission: 'pending_payment',
    payment: 'pending',
    paymentRail: 'card',
    paymentDueAt: LATER,
    payments: [share()],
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

const mine = (view: TournamentEntryView): MyTournamentEntryView => ({
  entry: view,
  tournamentTitle: 'Winter Open',
  tournamentStatus: 'registration_open',
  divisionName: view.divisionId === DOUBLES ? 'Mixed doubles' : 'Pro singles',
});

function refusal(status: number, reason: string, message: string): ApiError {
  return new ApiError(status, {
    code: status === 404 ? 'not_found' : status === 409 ? 'conflict' : 'validation_failed',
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
  mockSocial.friends.mockResolvedValue({ items: [], total: 0 });
  mockProfile.publicProfile.mockResolvedValue({ displayName: 'Bo' });
  mockFlags.myFlagsOf.mockResolvedValue({ tournaments: true });
  openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
});

afterEach(() => {
  openURL.mockRestore();
});

describe('open tournaments on the list', () => {
  it('lists published tournaments taking entries, with who organizes them', async () => {
    mockTournaments.browseTournaments.mockResolvedValue({
      items: [tournamentView()],
      nextCursor: null,
    });
    await draw(<MyTournamentsScreen />);
    await waitFor(() => expect(screen.getByTestId(`open-${TOURNAMENT}`)).toBeTruthy());
    expect(mockTournaments.browseTournaments).toHaveBeenCalledWith({ open: true });
    expect(screen.getByTestId(`open-${TOURNAMENT}`)).toHaveTextContent(/Coach Rae/u);
    await fireEvent.press(screen.getByTestId(`open-${TOURNAMENT}`));
    expect(mockRouter.push).toHaveBeenCalledWith(`/tournaments/${TOURNAMENT}`);
  });

  it('filters by sport, offering only sports that have a flag', async () => {
    await draw(<MyTournamentsScreen />);
    await waitFor(() => expect(screen.getByTestId('tournaments-open-empty')).toBeTruthy());
    // Every sport with a flag (TASK-246 added volleyball and basketball, TASK-247 golf and bowling).
    expect(BROWSABLE_SPORTS).toEqual([
      'pickleball',
      'tennis',
      'table_tennis',
      'volleyball',
      'basketball',
      'golf',
      'bowling',
    ]);
    expect(screen.getByTestId('sport-golf')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('sport-pickleball'));

    await waitFor(() =>
      expect(mockTournaments.browseTournaments).toHaveBeenLastCalledWith({
        open: true,
        sport: 'pickleball',
      }),
    );
  });

  it('appends the next page with the cursor the API answered', async () => {
    const second = tournamentView({ id: ID(30), title: 'Spring Open' });
    mockTournaments.browseTournaments
      .mockResolvedValueOnce({ items: [tournamentView()], nextCursor: TOURNAMENT })
      .mockResolvedValueOnce({ items: [second], nextCursor: null });
    await draw(<MyTournamentsScreen />);
    await waitFor(() => expect(screen.getByTestId('tournaments-open-more')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('tournaments-open-more'));

    await waitFor(() => expect(screen.getByTestId(`open-${ID(30)}`)).toBeTruthy());
    expect(screen.getByTestId(`open-${TOURNAMENT}`)).toBeTruthy();
    expect(mockTournaments.browseTournaments).toHaveBeenLastCalledWith({
      open: true,
      cursor: TOURNAMENT,
    });
    expect(screen.queryByTestId('tournaments-open-more')).toBeNull();
  });

  it('says the list could not be loaded without hiding my entries', async () => {
    mockTournaments.browseTournaments.mockRejectedValue(new Error('offline'));
    await draw(<MyTournamentsScreen />);
    await waitFor(() => expect(screen.getByTestId('tournaments-open-failed')).toBeTruthy());
    expect(screen.getByTestId('tournament-entries-empty')).toBeTruthy();
  });
});

describe('the organizer’s name', () => {
  it('is said on the tournament, and left out once the organizer is erased', async () => {
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId('tournament-organizer')).toBeTruthy());
    expect(screen.getByTestId('tournament-organizer')).toHaveTextContent(
      fill(copy.organizedBy, { name: 'Coach Rae' }),
    );
  });

  it('draws no organizer line for a null name', async () => {
    mockTournaments.tournament.mockResolvedValue(
      tournamentView({ organizerUserId: null, organizerName: null }),
    );
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId('tournament-header')).toBeTruthy());
    expect(screen.queryByTestId('tournament-organizer')).toBeNull();
  });
});

describe('a partner named by email', () => {
  it('sends the address, never a user id, and only once it looks like one', async () => {
    mockTournaments.registerForDivision.mockResolvedValue(entry());
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`register-${DOUBLES}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`register-${DOUBLES}`));
    await fireEvent.press(screen.getByTestId(`partner-${DOUBLES}-by-email`));

    await fireEvent.changeText(screen.getByTestId(`partner-${DOUBLES}-email`), 'bo@');
    expect(screen.getByText(copy.partnerEmailInvalid)).toBeTruthy();
    await fireEvent.press(screen.getByTestId(`register-send-${DOUBLES}`));
    expect(mockTournaments.registerForDivision).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId(`partner-${DOUBLES}-email`), ' bo@example.com ');
    await fireEvent.press(screen.getByTestId(`register-send-${DOUBLES}`));

    await waitFor(() => expect(mockTournaments.registerForDivision).toHaveBeenCalled());
    expect(mockTournaments.registerForDivision).toHaveBeenCalledWith(
      TOURNAMENT,
      DOUBLES,
      { kind: 'email', email: 'bo@example.com' },
      expect.stringMatching(/^[A-Za-z0-9_.:-]{8,255}$/u),
    );
  });

  it('keeps email open when friends are unavailable', async () => {
    mockSocial.friends.mockRejectedValue(new Error('friends off'));
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`register-${DOUBLES}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`register-${DOUBLES}`));
    await waitFor(() => expect(screen.getByTestId(`partner-${DOUBLES}-off`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`partner-${DOUBLES}-by-email`));
    expect(screen.getByTestId(`partner-${DOUBLES}-email`)).toBeTruthy();
  });

  it('tells the captain the partner was invited by email', async () => {
    mockTournaments.myTournamentEntries.mockResolvedValue([
      mine(
        entry({
          divisionId: DOUBLES,
          admission: 'pending_partner',
          payment: 'not_required',
          paymentRail: null,
          paymentDueAt: null,
          payments: [],
          members: [
            {
              userId: ANA,
              displayName: 'Ana',
              role: 'captain',
              status: 'accepted',
              inviteExpiresAt: null,
            },
            {
              userId: null,
              displayName: 'Invited partner',
              role: 'partner',
              status: 'invited',
              inviteExpiresAt: LATER,
            },
          ],
        }),
      ),
    ]);
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`email-invite-${DOUBLES}`)).toBeTruthy());
    expect(screen.getByTestId(`email-invite-${DOUBLES}`)).toHaveTextContent(copy.invitedByEmail);
  });

  it('checks an address for its shape only', () => {
    expect(looksLikeEmail('bo@example.com')).toBe(true);
    expect(looksLikeEmail('  bo@example.com  ')).toBe(true);
    expect(looksLikeEmail('bo@example')).toBe(false);
    expect(looksLikeEmail('bo example@x.com')).toBe(false);
    expect(looksLikeEmail(`${'a'.repeat(250)}@x.com`)).toBe(false);
  });
});

describe('a paid entry waiting for payment', () => {
  it('shows my share, its status and the deadline, and hands the card to the web', async () => {
    mockTournaments.myTournamentEntries.mockResolvedValue([mine(entry())]);
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`payment-${PAID}-amount`)).toBeTruthy());
    expect(screen.getByTestId(`payment-${PAID}-amount`)).toHaveTextContent(/\$25\.00/u);
    expect(screen.getByTestId(`payment-${PAID}-status`)).toHaveTextContent(
      copy.paymentStatus.pending,
    );
    expect(screen.getByTestId(`payment-${PAID}-due`)).toBeTruthy();
    expect(screen.queryByTestId(`payment-${PAID}-offline`)).toBeNull();

    await fireEvent.press(screen.getByTestId(`payment-${PAID}-web`));

    expect(openURL).toHaveBeenCalledWith(`https://jeiger.test/tournaments/${TOURNAMENT}`);
  });

  it('says to pay the organizer on the offline rail, with no card button', async () => {
    mockTournaments.myTournamentEntries.mockResolvedValue([
      mine(entry({ paymentRail: 'offline', payments: [share({ rail: 'offline' })] })),
    ]);
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`payment-${PAID}-offline`)).toBeTruthy());
    expect(screen.getByTestId(`payment-${PAID}-offline`)).toHaveTextContent(copy.offlineNote);
    expect(screen.queryByTestId(`payment-${PAID}-web`)).toBeNull();
  });

  it('offers nothing to pay once my share is paid', async () => {
    mockTournaments.myTournamentEntries.mockResolvedValue([
      mine(
        entry({
          admission: 'confirmed',
          payment: 'paid',
          paymentDueAt: null,
          payments: [share({ status: 'paid', paidAt: LATER, paidByUserId: ANA })],
        }),
      ),
    ]);
    await draw(<TournamentScreen />);
    await waitFor(() => expect(screen.getByTestId(`payment-${PAID}-status`)).toBeTruthy());
    expect(screen.getByTestId(`payment-${PAID}-status`)).toHaveTextContent(copy.paymentStatus.paid);
    expect(screen.queryByTestId(`payment-${PAID}-web`)).toBeNull();
    expect(screen.queryByTestId(`payment-${PAID}-due`)).toBeNull();
  });
});

describe('the emailed join link', () => {
  beforeEach(() => {
    mockParams['t'] = TOKEN;
  });

  it('resolves both deep links, token kept, to the join screen', () => {
    const path = `/tournaments/${TOURNAMENT}/join?t=${TOKEN}`;
    expect(pathFromDeepLink(`${APP_SCHEME}://tournaments/${TOURNAMENT}/join?t=${TOKEN}`)).toBe(
      path,
    );
    expect(pathFromDeepLink(`https://jeiger.test/tournaments/${TOURNAMENT}/join?t=${TOKEN}`)).toBe(
      path,
    );
  });

  it('asks a signed-out person to sign in and come back to the link', async () => {
    mockMe.id = null;
    await draw(<TournamentJoinScreen />);
    await waitFor(() => expect(screen.getByTestId('join-sign-in')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('join-sign-in'));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/(auth)/login',
      params: { next: `/tournaments/${TOURNAMENT}/join?t=${TOKEN}` },
    });
    expect(mockTournaments.claimPartnerInvitation).not.toHaveBeenCalled();
  });

  it('claims on a press, never on open, with a key that a retry reuses', async () => {
    mockTournaments.claimPartnerInvitation
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(entry());
    await draw(<TournamentJoinScreen />);
    await waitFor(() => expect(screen.getByTestId('join-accept')).toBeTruthy());
    expect(mockTournaments.claimPartnerInvitation).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('join-accept'));
    await waitFor(() => expect(screen.getByTestId('join-problem')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('join-accept'));

    await waitFor(() => expect(screen.getByTestId('join-accepted')).toBeTruthy());
    const calls = mockTournaments.claimPartnerInvitation.mock.calls as [string, string, string][];
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[0]).toBe(TOURNAMENT);
    expect(calls[0]?.[1]).toBe(TOKEN);
    expect(calls[1]?.[2]).toBe(calls[0]?.[2]);

    await fireEvent.press(screen.getByTestId('join-open'));
    expect(mockRouter.replace).toHaveBeenCalledWith(`/tournaments/${TOURNAMENT}`);
  });

  it('words a used or unknown link and a lapsed one', async () => {
    mockTournaments.claimPartnerInvitation
      .mockRejectedValueOnce(refusal(404, 'not_found', 'No such invitation.'))
      .mockRejectedValueOnce(refusal(409, 'invite_expired', 'Lapsed.'));
    await draw(<TournamentJoinScreen />);
    await waitFor(() => expect(screen.getByTestId('join-accept')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('join-accept'));
    await waitFor(() =>
      expect(screen.getByTestId('join-problem')).toHaveTextContent(copy.refusal.not_found),
    );
    await fireEvent.press(screen.getByTestId('join-accept'));
    await waitFor(() =>
      expect(screen.getByTestId('join-problem')).toHaveTextContent(copy.refusal.invite_expired),
    );
  });

  it('refuses a mangled token without a request', async () => {
    mockParams['t'] = 'short';
    await draw(<TournamentJoinScreen />);
    await waitFor(() => expect(screen.getByTestId('join-bad-link')).toBeTruthy());
    expect(screen.queryByTestId('join-accept')).toBeNull();
    expect(mockTournaments.claimPartnerInvitation).not.toHaveBeenCalled();
  });
});

describe('words', () => {
  it('no longer knows paid_entry_not_available', () => {
    expect(TOURNAMENT_PLAYER_REFUSALS as readonly string[]).not.toContain(
      'paid_entry_not_available',
    );
  });

  it('says every new sentence in both languages, and differently', () => {
    const keys = [
      'browseHeading',
      'browseEmpty',
      'sportAll',
      'organizedBy',
      'partnerByEmail',
      'partnerEmailLabel',
      'invitedByEmail',
      'shareDue',
      'payBy',
      'payOnWeb',
      'offlineNote',
      'joinTitle',
      'joinSignIn',
      'joinAccept',
      'joinBadLink',
    ] as const;
    for (const key of keys) {
      expect(TOURNAMENT_COPY.en[key].length).toBeGreaterThan(0);
      expect(TOURNAMENT_COPY.es[key].length).toBeGreaterThan(0);
      expect(TOURNAMENT_COPY.es[key]).not.toBe(TOURNAMENT_COPY.en[key]);
    }
  });
});

describe('TASK-245: tennis and table tennis rules', () => {
  it('says sets, tiebreaks and the match tiebreak for tennis, games to 11 for table tennis', () => {
    const en = TOURNAMENT_COPY.en;
    expect(
      rulesSummary({ ...TENNIS_USTA_FAC_2025_PRESET, finalSet: 'match_tiebreak' }, en),
    ).toEqual([
      'Advantage scoring',
      'Best of 3 sets of 6 games',
      'A 7-point tiebreak at 6–6',
      'A 10-point match tiebreak instead of the deciding set',
      'About 90 minutes a match',
    ]);
    expect(rulesSummary(TABLE_TENNIS_ITTF_2026_PRESET, en)).toEqual([
      'Best of 5 games to 11, win by 2',
      'About 30 minutes a match',
    ]);
    for (const line of rulesSummary(TENNIS_USTA_FAC_2025_PRESET, TOURNAMENT_COPY.es)) {
      expect(line).not.toMatch(/\{/u);
    }
  });
});

describe('TASK-245a: double elimination', () => {
  it('names a side by the bracket it comes from, and the grand final and its reset', () => {
    const en = TOURNAMENT_COPY.en;
    expect(drawSourceWords({ kind: 'loser', bracket: 'winners', round: 2, slot: 0 }, en)).toBe(
      'Loser of winners’ round 2, match 1',
    );
    expect(drawSourceWords({ kind: 'winner', round: 1, slot: 1 }, en)).toBe(
      'Winner of round 1, match 2',
    );
    expect(eliminationRoundName('grand_final', 1, 1, en)).toBe('Grand final');
    expect(eliminationRoundName('grand_final', 2, 0, en)).toBe('Grand final reset');
    expect(eliminationRoundName('losers', 4, 0, en)).toBe('Losers’ final');
    expect(eliminationRoundName('winners', 1, 2, en)).toBe('Round 1');
    expect(en.format.double_elimination).toBe('Double elimination');
    expect(TOURNAMENT_COPY.es.format.double_elimination).toBe('Doble eliminación');
    expect(
      drawSourceWords({ kind: 'winner', bracket: 'losers', round: 3, slot: 0 }, TOURNAMENT_COPY.es),
    ).toBe('Ganador de la ronda 3 de perdedores, partido 1');
  });
});
