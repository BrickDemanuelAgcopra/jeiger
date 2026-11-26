/**
 * Scores entered on the phone and queued until they reach the API, TASK-248
 * (`TRN-6`, `TRN-7`, PRD §12 q1402): a score form's boxes are read into games
 * (an empty row is a game not played, a box that is not a whole number refuses
 * the score), a queued item carries the match's entries and the result it
 * showed, the queue never holds an item twice nor more than its cap, an answered
 * item leaves it; and on the screen a saved score is queued **and** sent, kept
 * when there is no connection, and sent again by Send saved scores.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type {
  TournamentMatchDetailView,
  TournamentOfflineReplayView,
  TournamentOfflineScoreItem,
} from '@jeiger/contracts';

import { OfflineScores } from '@/components/tournaments/OfflineScores';
import { NetworkError } from '@/lib/api/client';
import { TOURNAMENT_COPY } from '@/lib/tournament-copy';
import {
  OFFLINE_QUEUE_MAX,
  afterReplay,
  enqueue,
  gamesOf,
  queuedItemOf,
} from '@/lib/tournament-offline';

jest.mock('expo-crypto', () => ({
  randomUUID: () => '0193a7c2-5d1e-4b3f-8a9c-0000000003ff',
}));

const mockStore = { value: null as string | null };
jest.mock('@/lib/session/secure-store', () => ({
  loadOfflineScores: async () => mockStore.value,
  saveOfflineScores: async (_id: string, value: string | null) => {
    mockStore.value = value;
  },
}));

const mockTournaments = { myMatches: jest.fn(), replayOfflineScores: jest.fn() };
jest.mock('@/lib/api/tournaments', () => ({
  myMatches: (...a: unknown[]) => mockTournaments.myMatches(...a),
  replayOfflineScores: (...a: unknown[]) => mockTournaments.replayOfflineScores(...a),
}));

const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000310';
const DIVISION = '0193a7c2-5d1e-4b3f-8a9c-000000000320';
const STAGE = '0193a7c2-5d1e-4b3f-8a9c-000000000330';
const MATCH = '0193a7c2-5d1e-4b3f-8a9c-000000000340';
const ENTRY_A = '0193a7c2-5d1e-4b3f-8a9c-000000000351';
const ENTRY_B = '0193a7c2-5d1e-4b3f-8a9c-000000000352';
const NOW = new Date('2027-02-06T12:30:00.000Z');
const copy = TOURNAMENT_COPY.en;

const MATCH_VIEW: TournamentMatchDetailView = {
  id: MATCH,
  tournamentId: TOURNAMENT,
  divisionId: DIVISION,
  divisionName: 'Open',
  stageId: STAGE,
  stageKind: 'round_robin',
  pool: null,
  round: 1,
  slot: 0,
  thirdPlace: false,
  entryA: { id: ENTRY_A, displayName: 'Ana' },
  entryB: { id: ENTRY_B, displayName: 'Ben' },
  status: 'scheduled',
  winnerEntry: null,
  outcome: null,
  games: [],
  courtLabel: null,
  scheduledAt: null,
  scheduleVersion: 0,
  confirmDueAt: null,
  reportedBySide: null,
  rulingRequired: false,
  latestResult: null,
  viewer: {
    side: 'a',
    staffRole: null,
    canReport: true,
    canConfirm: false,
    canDispute: false,
    canRule: false,
    canCorrect: false,
    canSchedule: false,
    canCall: false,
    canStart: false,
  },
};

const item = (clientId: string): TournamentOfflineScoreItem => {
  const made = queuedItemOf(MATCH_VIEW, [{ a: 11, b: 5 }], NOW, clientId);
  if (made === null) throw new Error('no item');
  return made;
};

afterEach(() => {
  mockStore.value = null;
  mockTournaments.myMatches.mockReset();
  mockTournaments.replayOfflineScores.mockReset();
});

describe('the queue', () => {
  it('reads a score form: empty rows are games not played, anything else must be whole numbers', () => {
    expect(
      gamesOf([
        { a: '11', b: '5' },
        { a: '', b: '' },
        { a: ' 9', b: '11 ' },
      ]),
    ).toEqual([
      { a: 11, b: 5 },
      { a: 9, b: 11 },
    ]);
    expect(gamesOf([{ a: '11', b: '' }])).toBeNull();
    expect(gamesOf([{ a: 'x', b: '5' }])).toBeNull();
    expect(gamesOf([{ a: '', b: '' }])).toBeNull();
  });

  it('carries the entries and the result the match showed', () => {
    expect(item('0193a7c2-5d1e-4b3f-8a9c-000000000361')).toEqual({
      clientId: '0193a7c2-5d1e-4b3f-8a9c-000000000361',
      matchId: MATCH,
      seenResultId: null,
      entryA: ENTRY_A,
      entryB: ENTRY_B,
      report: { outcome: 'played', games: [{ a: 11, b: 5 }], winner: null },
      recordedAt: NOW.toISOString(),
    });
    expect(queuedItemOf({ ...MATCH_VIEW, entryB: null }, [{ a: 11, b: 5 }], NOW, 'x')).toBeNull();
  });

  it('never holds an item twice nor more than its cap, and drops what was answered', () => {
    const first = item('0193a7c2-5d1e-4b3f-8a9c-000000000371');
    const once = enqueue([], first) ?? [];
    expect(enqueue(once, first)).toHaveLength(1);
    let full: TournamentOfflineScoreItem[] = [];
    for (let index = 0; index < OFFLINE_QUEUE_MAX; index += 1) {
      full = enqueue(full, item(`0193a7c2-5d1e-4b3f-8a9c-00000000038${String(index)}`)) ?? full;
    }
    expect(full).toHaveLength(OFFLINE_QUEUE_MAX);
    expect(enqueue(full, first)).toBeNull();
    const answer: TournamentOfflineReplayView = {
      results: [
        {
          clientId: first.clientId,
          status: 'conflict',
          conflict: 'stale_version',
          error: null,
          match: null,
        },
      ],
    };
    expect(afterReplay([first, ...full.slice(0, 1)], answer)).toEqual(full.slice(0, 1));
  });
});

describe('the screen', () => {
  it('queues a saved score, keeps it with no connection, and sends it again', async () => {
    mockTournaments.myMatches.mockResolvedValue([MATCH_VIEW]);
    mockTournaments.replayOfflineScores.mockRejectedValueOnce(new NetworkError('offline'));
    await render(
      <ThemeProvider>
        <OfflineScores tournamentId={TOURNAMENT} copy={copy} now={() => NOW} />
      </ThemeProvider>,
    );
    const form = `offline-${MATCH}`;
    await waitFor(() => {
      expect(screen.getByTestId(form)).toBeTruthy();
    });
    await fireEvent.changeText(screen.getByTestId(`${form}-a-0`), '11');
    await fireEvent.changeText(screen.getByTestId(`${form}-b-0`), '5');
    await fireEvent.press(screen.getByTestId(`${form}-save`));
    await waitFor(() => {
      expect(screen.getByTestId('offline-said')).toHaveTextContent(copy.offlineResult.offline);
    });
    expect(screen.getByTestId('offline-queued')).toHaveTextContent(/^1 saved/u);
    expect(JSON.parse(mockStore.value ?? '[]')).toHaveLength(1);

    mockTournaments.replayOfflineScores.mockImplementation(
      async (_id: string, items: TournamentOfflineScoreItem[]) => ({
        results: items.map((queued) => ({
          clientId: queued.clientId,
          status: 'applied',
          conflict: null,
          error: null,
          match: {
            ...MATCH_VIEW,
            status: 'awaiting_confirmation',
            viewer: { ...MATCH_VIEW.viewer, canReport: false },
          },
        })),
      }),
    );
    await fireEvent.press(screen.getByTestId('offline-send'));
    await waitFor(() => {
      expect(screen.getByTestId('offline-said')).toHaveTextContent(copy.offlineResult.applied);
    });
    const sent = mockTournaments.replayOfflineScores.mock.calls.at(
      -1,
    )?.[1] as TournamentOfflineScoreItem[];
    expect(sent.map((queued) => queued.clientId)).toEqual(['0193a7c2-5d1e-4b3f-8a9c-0000000003ff']);
    expect(mockStore.value).toBeNull();
    expect(screen.queryByTestId('offline-queued')).toBeNull();
    expect(screen.queryByTestId(form)).toBeNull();
  });

  it('refuses a score that is not whole numbers before anything is queued', async () => {
    mockTournaments.myMatches.mockResolvedValue([MATCH_VIEW]);
    await render(
      <ThemeProvider>
        <OfflineScores tournamentId={TOURNAMENT} copy={copy} now={() => NOW} />
      </ThemeProvider>,
    );
    const form = `offline-${MATCH}`;
    await waitFor(() => {
      expect(screen.getByTestId(form)).toBeTruthy();
    });
    await fireEvent.changeText(screen.getByTestId(`${form}-a-0`), '11');
    await fireEvent.press(screen.getByTestId(`${form}-save`));
    expect(screen.getByTestId('offline-said')).toHaveTextContent(copy.offlineInvalid);
    expect(mockTournaments.replayOfflineScores).not.toHaveBeenCalled();
    expect(mockStore.value).toBeNull();
  });
});
