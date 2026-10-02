/**
 * `/games` and `/games/leaderboard` (`RPS-7`; P64 · TASK-064).
 *
 * The API is mocked at the module the screens import, so what is under test
 * is what each screen does with a parsed answer: the record's tiles, the
 * badges filtered to the RPS keys, history rows through the contracts
 * projection with "older games" carrying the cursor; and on the board, the
 * viewer's own row marked, the opt-out rendered as a sentence, and a board
 * that was never built rendered as one too.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { RpsHistoryEntry, RpsLeaderboard, RpsPlayerStats } from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

const mockGames = { gameHistory: jest.fn(), myGameStats: jest.fn(), leaderboard: jest.fn() };
jest.mock('@/lib/api/games', () => ({
  gameHistory: (...args: unknown[]) => mockGames.gameHistory(...args),
  myGameStats: (...args: unknown[]) => mockGames.myGameStats(...args),
  leaderboard: (...args: unknown[]) => mockGames.leaderboard(...args),
}));
const mockProfile = { myProfile: jest.fn() };
jest.mock('@/lib/api/profile', () => ({
  myProfile: (...args: unknown[]) => mockProfile.myProfile(...args),
}));
const mockFlags = { virtual_goods: false };
jest.mock('@/lib/api/flags', () => ({
  myFlagsOf: async () => ({ ...mockFlags }),
}));
jest.mock('@/lib/session/use-session', () => ({
  useSession: () => ({ status: 'signed-in', user: { id: 'u-me' }, tokens: null }),
}));
// `Screen` reads the insets; there is no provider in a test, and zero is the honest answer.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));
const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('expo-router', () => ({
  // Delegated: a factory runs before this file's `const`s, so `router: mockRouter` would be undefined.
  router: {
    push: (...args: unknown[]) => mockRouter.push(...args),
    replace: (...args: unknown[]) => mockRouter.replace(...args),
  },
  // The screens read on focus; in a test there is no navigator, so focus is "mounted".
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));

import GamesScreen from '../app/games/index';
import LeaderboardScreen from '../app/games/leaderboard';

const STATS: RpsPlayerStats = {
  userId: 'u-me',
  played: 3,
  wins: 2,
  losses: 1,
  forfeitsGiven: 0,
  forfeitsTaken: 1,
  fallbacks: 0,
  currentStreak: 0,
  bestStreak: 2,
  lastPlayedAt: '2026-09-17T10:00:00.000Z',
  computedAt: '2026-09-17T12:00:00.000Z',
};

const ENTRY: RpsHistoryEntry = {
  gameId: '9a111111-0000-4000-8000-00000000000c',
  eventId: '9a222222-0000-4000-8000-00000000000c',
  eventTitle: 'Ramen night',
  state: 'Finished',
  seat: 'challengee',
  bestOf: 3,
  scores: { me: 1, opponent: 2 },
  opponent: { name: 'Kim' },
  cycles: [
    { cycleNo: 1, myPick: 'scissors', opponentPick: 'rock', outcome: 'loss', reason: 'played' },
  ],
  finalResult: { outcome: 'loss', myPercent: 100, opponentPercent: 0 },
  decidedAt: '2026-09-17T10:00:00.000Z',
};

const PROFILE = {
  userId: 'u-me',
  displayName: 'Ravi',
  badges: [
    {
      badgeKey: 'rps_first_win',
      label: 'First win',
      status: 'active',
      grantedAt: '2026-09-17T00:00:00.000Z',
      revokedAt: null,
    },
    {
      badgeKey: 'elite_gold',
      label: 'Elite',
      status: 'active',
      grantedAt: '2026-09-17T00:00:00.000Z',
      revokedAt: null,
    },
    {
      badgeKey: 'rps_veteran',
      label: 'RPS veteran',
      status: 'revoked',
      grantedAt: '2026-09-17T00:00:00.000Z',
      revokedAt: '2026-09-18T00:00:00.000Z',
    },
  ],
};

function board(overrides: Partial<RpsLeaderboard> = {}): RpsLeaderboard {
  return {
    period: 'weekly',
    periodKey: '2026-W38',
    region: null,
    computedAt: '2026-09-17T03:15:00.000Z',
    entries: [
      { rank: 1, userId: 'u-ada', displayName: 'Ada', wins: 3, played: 3, winRatePct: 100 },
      { rank: 2, userId: 'u-me', displayName: 'Ravi', wins: 2, played: 3, winRatePct: 67 },
    ],
    viewer: { rank: 2, hidden: false, region: 'US' },
    ...overrides,
  };
}

const wrap = (element: React.ReactElement) => (
  <ThemeProvider initial="dark">{element}</ThemeProvider>
);

beforeEach(() => {
  jest.clearAllMocks();
  mockProfile.myProfile.mockResolvedValue(PROFILE);
  mockGames.myGameStats.mockResolvedValue(STATS);
  mockGames.gameHistory.mockResolvedValue({ items: [ENTRY], nextCursor: 'c2', hasMore: true });
  mockGames.leaderboard.mockResolvedValue(board());
});

describe('GamesScreen', () => {
  it('links the shop only where the economy is on for this viewer (P102c)', async () => {
    mockFlags.virtual_goods = false;
    const off = await render(wrap(<GamesScreen />));
    await waitFor(() => expect(screen.getByTestId('stats-wins')).toBeTruthy());
    expect(screen.queryByTestId('games-shop-link')).toBeNull();
    await off.unmount();

    mockFlags.virtual_goods = true;
    const on = await render(wrap(<GamesScreen />));
    await fireEvent.press(await screen.findByTestId('games-shop-link'));
    expect(mockRouter.push).toHaveBeenCalledWith('/games/shop');
    await on.unmount();
    mockFlags.virtual_goods = false;
  });

  it('draws the record, only the active RPS badges, and the history through the projection', async () => {
    await render(wrap(<GamesScreen />));
    await waitFor(() => expect(screen.getByTestId('stats-wins')).toBeTruthy());
    expect(screen.getByTestId('stats-wins').props.accessibilityLabel).toBe('Wins, 2');

    expect(screen.getByTestId('badge-rps_first_win')).toBeTruthy();
    expect(screen.queryByText('Elite')).toBeNull();
    expect(screen.queryByText('RPS veteran')).toBeNull();

    const row = screen.getByTestId(`history-row-${ENTRY.gameId}`);
    expect(row.props.accessibilityLabel).toMatch(/Kim, Ramen night/u);
    expect(row.props.accessibilityLabel).toMatch(/1 to 2/u);
    expect(row.props.accessibilityLabel).toMatch(/loss/u);
  });

  it('asks for older games with the cursor the API handed back', async () => {
    mockGames.gameHistory
      .mockResolvedValueOnce({ items: [ENTRY], nextCursor: 'c2', hasMore: true })
      .mockResolvedValueOnce({
        items: [{ ...ENTRY, gameId: '9a111111-0000-4000-8000-00000000000d' }],
        nextCursor: null,
        hasMore: false,
      });
    await render(wrap(<GamesScreen />));
    await waitFor(() => expect(screen.getByTestId('history-more')).toBeTruthy());
    await act(async () => {
      fireEvent.press(screen.getByTestId('history-more'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('history-row-9a111111-0000-4000-8000-00000000000d')).toBeTruthy(),
    );
    expect(mockGames.gameHistory).toHaveBeenLastCalledWith('c2');
    expect(screen.queryByTestId('history-more')).toBeNull();
  });

  it('shows the empty state and no badge for a new player', async () => {
    mockProfile.myProfile.mockResolvedValue({ ...PROFILE, badges: [] });
    mockGames.gameHistory.mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
    await render(wrap(<GamesScreen />));
    await waitFor(() => expect(screen.getByTestId('no-badges')).toBeTruthy());
    expect(screen.getByText('Nothing here yet')).toBeTruthy();
  });
});

describe('LeaderboardScreen', () => {
  it('marks the viewer’s row and names their rank', async () => {
    await render(wrap(<LeaderboardScreen />));
    await waitFor(() => expect(screen.getByTestId('your-rank')).toBeTruthy());
    expect(screen.getByText('Your rank: 2')).toBeTruthy();
    expect(screen.getByTestId('board-row-2').props.accessibilityLabel).toContain('(You)');
    expect(screen.getByTestId('board-row-1').props.accessibilityLabel).not.toContain('(You)');
    expect(mockGames.leaderboard).toHaveBeenCalledWith('weekly', null);
  });

  it('renders the opt-out as a sentence, not an absence', async () => {
    mockGames.leaderboard.mockResolvedValue(
      board({ entries: [board().entries[0]!], viewer: { rank: null, hidden: true, region: null } }),
    );
    await render(wrap(<LeaderboardScreen />));
    await waitFor(() => expect(screen.getByTestId('leaderboard-hidden')).toBeTruthy());
    expect(screen.queryByTestId('your-rank')).toBeNull();
    expect(screen.getByTestId('board-row-1')).toBeTruthy();
  });

  it('says so when the board has never been built', async () => {
    mockGames.leaderboard.mockResolvedValue(
      board({ computedAt: null, entries: [], viewer: { rank: null, hidden: false, region: null } }),
    );
    await render(wrap(<LeaderboardScreen />));
    await waitFor(() => expect(screen.getByText('Not built yet')).toBeTruthy());
  });
});
