/**
 * Scoring on the web, as pure functions (TASK-244e · `TRN-1`, `TRN-9`; the
 * TASK-244d API, PRD §12 q1370).
 *
 * No `server-only` and no `'use client'`: the Server Actions, the match
 * controls, the pages and the unit tests all import it. It holds:
 *
 * - how many game boxes a score form draws (the frozen snapshot's longest
 *   match) and how the boxes are read into the API's `MatchReport` — an empty
 *   pair is no game, a half-filled pair is a box to fix, never a zero;
 * - the refusal facts a scoring answer carries (`invalid_score`'s problem and
 *   game, `schedule_conflict`'s problems, `ruling_required`'s affected matches)
 *   flattened to the strings an `ActionFailure` may carry, and read back;
 * - the order a list of matches is drawn in, and a match's two names.
 *
 * What a viewer may do is never decided here: every control is the match
 * view's own `viewer` flags, which the API computes with the rule it enforces.
 */

import {
  GAME_SCORE_MAX,
  MATCH_OUTCOMES,
  SCHEDULE_PROBLEM_KINDS,
  maxMatchRows,
  type GameScore,
  type MatchOutcome,
  type MatchProblem,
  type MatchReport,
  type MatchSide,
  type ScheduleProblemKind,
  type TournamentMatchDetailView,
  type TournamentRulesetSettings,
} from '@jeiger/contracts';

import { poolLetter } from '@/lib/tournament-view';

/* ------------------------------------------------------------- game boxes */

/** The API's ceiling on games in one report (`TournamentMatchReportDto`'s `ArrayMaxSize`). */
export const GAMES_MAX = 7;

/**
 * How many game rows a score form draws: the snapshot's longest match — games,
 * or sets in tennis (`maxMatchRows`; the final may play more), or five when the
 * tournament carries no snapshot.
 */
export function gameBoxesFor(rules: TournamentRulesetSettings | null): number {
  if (rules === null) return 5;
  return Math.min(GAMES_MAX, maxMatchRows(rules));
}

/** The control names of one game's two boxes. */
export const gameBoxName = (game: number, side: MatchSide): string =>
  `games.${String(game)}.${side}`;

export type ScoreReading =
  | { readonly ok: true; readonly report: MatchReport }
  | { readonly ok: false; readonly paths: readonly string[] };

/** `GameScoreSchema`'s ceiling: two digits of points. */
const POINTS = /^\d{1,3}$/u;

function text(form: Pick<FormData, 'get'>, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The boxes of a score form as the API's report. `outcome` must be one of the
 * catalogue's; `winner` is a side or empty ("decide from the score"); each game
 * is both boxes or neither, whole points from 0. Which scores the rules allow
 * is the API's to judge (`invalid_score`), never restated here.
 */
export function scoreReportOf(form: Pick<FormData, 'get'>): ScoreReading {
  const paths: string[] = [];
  const outcomeText = text(form, 'outcome');
  const outcome = (MATCH_OUTCOMES as readonly string[]).includes(outcomeText)
    ? (outcomeText as MatchOutcome)
    : undefined;
  if (outcome === undefined) paths.push('outcome');
  const winnerText = text(form, 'winner');
  const winner: MatchSide | null = winnerText === 'a' || winnerText === 'b' ? winnerText : null;
  if (winnerText !== '' && winner === null) paths.push('winner');

  const games: GameScore[] = [];
  for (let game = 0; game < GAMES_MAX; game += 1) {
    const a = text(form, gameBoxName(game, 'a'));
    const b = text(form, gameBoxName(game, 'b'));
    if (a === '' && b === '') continue;
    // TASK-246: up to `GAME_SCORE_MAX` (a basketball score).
    const readA = POINTS.test(a) && Number(a) <= GAME_SCORE_MAX ? Number(a) : undefined;
    const readB = POINTS.test(b) && Number(b) <= GAME_SCORE_MAX ? Number(b) : undefined;
    if (readA === undefined) paths.push(gameBoxName(game, 'a'));
    if (readB === undefined) paths.push(gameBoxName(game, 'b'));
    if (readA !== undefined && readB !== undefined) games.push({ a: readA, b: readB });
  }
  if (outcome === 'played' && games.length === 0 && paths.length === 0) paths.push('games');
  if (paths.length > 0 || outcome === undefined) return { ok: false, paths };
  return { ok: true, report: { outcome, games, winner } };
}

/** A match's games as people write them: "11–7, 9–11, 11–4". */
export function scoreText(games: readonly GameScore[]): string {
  return games.map((game) => `${String(game.a)}–${String(game.b)}`).join(', ');
}

/* --------------------------------------------------------- refusal facts */

/** Every problem `validateMatchReport` names (`MatchProblem`), checked complete by the compiler. */
const PROBLEMS: Readonly<Record<MatchProblem, true>> = {
  game_tied: true,
  game_not_finished: true,
  game_margin: true,
  game_over_target: true,
  too_few_games: true,
  games_after_decided: true,
  winner_mismatch: true,
  winner_required: true,
  // TASK-247: golf and bowling play no matches; never asked of a match the page draws.
  not_a_match_sport: true,
};
export const MATCH_PROBLEMS = Object.keys(PROBLEMS) as readonly MatchProblem[];

export function isMatchProblem(value: string | undefined): value is MatchProblem {
  return value !== undefined && Object.hasOwn(PROBLEMS, value);
}

/** One `schedule_conflict` problem as the console words it. */
export interface ScheduleConflict {
  readonly kind: ScheduleProblemKind;
  readonly matchId: string;
  readonly otherMatchId: string;
}

const isScheduleKind = (value: unknown): value is ScheduleProblemKind =>
  typeof value === 'string' && (SCHEDULE_PROBLEM_KINDS as readonly string[]).includes(value);

/**
 * The scalar facts a scoring refusal's `details` carry, as the strings an
 * `ActionFailure` may hold: `problem` and `game` (`invalid_score`),
 * `conflicts` as `kind@match@other` joined by commas (`schedule_conflict`),
 * `affectedMatchIds` joined by commas (`ruling_required`). Anything else is
 * dropped.
 */
export function scoringDetailsOf(
  details: Readonly<Record<string, unknown>> | undefined,
): Record<string, string> {
  if (details === undefined) return {};
  const out: Record<string, string> = {};
  const problem = details['problem'];
  if (typeof problem === 'string' && isMatchProblem(problem)) out['problem'] = problem;
  const game = details['game'];
  if (typeof game === 'number' && Number.isInteger(game) && game >= 0) out['game'] = String(game);
  const problems = details['problems'];
  if (Array.isArray(problems)) {
    const conflicts = problems.flatMap((item: unknown) => {
      if (typeof item !== 'object' || item === null) return [];
      const { kind, matchId, otherMatchId } = item as Record<string, unknown>;
      return isScheduleKind(kind) && typeof matchId === 'string' && typeof otherMatchId === 'string'
        ? [`${kind}@${matchId}@${otherMatchId}`]
        : [];
    });
    if (conflicts.length > 0) out['conflicts'] = [...new Set(conflicts)].join(',');
  }
  const affected = details['affectedMatchIds'];
  if (Array.isArray(affected)) {
    const ids = affected.filter((id): id is string => typeof id === 'string');
    if (ids.length > 0) out['affectedMatchIds'] = ids.join(',');
  }
  return out;
}

/** `conflicts` back as problems; a malformed item is dropped. */
export function conflictsOf(
  details: Readonly<Record<string, string>> | undefined,
): ScheduleConflict[] {
  const joined = details?.['conflicts'];
  if (joined === undefined || joined === '') return [];
  return joined.split(',').flatMap((item) => {
    const [kind, matchId, otherMatchId] = item.split('@');
    return isScheduleKind(kind) && matchId !== undefined && otherMatchId !== undefined
      ? [{ kind, matchId, otherMatchId }]
      : [];
  });
}

/** `affectedMatchIds` back as a list. */
export function affectedMatchIdsOf(
  details: Readonly<Record<string, string>> | undefined,
): string[] {
  const joined = details?.['affectedMatchIds'];
  return joined === undefined || joined === '' ? [] : joined.split(',');
}

/* -------------------------------------------------------------- matches */

const STAGE_ORDER = {
  pools: 0,
  round_robin: 0,
  single_elimination: 1,
  double_elimination: 1,
  // TASK-248: a Swiss division has one stage, its rounds in order.
  swiss: 0,
  // TASK-248a: a rotating-partner division likewise.
  rotating_partners: 0,
} as const;

/** TASK-245a: a double elimination's brackets in play order; every other stage has none. */
const BRACKET_ORDER = { winners: 0, losers: 1, grand_final: 2 } as const;

/**
 * Division, then stage (pools before the knockout), pool, bracket (winners,
 * losers, grand final), round, the bronze after the final, slot.
 */
export function sortMatches(
  matches: readonly TournamentMatchDetailView[],
): TournamentMatchDetailView[] {
  return matches.toSorted(
    (x, y) =>
      x.divisionName.localeCompare(y.divisionName) ||
      x.divisionId.localeCompare(y.divisionId) ||
      STAGE_ORDER[x.stageKind] - STAGE_ORDER[y.stageKind] ||
      (x.pool ?? -1) - (y.pool ?? -1) ||
      (x.bracket === undefined ? -1 : BRACKET_ORDER[x.bracket]) -
        (y.bracket === undefined ? -1 : BRACKET_ORDER[y.bracket]) ||
      x.round - y.round ||
      Number(x.thirdPlace) - Number(y.thirdPlace) ||
      x.slot - y.slot,
  );
}

/** The matches the viewer plays in (a staff member's list holds every match). */
export function matchesIPlay(
  matches: readonly TournamentMatchDetailView[],
): TournamentMatchDetailView[] {
  return sortMatches(matches.filter((match) => match.viewer.side !== null));
}

/** The name on a side, or `null` while the draw has not filled it. */
export function sideName(match: TournamentMatchDetailView, side: MatchSide): string | null {
  const first = (side === 'a' ? match.entryA : match.entryB)?.displayName ?? null;
  // TASK-248a (q1420): a rotating-partner game's side is two players.
  const partner = match.partners?.[side].displayName;
  return first === null || partner === undefined ? first : `${first} & ${partner}`;
}

/** The side the viewer does not play on, for "against …". */
export function opponentSide(match: TournamentMatchDetailView): MatchSide | null {
  if (match.viewer.side === null) return null;
  return match.viewer.side === 'a' ? 'b' : 'a';
}

/** The side that won a final or reported result, or `null`. */
export function winnerSideOf(match: TournamentMatchDetailView): MatchSide | null {
  if (match.winnerEntry === null) return null;
  if (match.entryA?.id === match.winnerEntry) return 'a';
  if (match.entryB?.id === match.winnerEntry) return 'b';
  return null;
}

/** Whether any scoring control is drawn for this viewer. */
export function hasMatchControls(match: TournamentMatchDetailView): boolean {
  const { viewer } = match;
  return (
    viewer.canReport ||
    viewer.canConfirm ||
    viewer.canDispute ||
    viewer.canRule ||
    viewer.canCorrect ||
    viewer.canSchedule ||
    viewer.canCall ||
    viewer.canStart
  );
}

/** The words a match's name is built from (`tournaments.scoring.name.*`). */
export type MatchNamer = (
  key: 'round' | 'pool' | 'third' | 'bracketRound' | 'grandFinal' | 'grandFinalReset',
  values: { division: string; round: number; match: number; pool: string; bracket: string },
) => string;

/**
 * A match named for a sentence: its division and where it sits — "Open
 * doubles · pool A, round 1, match 2", "Open doubles · round 2, match 1",
 * "Open doubles · third place"; TASK-245a: "Open · losers’ bracket round 3,
 * match 1", "Open · grand final", "Open · grand final reset".
 */
export function matchNameOf(match: TournamentMatchDetailView, name: MatchNamer): string {
  const values = {
    division: match.divisionName,
    round: match.round,
    match: match.slot + 1,
    pool: match.pool === null ? '' : poolLetter(match.pool),
    bracket: match.bracket ?? '',
  };
  if (match.bracket === 'grand_final') {
    return name(match.round === 1 ? 'grandFinal' : 'grandFinalReset', values);
  }
  if (match.bracket !== undefined) return name('bracketRound', values);
  if (match.thirdPlace) return name('third', values);
  return match.stageKind === 'single_elimination' || match.pool === null
    ? name('round', values)
    : name('pool', values);
}

/** Every readable match, by id, named for a sentence. */
export function matchNamesOf(
  matches: readonly TournamentMatchDetailView[],
  name: MatchNamer,
): Record<string, string> {
  return Object.fromEntries(matches.map((match) => [match.id, matchNameOf(match, name)]));
}
