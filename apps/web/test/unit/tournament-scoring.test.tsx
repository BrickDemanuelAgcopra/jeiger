/**
 * TASK-244e · `TRN-1`, `TRN-9` (the TASK-244d scoring layer, PRD §12 q1370):
 * the score boxes, the refusal facts, the match panel and the standings.
 *
 * - `scoreReportOf` reads games as pairs: an empty pair is no game, a
 *   half-filled or non-numeric pair names its box, a played match needs a game,
 *   and the winner is a side or "from the score".
 * - The facts a scoring refusal carries survive the trip through an
 *   `ActionFailure`'s string details (`scoringDetailsOf` → `conflictsOf`,
 *   `affectedMatchIdsOf`).
 * - `MatchPanel` draws exactly the controls the view's `viewer` flags allow
 *   (staff ones only in the console); Enter score sends the boxes with an
 *   Idempotency-Key and the same key on a retry; an impossible score is worded
 *   with its game; a schedule clash names each match; a correction answered
 *   `ruling_required` names the started matches beside Uphold and Reject.
 * - `TournamentStandings` draws rank, record, games, points and why, in the
 *   reader's language.
 * - Every new refusal, score problem and clash is worded in both languages.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SCHEDULE_PROBLEM_KINDS,
  TABLE_TENNIS_ITTF_2026_PRESET,
  TENNIS_USTA_FAC_2025_PRESET,
  type TournamentMatchDetailView,
  type TournamentMatchViewer,
  type TournamentStandingsView,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import { failure } from '@/actions/action-result';
import { RulesetSummary } from '@/components/tournaments/ruleset-summary';
import { CSRF_FIELD } from '@/lib/csrf-field';
import {
  MATCH_PROBLEMS,
  affectedMatchIdsOf,
  conflictsOf,
  gameBoxesFor,
  matchNameOf,
  matchesIPlay,
  scoreReportOf,
  scoringDetailsOf,
  sortMatches,
} from '@/lib/tournament-scoring';
import { TOURNAMENT_REFUSALS } from '@/components/tournaments/tournament-form-error';
import { TournamentStandings } from '@/components/tournaments/tournament-standings';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const actions = vi.hoisted(() => ({
  scoreMatch: vi.fn(),
  answerMatch: vi.fn(),
  scheduleMatch: vi.fn(),
  runMatch: vi.fn(),
}));
vi.mock('@/actions/tournament.actions', () => actions);

const { MatchPanel } = await import('@/components/tournaments/match-controls');

afterEach(() => {
  cleanup();
  for (const action of Object.values(actions)) action.mockReset();
  router.refresh.mockReset();
});

const id = (n: number): string => `0193a7c2-5d1e-4b3f-8a9c-${String(n).padStart(12, '0')}`;
const TOURNAMENT = id(100);

const NOBODY: TournamentMatchViewer = {
  side: null,
  staffRole: null,
  canReport: false,
  canConfirm: false,
  canDispute: false,
  canRule: false,
  canCorrect: false,
  canSchedule: false,
  canCall: false,
  canStart: false,
};

function match(
  overrides: Partial<Omit<TournamentMatchDetailView, 'viewer'>> & {
    viewer?: Partial<TournamentMatchViewer>;
  } = {},
): TournamentMatchDetailView {
  const { viewer, ...rest } = overrides;
  return {
    id: id(1),
    tournamentId: TOURNAMENT,
    divisionId: id(10),
    divisionName: 'Open doubles',
    stageId: id(20),
    stageKind: 'single_elimination',
    pool: null,
    round: 1,
    slot: 0,
    thirdPlace: false,
    entryA: { id: id(31), displayName: 'Ana / Bea' },
    entryB: { id: id(32), displayName: 'Cy / Dee' },
    status: 'in_progress',
    winnerEntry: null,
    outcome: null,
    games: [],
    courtLabel: 'Court 1',
    scheduledAt: '2026-12-01T15:00:00.000Z',
    scheduleVersion: 1,
    confirmDueAt: null,
    reportedBySide: null,
    rulingRequired: false,
    latestResult: null,
    ...rest,
    viewer: { ...NOBODY, ...viewer },
  };
}

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

function renderPanel(
  view: TournamentMatchDetailView,
  options: { console?: boolean; locale?: 'en' | 'es'; names?: Record<string, string> } = {},
): void {
  const locale = options.locale ?? 'en';
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      <MatchPanel
        csrf="csrf"
        tournamentId={TOURNAMENT}
        match={view}
        timezone="America/New_York"
        gameBoxes={3}
        matchNames={options.names ?? { [view.id]: 'Open doubles · round 1, match 1' }}
        {...(options.console === true ? { console: true } : {})}
      />
    </NextIntlClientProvider>,
  );
}

describe('scoreReportOf', () => {
  it('reads games as pairs, skipping empty ones', () => {
    expect(
      scoreReportOf(
        form({
          outcome: 'played',
          winner: '',
          'games.0.a': '11',
          'games.0.b': '7',
          'games.1.a': '',
          'games.1.b': '',
          'games.2.a': '11',
          'games.2.b': '5',
        }),
      ),
    ).toEqual({
      ok: true,
      report: {
        outcome: 'played',
        winner: null,
        games: [
          { a: 11, b: 7 },
          { a: 11, b: 5 },
        ],
      },
    });
  });

  it('names a half-filled or unreadable box, never a zero', () => {
    expect(scoreReportOf(form({ outcome: 'played', 'games.0.a': '11', 'games.0.b': '' }))).toEqual({
      ok: false,
      paths: ['games.0.b'],
    });
    expect(
      scoreReportOf(form({ outcome: 'played', 'games.0.a': '-1', 'games.0.b': '1.5' })),
    ).toEqual({ ok: false, paths: ['games.0.a', 'games.0.b'] });
    // TASK-246: a basketball score reaches past 99, up to `GAME_SCORE_MAX` (199).
    expect(
      scoreReportOf(form({ outcome: 'played', 'games.0.a': '102', 'games.0.b': '98' })),
    ).toEqual({
      ok: true,
      report: { outcome: 'played', games: [{ a: 102, b: 98 }], winner: null },
    });
    expect(
      scoreReportOf(form({ outcome: 'played', 'games.0.a': '200', 'games.0.b': '3' })),
    ).toEqual({ ok: false, paths: ['games.0.a'] });
  });

  it('needs a game when played, a known outcome, and a side or nothing as the winner', () => {
    expect(scoreReportOf(form({ outcome: 'played' }))).toEqual({ ok: false, paths: ['games'] });
    expect(scoreReportOf(form({ outcome: 'abandoned' }))).toEqual({
      ok: false,
      paths: ['outcome'],
    });
    expect(scoreReportOf(form({ outcome: 'walkover', winner: 'c' }))).toEqual({
      ok: false,
      paths: ['winner'],
    });
    expect(scoreReportOf(form({ outcome: 'walkover', winner: 'b' }))).toEqual({
      ok: true,
      report: { outcome: 'walkover', winner: 'b', games: [] },
    });
  });
});

describe('refusal facts', () => {
  it('keeps the problem and game, each clash and the affected matches as strings', () => {
    const details = scoringDetailsOf({
      reason: 'schedule_conflict',
      problem: 'game_margin',
      game: 0,
      problems: [
        { kind: 'court_overlap', matchId: id(1), otherMatchId: id(2) },
        { kind: 'court_overlap', matchId: id(1), otherMatchId: id(2) },
        { kind: 'player_rest', matchId: id(1), otherMatchId: id(3), userId: id(9) },
        { kind: 'invented', matchId: id(1), otherMatchId: id(4) },
        'junk',
      ],
      affectedMatchIds: [id(5), id(6), 7],
    });
    expect(details).toEqual({
      problem: 'game_margin',
      game: '0',
      conflicts: `court_overlap@${id(1)}@${id(2)},player_rest@${id(1)}@${id(3)}`,
      affectedMatchIds: `${id(5)},${id(6)}`,
    });
    expect(conflictsOf(details)).toEqual([
      { kind: 'court_overlap', matchId: id(1), otherMatchId: id(2) },
      { kind: 'player_rest', matchId: id(1), otherMatchId: id(3) },
    ]);
    expect(affectedMatchIdsOf(details)).toEqual([id(5), id(6)]);
    expect(scoringDetailsOf({ problem: 'not_a_problem' })).toEqual({});
    expect(conflictsOf(undefined)).toEqual([]);
  });
});

describe('matches', () => {
  it('draws the longest match the snapshot allows, five without one', () => {
    expect(gameBoxesFor(null)).toBe(5);
    expect(
      gameBoxesFor({
        sport: 'pickleball',
        scoring: 'side_out',
        gamesPerMatch: 3,
        finalGamesPerMatch: 5,
        pointsToWin: 11,
        winBy: 2,
        pointCap: null,
        formats: ['single_elimination'],
        entryKinds: ['doubles'],
        tiebreakOrder: ['matches_won', 'lot'],
        matchMinutes: 25,
      }),
    ).toBe(5);
  });

  it('orders pools before the knockout, the bronze after the final, and lists my own', () => {
    const final = match({ id: id(1), round: 2 });
    const bronze = match({ id: id(2), round: 2, thirdPlace: true });
    const semi = match({ id: id(3), round: 1, slot: 1, viewer: { side: 'a' } });
    const pool = match({ id: id(4), stageKind: 'pools', pool: 0, round: 3 });
    expect(sortMatches([bronze, final, semi, pool]).map((m) => m.id)).toEqual([
      id(4),
      id(3),
      id(1),
      id(2),
    ]);
    expect(matchesIPlay([bronze, final, semi, pool]).map((m) => m.id)).toEqual([id(3)]);
    const name = (
      key: string,
      v: { division: string; round: number; match: number; pool: string },
    ) => `${key}|${v.division}|${v.pool}|${String(v.round)}|${String(v.match)}`;
    expect(matchNameOf(pool, name)).toBe('pool|Open doubles|A|3|1');
    expect(matchNameOf(bronze, name)).toBe('third|Open doubles||2|1');
    expect(matchNameOf(semi, name)).toBe('round|Open doubles||1|2');
    // TASK-245a: a double elimination's match is named by its bracket.
    const losers = match({
      id: id(5),
      stageKind: 'double_elimination',
      bracket: 'losers',
      round: 3,
    });
    const reset = match({
      id: id(6),
      stageKind: 'double_elimination',
      bracket: 'grand_final',
      round: 2,
    });
    const named = (key: string, v: { round: number; bracket: string }) =>
      `${key}|${v.bracket}|${String(v.round)}`;
    expect(matchNameOf(losers, named)).toBe('bracketRound|losers|3');
    expect(matchNameOf(reset, named)).toBe('grandFinalReset|grand_final|2');
    const winners = match({ id: id(7), stageKind: 'double_elimination', bracket: 'winners' });
    expect(sortMatches([reset, losers, winners]).map((m) => m.id)).toEqual([id(7), id(5), id(6)]);
  });
});

describe('MatchPanel', () => {
  it('draws nothing to press when the viewer may do nothing', () => {
    renderPanel(match());
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByTestId('match-when').textContent).toMatch(/Court 1 · /u);
  });

  it('a player enters the score with a key, and a refused retry keeps the key', async () => {
    actions.scoreMatch.mockResolvedValueOnce(
      failure('no', {
        code: 'tournament:invalid_score',
        details: { problem: 'game_margin', game: '0' },
      }),
    );
    renderPanel(match({ viewer: { side: 'a', canReport: true } }));
    const scoreForm = screen.getByTestId('match-score-form-report');
    fireEvent.change(within(scoreForm).getByLabelText('Game 1: Ana / Bea', { exact: true }), {
      target: { value: '11' },
    });
    fireEvent.change(within(scoreForm).getByLabelText('Game 1: Cy / Dee', { exact: true }), {
      target: { value: '10' },
    });
    fireEvent.click(within(scoreForm).getByRole('button', { name: 'Save score' }));
    await waitFor(() => expect(actions.scoreMatch).toHaveBeenCalledTimes(1));
    const first = actions.scoreMatch.mock.calls[0]?.[1] as FormData;
    expect(first.get('mode')).toBe('report');
    expect(first.get('matchId')).toBe(id(1));
    expect(first.get('games.0.a')).toBe('11');
    expect(first.get('games.0.b')).toBe('10');
    expect(first.get('outcome')).toBe('played');
    expect(first.get(CSRF_FIELD)).toBe('csrf');
    expect((await screen.findByTestId('tournament-refusal')).textContent).toBe(
      'Game 1 wasn’t won by enough points.',
    );
    // The boxes kept what was typed.
    expect(
      (within(scoreForm).getByLabelText('Game 1: Cy / Dee', { exact: true }) as HTMLInputElement)
        .value,
    ).toBe('10');

    actions.scoreMatch.mockResolvedValueOnce({ ok: true, data: null });
    fireEvent.click(within(scoreForm).getByRole('button', { name: 'Save score' }));
    await waitFor(() => expect(actions.scoreMatch).toHaveBeenCalledTimes(2));
    const second = actions.scoreMatch.mock.calls[1]?.[1] as FormData;
    expect(second.get('idempotencyKey')).toBe(first.get('idempotencyKey'));
    expect(typeof first.get('idempotencyKey')).toBe('string');
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it('the other side confirms or disputes, with a reason', async () => {
    actions.answerMatch.mockResolvedValue({ ok: true, data: null });
    renderPanel(
      match({
        status: 'awaiting_confirmation',
        games: [
          { a: 11, b: 7 },
          { a: 11, b: 5 },
        ],
        reportedBySide: 'a',
        confirmDueAt: '2026-12-02T15:00:00.000Z',
        viewer: { side: 'b', canConfirm: true, canDispute: true },
      }),
    );
    expect(screen.getByText('Reported score: 11–7, 11–5. Is it right?')).toBeTruthy();
    const dispute = screen.getByRole('form', { name: 'Dispute the score' });
    fireEvent.change(within(dispute).getByLabelText('What’s wrong with it?'), {
      target: { value: 'Game 2 was 9–11' },
    });
    fireEvent.click(within(dispute).getByRole('button', { name: 'Dispute' }));
    await waitFor(() => expect(actions.answerMatch).toHaveBeenCalledTimes(1));
    const sent = actions.answerMatch.mock.calls[0]?.[1] as FormData;
    expect(sent.get('move')).toBe('dispute');
    expect(sent.get('reason')).toBe('Game 2 was 9–11');
    expect(sent.get('idempotencyKey')).toBeTruthy();

    const confirm = screen.getByRole('form', { name: 'Confirm the score' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(actions.answerMatch).toHaveBeenCalledTimes(2));
    expect((actions.answerMatch.mock.calls[1]?.[1] as FormData).get('move')).toBe('confirm');
  });

  it('staff controls draw only in the console', () => {
    const staffView = match({
      status: 'scheduled',
      viewer: { staffRole: 'organizer', canSchedule: true, canCall: true, canReport: true },
    });
    renderPanel(staffView);
    expect(screen.queryByTestId('match-schedule-form')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Call to court' })).toBeNull();
    cleanup();
    renderPanel(staffView, { console: true });
    expect(screen.getByTestId('match-schedule-form')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Call to court' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    // Pre-filled in the tournament's zone: 15:00Z is 10:00 in New York.
    expect((screen.getByLabelText('Time') as HTMLInputElement).value).toBe('10:00');
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe('2026-12-01');
  });

  it('a schedule clash names each match', async () => {
    actions.scheduleMatch.mockResolvedValueOnce(
      failure('clash', {
        code: 'tournament:schedule_conflict',
        details: { conflicts: `court_overlap@${id(1)}@${id(2)}` },
      }),
    );
    renderPanel(
      match({ status: 'scheduled', viewer: { staffRole: 'organizer', canSchedule: true } }),
      {
        console: true,
        names: { [id(1)]: 'Open doubles · round 1, match 1', [id(2)]: 'Mixed · round 1, match 2' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save court and time' }));
    const list = await screen.findByTestId('schedule-conflicts');
    expect(list.textContent).toBe(
      'This match is on the same court at the same time as Mixed · round 1, match 2.',
    );
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('a correction answered ruling_required names the started matches beside Uphold and Reject', async () => {
    actions.scoreMatch.mockResolvedValueOnce(
      failure('held', {
        code: 'tournament:ruling_required',
        details: { affectedMatchIds: id(2) },
      }),
    );
    actions.answerMatch.mockResolvedValueOnce({ ok: true, data: null });
    renderPanel(
      match({
        status: 'final',
        winnerEntry: id(31),
        outcome: 'played',
        games: [
          { a: 11, b: 7 },
          { a: 11, b: 5 },
        ],
        viewer: { staffRole: 'organizer', canCorrect: true },
      }),
      { console: true, names: { [id(1)]: 'Semi', [id(2)]: 'Final' } },
    );
    expect(screen.getByTestId('match-score').textContent).toBe('Final: 11–7, 11–5. Ana / Bea won.');
    const correction = screen.getByTestId('match-score-form-correction');
    fireEvent.change(within(correction).getByLabelText('Game 1: Ana / Bea', { exact: true }), {
      target: { value: '7' },
    });
    fireEvent.change(within(correction).getByLabelText('Game 1: Cy / Dee', { exact: true }), {
      target: { value: '11' },
    });
    fireEvent.change(within(correction).getByLabelText('Reason'), {
      target: { value: 'Scorecard misread' },
    });
    fireEvent.click(within(correction).getByRole('button', { name: 'Save the correction' }));
    await waitFor(() => expect(actions.scoreMatch).toHaveBeenCalledTimes(1));
    expect((actions.scoreMatch.mock.calls[0]?.[1] as FormData).get('mode')).toBe('correction');
    const decision = await screen.findByTestId('match-correction-decision');
    expect(within(decision).getByTestId('match-affected').textContent).toBe('Final');
    fireEvent.change(within(decision).getByLabelText('Reason for the decision'), {
      target: { value: 'The final stands as played' },
    });
    fireEvent.click(within(decision).getByRole('button', { name: 'Uphold' }));
    await waitFor(() => expect(actions.answerMatch).toHaveBeenCalledTimes(1));
    const sent = actions.answerMatch.mock.calls[0]?.[1] as FormData;
    expect(sent.get('move')).toBe('uphold');
    expect(sent.get('reason')).toBe('The final stands as played');
  });

  it('a held correction offers Uphold and Reject on a later visit', () => {
    renderPanel(
      match({
        status: 'final',
        winnerEntry: id(31),
        rulingRequired: true,
        viewer: { staffRole: 'director', canRule: true },
      }),
      { console: true, locale: 'es' },
    );
    const decision = screen.getByTestId('match-correction-decision');
    expect(within(decision).getByRole('button', { name: 'Confirmar corrección' })).toBeTruthy();
    expect(within(decision).getByRole('button', { name: 'Rechazar' })).toBeTruthy();
    expect(screen.queryByTestId('match-score-form-correction')).toBeNull();
  });
});

describe('TournamentStandings', () => {
  const standings: TournamentStandingsView = {
    divisionId: id(10),
    tiebreakOrder: ['matches_won', 'head_to_head', 'point_differential', 'lot'],
    pools: [
      {
        pool: 0,
        complete: false,
        rows: [
          {
            entryId: id(31),
            displayName: 'Ana / Bea',
            rank: 1,
            played: 2,
            won: 2,
            lost: 0,
            gamesWon: 4,
            gamesLost: 1,
            pointsFor: 52,
            pointsAgainst: 40,
            decidedBy: 'matches_won',
            explanation: 'Placed by matches won (2–0).',
          },
          {
            entryId: id(32),
            displayName: 'Cy / Dee',
            rank: 2,
            played: 2,
            won: 0,
            lost: 2,
            gamesWon: 1,
            gamesLost: 4,
            pointsFor: 40,
            pointsAgainst: 52,
            decidedBy: null,
            explanation: 'The only entry left to place.',
          },
        ],
      },
    ],
  };

  function renderStandings(locale: 'en' | 'es', view: TournamentStandingsView | null): void {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
        <TournamentStandings divisionName="Open doubles" standings={view} />
      </NextIntlClientProvider>,
    );
  }

  it('draws each row with its record and why, saying the pool is still in play', () => {
    renderStandings('en', standings);
    const rows = screen.getAllByTestId('standings-row');
    expect(rows.map((row) => row.dataset['rank'])).toEqual(['1', '2']);
    expect(rows[0]?.textContent).toContain('2–0 (2 played)');
    expect(rows[0]?.textContent).toContain('52–40');
    expect(within(rows[0] as HTMLElement).getByTestId('standings-why').textContent).toBe(
      'Placed by matches won (2–0).',
    );
    expect(screen.getByText('Still being played: the order can change.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Pool A' })).toBeTruthy();
  });

  it('words the reason in Spanish, and says when the standings could not be read', () => {
    renderStandings('es', standings);
    expect(screen.getAllByTestId('standings-why')[1]?.textContent).toBe(
      'La única inscripción que quedaba por colocar.',
    );
    cleanup();
    renderStandings('en', null);
    expect(screen.getByText('The standings could not be read just now.')).toBeTruthy();
  });
});

describe('copy', () => {
  it('words every scoring refusal, score problem and clash in both languages', () => {
    for (const reason of [
      'invalid_score',
      'match_not_ready',
      'own_report',
      'confirm_window_closed',
      'ruling_required',
      'schedule_conflict',
    ]) {
      expect(TOURNAMENT_REFUSALS as readonly string[]).toContain(reason);
    }
    for (const messages of [en, es]) {
      const tournaments = messages.tournaments as unknown as {
        scoreProblem: Record<string, string>;
        scoring: { conflict: Record<string, string> };
      };
      for (const problem of MATCH_PROBLEMS) {
        expect(tournaments.scoreProblem[problem], problem).toMatch(/\S/u);
      }
      const SINGLE_MATCH_KINDS = new Set<string>(['work_self', 'daily_cap']);
      for (const kind of SCHEDULE_PROBLEM_KINDS) {
        // `work_self` (a match naming its own team) and `daily_cap` (a team's day over the cap) are
        // about one match, so they name no other.
        expect(tournaments.scoring.conflict[kind], kind).toMatch(
          SINGLE_MATCH_KINDS.has(kind) ? /\{match\}/u : /\{match\}.*\{other\}/u,
        );
      }
    }
  });
});

describe('TASK-245: tennis and table tennis rules', () => {
  it('draws as many rows as the longest match: sets in tennis, games in table tennis', () => {
    expect(gameBoxesFor(TENNIS_USTA_FAC_2025_PRESET)).toBe(3);
    expect(gameBoxesFor({ ...TENNIS_USTA_FAC_2025_PRESET, finalSetsPerMatch: 5 })).toBe(5);
    expect(gameBoxesFor({ ...TABLE_TENNIS_ITTF_2026_PRESET, finalGamesPerMatch: 7 })).toBe(7);
  });

  it('says each sport’s rules in its own words, in both languages', () => {
    for (const locale of ['en', 'es'] as const) {
      render(
        <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
          <RulesetSummary
            rules={{ ...TENNIS_USTA_FAC_2025_PRESET, finalSet: 'match_tiebreak' }}
            testId="tennis"
          />
          <RulesetSummary rules={TABLE_TENNIS_ITTF_2026_PRESET} testId="table-tennis" />
        </NextIntlClientProvider>,
      );
      const tennis = screen.getByTestId('tennis').textContent ?? '';
      const tableTennis = screen.getByTestId('table-tennis').textContent ?? '';
      if (locale === 'en') {
        expect(tennis).toContain('Best of 3 sets');
        expect(tennis).toContain('a 7-point tiebreak at 6–6');
        expect(tennis).toContain('A 10-point match tiebreak instead of the deciding set');
        expect(tableTennis).toContain('First to 11, win by 2');
      } else {
        expect(tennis).toContain('Al mejor de 3 sets');
        expect(tennis).toContain('tie-break a 7 puntos con 6–6');
      }
      expect(tennis).not.toMatch(/\{|tournaments\./u);
      expect(tableTennis).not.toMatch(/\{|tournaments\./u);
      cleanup();
    }
  });
});
