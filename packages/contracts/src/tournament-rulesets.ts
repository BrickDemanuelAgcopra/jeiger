/**
 * Tournament rulesets and score validation (`TRN-2`, `TRN-7`; TASK-244a, ADR-182,
 * PRD §12 q1353).
 *
 * A sport's rules are **data an administrator edits**, not constants: each
 * ruleset is a versioned row whose `settings` must parse with the sport's strict
 * schema here, and a tournament freezes the version it was published with. The
 * engine never branches on a governing body's name — a preset is only a set of
 * numbers — so another body's rules are another row.
 *
 * Pickleball is the first sport (q1361). The USA Pickleball 2026 preset follows
 * the 2026 rulebook change document (research notes, `racquet_sports.md`):
 * games to 11, win by 2, best of three, side-out scoring; rally scoring is a
 * provisional option a director may pick; no point cap in sanctioned play.
 */

import { z } from 'zod';

/** Every sport the architecture carries; each is enabled by its own flag (q1361). */
export const TOURNAMENT_SPORTS = [
  'pickleball',
  'tennis',
  'table_tennis',
  'volleyball',
  'basketball',
  'golf',
  'bowling',
] as const;
export const TournamentSportSchema = z.enum(TOURNAMENT_SPORTS);
export type TournamentSport = z.infer<typeof TournamentSportSchema>;

/** Draw formats the R1 engine generates (`TRN-3`); later formats extend this list. */
export const TOURNAMENT_FORMATS = ['round_robin', 'single_elimination', 'pools_knockout'] as const;
export const TournamentFormatSchema = z.enum(TOURNAMENT_FORMATS);
export type TournamentFormat = z.infer<typeof TournamentFormatSchema>;

export const TOURNAMENT_ENTRY_KINDS = ['singles', 'doubles', 'team'] as const;
export const TournamentEntryKindSchema = z.enum(TOURNAMENT_ENTRY_KINDS);
export type TournamentEntryKind = z.infer<typeof TournamentEntryKindSchema>;

/**
 * The ordered tiebreak vocabulary (`TRN-8`). `head_to_head` is asked only
 * among the tied subgroup; every other criterion over all of the pool's
 * results; `lot` is a seeded draw and must close every order.
 */
export const TIEBREAK_CRITERIA = [
  'matches_won',
  'head_to_head',
  'game_ratio',
  'point_ratio',
  'point_differential',
  'lot',
] as const;
export const TiebreakCriterionSchema = z.enum(TIEBREAK_CRITERIA);
export type TiebreakCriterion = z.infer<typeof TiebreakCriterionSchema>;

export const TiebreakOrderSchema = z
  .array(TiebreakCriterionSchema)
  .min(1)
  .refine((order) => new Set(order).size === order.length, {
    message: 'each criterion appears once',
  })
  .refine((order) => order.at(-1) === 'lot', { message: 'the order ends with lot' });

const GamesPerMatchSchema = z.union([z.literal(1), z.literal(3), z.literal(5)]);

export const PickleballRulesetSchema = z
  .object({
    sport: z.literal('pickleball'),
    scoring: z.enum(['side_out', 'rally']),
    gamesPerMatch: GamesPerMatchSchema,
    /** Games per match in a division's final match, when it differs. */
    finalGamesPerMatch: GamesPerMatchSchema.nullable(),
    pointsToWin: z.int().min(5).max(25),
    winBy: z.union([z.literal(1), z.literal(2)]),
    /** A local recreational cap (the first side to reach it wins by one); `null` in sanctioned play. */
    pointCap: z.int().min(6).max(30).nullable(),
    formats: z.array(TournamentFormatSchema).min(1),
    entryKinds: z.array(z.enum(['singles', 'doubles'])).min(1),
    tiebreakOrder: TiebreakOrderSchema,
    /** Court minutes one match is estimated to take (the workload estimate). */
    matchMinutes: z.int().min(5).max(240),
  })
  .strict()
  .refine((rules) => rules.pointCap === null || rules.pointCap > rules.pointsToWin, {
    message: 'a point cap is above the target',
    path: ['pointCap'],
  });
export type PickleballRuleset = z.infer<typeof PickleballRulesetSchema>;

/** Every sport's settings, discriminated by `sport`; R2–R4 add their schemas here. */
export const TournamentRulesetSettingsSchema = z.discriminatedUnion('sport', [
  PickleballRulesetSchema,
]);
export type TournamentRulesetSettings = z.infer<typeof TournamentRulesetSettingsSchema>;

/** The sports a ruleset can be written for today (others have no schema yet). */
export const RULESET_SPORTS: readonly TournamentSport[] = ['pickleball'];

export const PICKLEBALL_USAP_2026_PRESET: PickleballRuleset = {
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
};

export const RULESET_STATUSES = ['draft', 'published', 'retired'] as const;
export const RulesetStatusSchema = z.enum(RULESET_STATUSES);
export type RulesetStatus = z.infer<typeof RulesetStatusSchema>;

/*
 * ---------------------------------------------------------------------------
 * Scores
 * ---------------------------------------------------------------------------
 */

export const MATCH_OUTCOMES = ['played', 'forfeit', 'retired', 'walkover'] as const;
export const MatchOutcomeSchema = z.enum(MATCH_OUTCOMES);
export type MatchOutcome = z.infer<typeof MatchOutcomeSchema>;

export const MatchSideSchema = z.enum(['a', 'b']);
export type MatchSide = z.infer<typeof MatchSideSchema>;

export const GameScoreSchema = z
  .object({ a: z.int().min(0).max(99), b: z.int().min(0).max(99) })
  .strict();
export type GameScore = z.infer<typeof GameScoreSchema>;

export const MatchReportSchema = z
  .object({
    outcome: MatchOutcomeSchema,
    games: z.array(GameScoreSchema).max(7),
    /** Required when the match was not played to its end; derived otherwise. */
    winner: MatchSideSchema.nullable(),
  })
  .strict();
export type MatchReport = z.infer<typeof MatchReportSchema>;

export type MatchProblem =
  | 'game_tied'
  | 'game_not_finished'
  | 'game_margin'
  | 'game_over_target'
  | 'too_few_games'
  | 'games_after_decided'
  | 'winner_mismatch'
  | 'winner_required';

export type MatchVerdict =
  | {
      readonly ok: true;
      readonly winner: MatchSide;
      readonly outcome: MatchOutcome;
      readonly gamesWon: { readonly a: number; readonly b: number };
      readonly points: { readonly a: number; readonly b: number };
    }
  | { readonly ok: false; readonly problem: MatchProblem; readonly game?: number };

/** Whether one finished pickleball game is a legal final score under these rules. */
export function pickleballGameProblem(
  rules: Pick<PickleballRuleset, 'pointsToWin' | 'winBy' | 'pointCap'>,
  game: GameScore,
): MatchProblem | null {
  const high = Math.max(game.a, game.b);
  const low = Math.min(game.a, game.b);
  if (high === low) return 'game_tied';
  if (rules.pointCap !== null && high === rules.pointCap) {
    // The cap ends a game by one point — but only a game that had not already ended
    // one point earlier at the target with the margin.
    const before = high - 1;
    return before >= rules.pointsToWin && before - low >= rules.winBy ? 'game_over_target' : null;
  }
  if (rules.pointCap !== null && high > rules.pointCap) return 'game_over_target';
  if (high < rules.pointsToWin) return 'game_not_finished';
  if (high - low < rules.winBy) return 'game_margin';
  // Past the target a game ends the moment the margin is reached, never later.
  if (high > rules.pointsToWin && high - low !== rules.winBy) return 'game_over_target';
  return null;
}

/**
 * Validates a reported pickleball match against the frozen ruleset (`TRN-7`).
 * A played match must reach the majority of `gamesPerMatch` (or of
 * `finalGamesPerMatch` in a final) with no game after it was decided; a
 * forfeit, retirement or walkover names its winner and may carry the games
 * finished before it, each of which must still be legal.
 */
export function validatePickleballMatch(
  rules: PickleballRuleset,
  report: MatchReport,
  options: { readonly final?: boolean } = {},
): MatchVerdict {
  const best =
    options.final === true && rules.finalGamesPerMatch !== null
      ? rules.finalGamesPerMatch
      : rules.gamesPerMatch;
  const needed = Math.floor(best / 2) + 1;
  const won = { a: 0, b: 0 };
  const points = { a: 0, b: 0 };
  for (const [index, game] of report.games.entries()) {
    if (won.a === needed || won.b === needed)
      return { ok: false, problem: 'games_after_decided', game: index };
    const problem = pickleballGameProblem(rules, game);
    if (problem !== null) return { ok: false, problem, game: index };
    won[game.a > game.b ? 'a' : 'b'] += 1;
    points.a += game.a;
    points.b += game.b;
  }
  if (report.games.length > best) return { ok: false, problem: 'games_after_decided', game: best };
  if (report.outcome === 'played') {
    const winner: MatchSide | null = won.a === needed ? 'a' : won.b === needed ? 'b' : null;
    if (winner === null) return { ok: false, problem: 'too_few_games' };
    if (report.winner !== null && report.winner !== winner)
      return { ok: false, problem: 'winner_mismatch' };
    return { ok: true, winner, outcome: 'played', gamesWon: won, points };
  }
  if (report.winner === null) return { ok: false, problem: 'winner_required' };
  if (won.a === needed || won.b === needed) return { ok: false, problem: 'games_after_decided' };
  return { ok: true, winner: report.winner, outcome: report.outcome, gamesWon: won, points };
}

/** Validates a match report for whichever sport the frozen ruleset is for. */
export function validateMatchReport(
  rules: TournamentRulesetSettings,
  report: MatchReport,
  options: { readonly final?: boolean } = {},
): MatchVerdict {
  switch (rules.sport) {
    case 'pickleball':
      return validatePickleballMatch(rules, report, options);
  }
}
