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
 *
 * R2 (TASK-245, PRD §12 q1372, q1373) adds tennis (sets of games, set
 * tiebreaks, ad / no-ad, short sets, a match tiebreak in lieu of the deciding
 * set; the USTA Friend at Court 2025 preset) and table tennis (games to 11 won
 * by two, best of 3/5/7; the ITTF 2026 preset with its group ranking). Every
 * sport reports a match as rows of two numbers (`GameScore`): a game's points,
 * or in tennis a set's games — so the wire, the store and the score forms are
 * the same for every sport.
 */

import { z } from 'zod';

import { BowlingRulesetSchema, type BowlingRuleset } from './tournament-bowling.js';
import { GolfRulesetSchema, golfMatchReportVerdict, type GolfRuleset } from './tournament-golf.js';
import { validateTeamTieReport } from './tournament-team-ties.js';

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

/**
 * Draw formats the engine generates (`TRN-3`); later formats extend this list.
 * TASK-245a (q1375): `double_elimination`. A ruleset offers it only by naming
 * it in `formats` — the seeded presets keep the R1 three, so the release before
 * (which cannot parse the new value) still reads every seeded row (q1378).
 */
export const TOURNAMENT_FORMATS = [
  'round_robin',
  'single_elimination',
  'pools_knockout',
  'double_elimination',
  // TASK-247 (q1388): golf and bowling divisions draw no matches — every entry's cards
  // feed a leaderboard (`TRN-3`: aggregate, lower is better in stroke play).
  'aggregate',
  // TASK-248 (q1396): a set number of rounds, each paired by score once the one before is
  // final, never a rematch while another pairing exists (`tournament-swiss.ts`).
  'swiss',
  // TASK-248a (q1420): individuals, a new partner and new opponents each round, games of
  // four generated a round at a time by the organizer (`tournament-rotating.ts`).
  'rotating_partners',
] as const;
export const TournamentFormatSchema = z.enum(TOURNAMENT_FORMATS);
export type TournamentFormat = z.infer<typeof TournamentFormatSchema>;

/** The formats that draw matches: every format but `aggregate` (a match sport offers only these). */
export const TOURNAMENT_MATCH_FORMATS = [
  'round_robin',
  'single_elimination',
  'pools_knockout',
  'double_elimination',
  'swiss',
  'rotating_partners',
] as const satisfies readonly TournamentFormat[];
const MatchFormatSchema = z.enum(TOURNAMENT_MATCH_FORMATS);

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
  // TASK-245 (q1373): ITTF group ranking and USTA's within-the-tied-group steps. `match_points`
  // is 2 a win, 1 a played loss, 0 a loss not played to its end (ITTF Statutes 2026 §3.7.5.1);
  // each `head_to_head_*` step reads only the matches among the entries still tied.
  'match_points',
  'head_to_head_match_points',
  'head_to_head_game_ratio',
  'head_to_head_point_ratio',
  // TASK-246 (q1381, q1382): volleyball's match points by set score — 3 for a win by two or
  // more sets (3–0, 3–1, 2–0), 2 for a win in the deciding set, 1 for a loss in it, 0 for any
  // other loss or a match not played to its end (FIVB pool ranking) — and FIBA's steps among
  // the tied teams (point difference, points scored) and across the group (points scored).
  'set_points',
  'head_to_head_point_differential',
  'head_to_head_points_scored',
  'points_scored',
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
    formats: z.array(MatchFormatSchema).min(1),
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

const SetsPerMatchSchema = z.union([z.literal(1), z.literal(3), z.literal(5)]);

/**
 * Tennis (TASK-245, `TRN-10`, PRD §12 q1372). A match is sets of games; the
 * score a player reports is **one row per set, in games** (`6–4`, `7–6`), and a
 * match tiebreak played in lieu of the deciding set is that set's row **in
 * points** (`10–8`). The loser's points of a set tiebreak (`7–6(5)`) are not
 * reported: legality never needs them. `scoring` (ad / no-ad) changes how a
 * game is won, never which set scores are possible, so it is shown, not checked.
 *
 * - `gamesPerSet` 6 (standard), 4 (short sets), 8 (pro set);
 * - `tiebreakAt` the all-games score a set tiebreak is played at — `gamesPerSet`
 *   (6–6 → 7–6) or one below it (Fast4: 3–3 → 4–3); `null` is an advantage set,
 *   won only by two games;
 * - `finalSet` `match_tiebreak`: the deciding set is a tiebreak to
 *   `matchTiebreakPoints` (10), won by two.
 */
export const TennisRulesetSchema = z
  .object({
    sport: z.literal('tennis'),
    scoring: z.enum(['advantage', 'no_ad']),
    setsPerMatch: SetsPerMatchSchema,
    /** Sets in a division's final, when it differs. */
    finalSetsPerMatch: SetsPerMatchSchema.nullable(),
    gamesPerSet: z.int().min(3).max(10),
    tiebreakAt: z.int().min(2).max(10).nullable(),
    tiebreakPoints: z.int().min(5).max(12),
    finalSet: z.enum(['full', 'match_tiebreak']),
    matchTiebreakPoints: z.int().min(7).max(15),
    formats: z.array(MatchFormatSchema).min(1),
    entryKinds: z.array(z.enum(['singles', 'doubles'])).min(1),
    tiebreakOrder: TiebreakOrderSchema,
    matchMinutes: z.int().min(5).max(300),
  })
  .strict()
  .refine(
    (rules) =>
      rules.tiebreakAt === null ||
      rules.tiebreakAt === rules.gamesPerSet ||
      rules.tiebreakAt === rules.gamesPerSet - 1,
    { message: 'a set tiebreak is played at games-all or one below', path: ['tiebreakAt'] },
  )
  .refine(
    (rules) =>
      rules.finalSet === 'full' || (rules.setsPerMatch > 1 && (rules.finalSetsPerMatch ?? 3) > 1),
    { message: 'a match tiebreak replaces a deciding set', path: ['finalSet'] },
  );
export type TennisRuleset = z.infer<typeof TennisRulesetSchema>;

/**
 * Table tennis (TASK-245, `TRN-10`, PRD §12 q1373): games to `pointsToWin`
 * (11), always won by two, best of 3, 5 or 7. The ITTF preset ranks groups on
 * match points and then only among the tied players (`match_points`,
 * `head_to_head_*`).
 */
/**
 * TASK-245b (q1440): a table tennis team's roster — `rosterMin` players to field a
 * tie (three in Swaythling, two in Corbillon), at most `rosterMax`, and its coaches.
 */
export const TableTennisTeamSchema = z
  .object({
    rosterMin: z.int().min(1).max(10),
    rosterMax: z.int().min(1).max(10),
    coachesMax: z.int().min(0).max(5),
  })
  .strict()
  .refine((team) => team.rosterMin <= team.rosterMax, {
    message: 'the roster minimum is within the maximum',
    path: ['rosterMin'],
  });
export type TableTennisTeam = z.infer<typeof TableTennisTeamSchema>;

export const TableTennisRulesetSchema = z
  .object({
    sport: z.literal('table_tennis'),
    gamesPerMatch: z.union([z.literal(3), z.literal(5), z.literal(7)]),
    finalGamesPerMatch: z.union([z.literal(3), z.literal(5), z.literal(7)]).nullable(),
    pointsToWin: z.int().min(5).max(21),
    formats: z.array(MatchFormatSchema).min(1),
    /** TASK-245b (q1440): `team` offers a team division, whose matches are ties of rubbers. */
    entryKinds: z.array(z.enum(['singles', 'doubles', 'team'])).min(1),
    /**
     * TASK-245b (q1440): a team's roster bounds, present exactly when `team` is an entry
     * kind and **omitted** otherwise, so the release before still parses every ruleset
     * that offers no team division (q1378).
     */
    team: TableTennisTeamSchema.optional(),
    tiebreakOrder: TiebreakOrderSchema,
    matchMinutes: z.int().min(5).max(240),
  })
  .strict()
  .refine((rules) => rules.entryKinds.includes('team') === (rules.team !== undefined), {
    message: 'roster bounds are named exactly when a team division is offered',
    path: ['team'],
  });
export type TableTennisRuleset = z.infer<typeof TableTennisRulesetSchema>;

/*
 * R3 (TASK-246, PRD §12 q1381–q1384): team sports. A team entry carries a
 * roster — its captain, players and coaches (`TournamentMemberRole`) — whose
 * bounds are ruleset numbers, and the scheduler reads two more: the rest a
 * team needs between matches and the most matches it plays in one local day.
 * `null` rest is the platform's `tournament.min_rest_minutes`; a `null` per-day
 * cap is no cap.
 */
const teamRuleFields = {
  entryKinds: z.array(z.enum(['team'])).min(1),
  /** Players a team must name to take the court (players on court). */
  rosterMin: z.int().min(1).max(30),
  /** The most players on a roster, the captain included. */
  rosterMax: z.int().min(1).max(30),
  /** The most coaches on a roster (they do not count as players). */
  coachesMax: z.int().min(0).max(5),
  minRestMinutes: z.int().min(0).max(720).nullable(),
  maxMatchesPerDay: z.int().min(1).max(24).nullable(),
};

const VolleyballSetsSchema = z.union([z.literal(1), z.literal(3), z.literal(5)]);

/**
 * Volleyball (TASK-246, `TRN-10`, q1381): rally sets to `pointsPerSet` (25),
 * the deciding set of a best-of to `decidingSetPoints` (15), each won by
 * `winBy` (2); an optional cap ends a set at the cap by one point (a local
 * pool-play rule — sanctioned play has none). A score is one row per set in
 * points, so the rows every sport reports are unchanged.
 */
export const VolleyballRulesetSchema = z
  .object({
    sport: z.literal('volleyball'),
    setsPerMatch: VolleyballSetsSchema,
    finalSetsPerMatch: VolleyballSetsSchema.nullable(),
    pointsPerSet: z.int().min(5).max(40),
    decidingSetPoints: z.int().min(5).max(40),
    winBy: z.union([z.literal(1), z.literal(2)]),
    pointCap: z.int().min(6).max(50).nullable(),
    decidingSetCap: z.int().min(6).max(50).nullable(),
    formats: z.array(MatchFormatSchema).min(1),
    ...teamRuleFields,
    tiebreakOrder: TiebreakOrderSchema,
    matchMinutes: z.int().min(5).max(300),
  })
  .strict()
  .refine((rules) => rules.rosterMin <= rules.rosterMax, {
    message: 'the roster minimum is within the maximum',
    path: ['rosterMin'],
  })
  .refine((rules) => rules.pointCap === null || rules.pointCap > rules.pointsPerSet, {
    message: 'a set cap is above the target',
    path: ['pointCap'],
  })
  .refine(
    (rules) => rules.decidingSetCap === null || rules.decidingSetCap > rules.decidingSetPoints,
    { message: 'a deciding-set cap is above its target', path: ['decidingSetCap'] },
  );
export type VolleyballRuleset = z.infer<typeof VolleyballRulesetSchema>;

/** Basketball's two games, played separately (`TRN-10`): FIBA five-a-side and FIBA 3x3. */
export const BASKETBALL_VARIANTS = ['five_on_five', 'three_on_three'] as const;
export const BasketballVariantSchema = z.enum(BASKETBALL_VARIANTS);
export type BasketballVariant = z.infer<typeof BasketballVariantSchema>;

/**
 * Basketball (TASK-246, `TRN-10`, q1382): a match is **one row**, the final
 * score with any overtime, and a played game is never tied. `scoreLimit` is
 * 3x3's sudden-death target in regular time (21: the first team to reach it
 * wins; overtime is won by the first team to score two points), `null` in
 * five-a-side. `differentialCap` caps each game's margin as standings count it
 * (a recreational rule; `null` in FIBA play): the winner's points are counted
 * as the loser's plus the cap. `periods` and `periodMinutes` are shown, not
 * checked.
 */
export const BasketballRulesetSchema = z
  .object({
    sport: z.literal('basketball'),
    variant: BasketballVariantSchema,
    periods: z.int().min(1).max(4),
    periodMinutes: z.int().min(3).max(20),
    scoreLimit: z.int().min(5).max(50).nullable(),
    differentialCap: z.int().min(1).max(100).nullable(),
    formats: z.array(MatchFormatSchema).min(1),
    ...teamRuleFields,
    tiebreakOrder: TiebreakOrderSchema,
    matchMinutes: z.int().min(5).max(240),
  })
  .strict()
  .refine((rules) => rules.rosterMin <= rules.rosterMax, {
    message: 'the roster minimum is within the maximum',
    path: ['rosterMin'],
  });
export type BasketballRuleset = z.infer<typeof BasketballRulesetSchema>;

/**
 * Every sport's settings, discriminated by `sport`. TASK-247 (R4) adds golf and
 * bowling (`tournament-golf.ts`, `tournament-bowling.ts`), whose divisions are
 * aggregate leaderboards.
 */
export const TournamentRulesetSettingsSchema = z.discriminatedUnion('sport', [
  PickleballRulesetSchema,
  TennisRulesetSchema,
  TableTennisRulesetSchema,
  VolleyballRulesetSchema,
  BasketballRulesetSchema,
  GolfRulesetSchema,
  BowlingRulesetSchema,
]);
export type TournamentRulesetSettings = z.infer<typeof TournamentRulesetSettingsSchema>;

/** The settings of a sport that plays matches (every sport but golf and bowling). */
export type MatchRulesetSettings = Exclude<TournamentRulesetSettings, GolfRuleset | BowlingRuleset>;

/** Whether these rules play matches (`false` for golf and bowling, whose divisions are aggregate). */
export function isMatchRuleset(rules: TournamentRulesetSettings): rules is MatchRulesetSettings {
  return rules.sport !== 'golf' && rules.sport !== 'bowling';
}

/**
 * The tiebreak order a match sport's pools rank on; an aggregate sport has no
 * pools, and ranks its leaderboard with its own rules (countback), so `lot`.
 */
export function tiebreakOrderOf(rules: TournamentRulesetSettings): readonly TiebreakCriterion[] {
  return isMatchRuleset(rules) ? rules.tiebreakOrder : ['lot'];
}

/** The sports a ruleset can be written for (every sport has a schema since TASK-247). */
export const RULESET_SPORTS: readonly TournamentSport[] = [
  'pickleball',
  'tennis',
  'table_tennis',
  'volleyball',
  'basketball',
  'golf',
  'bowling',
];

/** A team sport's roster bounds (q1383). */
export interface TeamRules {
  readonly rosterMin: number;
  readonly rosterMax: number;
  readonly coachesMax: number;
}

/** The roster bounds of a team sport's rules; `null` for a sport of singles and doubles. */
export function teamRulesOf(rules: TournamentRulesetSettings): TeamRules | null {
  switch (rules.sport) {
    case 'volleyball':
    case 'basketball':
      return {
        rosterMin: rules.rosterMin,
        rosterMax: rules.rosterMax,
        coachesMax: rules.coachesMax,
      };
    // TASK-247 (q1390): a scramble team and a Baker team are exactly their size, no coaches.
    case 'golf':
      return rules.scrambleTeamSize === null
        ? null
        : { rosterMin: rules.scrambleTeamSize, rosterMax: rules.scrambleTeamSize, coachesMax: 0 };
    case 'bowling':
      return rules.bakerPlayers === null
        ? null
        : { rosterMin: rules.bakerPlayers, rosterMax: rules.bakerPlayers, coachesMax: 0 };
    // TASK-245b (q1440): a table tennis ruleset that offers team ties names its roster.
    case 'table_tennis':
      return rules.team ?? null;
    case 'pickleball':
    case 'tennis':
      return null;
  }
}

/**
 * What the scheduler reads from the frozen ruleset (q1384): the rest between an
 * entry's matches (`null`: the platform's `tournament.min_rest_minutes`) and the
 * most matches an entry plays in one local day (`null`: no cap). Sports without
 * these fields keep the platform's rest and no cap.
 */
export interface ScheduleRules {
  readonly minRestMinutes: number | null;
  readonly maxMatchesPerDay: number | null;
}

export function scheduleRulesOf(rules: TournamentRulesetSettings): ScheduleRules {
  switch (rules.sport) {
    case 'volleyball':
    case 'basketball':
      return { minRestMinutes: rules.minRestMinutes, maxMatchesPerDay: rules.maxMatchesPerDay };
    case 'pickleball':
    case 'tennis':
    case 'table_tennis':
    case 'golf':
    case 'bowling':
      return { minRestMinutes: null, maxMatchesPerDay: null };
  }
}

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

/**
 * USTA's default (Friend at Court 2025, Reg. I.E — the 2026 text was not
 * obtained, q1372): best of three tiebreak sets, the 7-point set tiebreak at
 * 6–6, advantage scoring. A round robin ranks on matches won, head-to-head, then
 * the percentage of sets (`game_ratio`: a set is a row) and of games
 * (`point_ratio`: a row's numbers are games) across the round robin, then the
 * same within the tied group — the restart re-applies head-to-head between
 * steps (FAC Reg. II.B.6).
 */
export const TENNIS_USTA_FAC_2025_PRESET: TennisRuleset = {
  sport: 'tennis',
  scoring: 'advantage',
  setsPerMatch: 3,
  finalSetsPerMatch: null,
  gamesPerSet: 6,
  tiebreakAt: 6,
  tiebreakPoints: 7,
  finalSet: 'full',
  matchTiebreakPoints: 10,
  formats: ['round_robin', 'single_elimination', 'pools_knockout'],
  entryKinds: ['singles', 'doubles'],
  tiebreakOrder: [
    'matches_won',
    'head_to_head',
    'game_ratio',
    'point_ratio',
    'head_to_head_game_ratio',
    'head_to_head_point_ratio',
    'lot',
  ],
  matchMinutes: 90,
};

/**
 * ITTF (Statutes 2026 §3.7.5): games to 11 won by two, best of five; groups
 * ranked on 2/1/0 match points, ties broken only by the results among the tied
 * players (match points, games, points), restarting whenever one is separated,
 * then a lot.
 */
export const TABLE_TENNIS_ITTF_2026_PRESET: TableTennisRuleset = {
  sport: 'table_tennis',
  gamesPerMatch: 5,
  finalGamesPerMatch: null,
  pointsToWin: 11,
  formats: ['round_robin', 'single_elimination', 'pools_knockout'],
  entryKinds: ['singles', 'doubles'],
  tiebreakOrder: [
    'match_points',
    'head_to_head_match_points',
    'head_to_head_game_ratio',
    'head_to_head_point_ratio',
    'lot',
  ],
  matchMinutes: 30,
};

/**
 * FIVB (Official Volleyball Rules 2025–2028, rules 4.1.1 and 6.1–6.3; FIVB pool
 * ranking criteria): best of five rally sets to 25, the fifth to 15, each won by
 * two with no cap; up to 14 players (two of them liberos) and a coach with up to
 * two assistants. Pools rank on matches won, then match points by set score
 * (3 for 3–0 or 3–1, 2 and 1 for 3–2, 0 for a forfeit), set ratio and point
 * ratio, then the results among the tied teams.
 */
export const VOLLEYBALL_FIVB_2025_PRESET: VolleyballRuleset = {
  sport: 'volleyball',
  setsPerMatch: 5,
  finalSetsPerMatch: null,
  pointsPerSet: 25,
  decidingSetPoints: 15,
  winBy: 2,
  pointCap: null,
  decidingSetCap: null,
  formats: ['round_robin', 'single_elimination', 'pools_knockout'],
  entryKinds: ['team'],
  rosterMin: 6,
  rosterMax: 14,
  coachesMax: 3,
  minRestMinutes: null,
  maxMatchesPerDay: null,
  tiebreakOrder: ['matches_won', 'set_points', 'game_ratio', 'point_ratio', 'head_to_head', 'lot'],
  matchMinutes: 120,
};

/**
 * USA Volleyball junior tournament play (the 2026–2027 Championship Manuals and
 * the USAV tie-breaker flow chart): best of three sets to 25, the third to 15,
 * won by two; pools rank on match record, set percentage, point percentage, then
 * the head-to-head winner. Rosters of 6 to 15 with up to three coaches, a
 * 60-minute slot and at most three matches a team in one day (q1381: the roster
 * ceiling, slot and cap are this preset's working numbers, an organizer edits them).
 */
export const VOLLEYBALL_USAV_2026_PRESET: VolleyballRuleset = {
  sport: 'volleyball',
  setsPerMatch: 3,
  finalSetsPerMatch: null,
  pointsPerSet: 25,
  decidingSetPoints: 15,
  winBy: 2,
  pointCap: null,
  decidingSetCap: null,
  formats: ['round_robin', 'single_elimination', 'pools_knockout'],
  entryKinds: ['team'],
  rosterMin: 6,
  rosterMax: 15,
  coachesMax: 3,
  minRestMinutes: null,
  maxMatchesPerDay: 3,
  tiebreakOrder: ['matches_won', 'game_ratio', 'point_ratio', 'head_to_head', 'lot'],
  matchMinutes: 60,
};

/**
 * FIBA five-a-side (Official Basketball Rules 2026, Arts. 4 and 8, Appendix D):
 * four 10-minute quarters and overtimes until there is a winner; up to 12
 * players, a head coach and up to two assistants; groups rank on classification
 * points (2 a win, 1 a loss, 0 a forfeit — `match_points`), then among the tied
 * teams their classification points, point difference and points scored, then
 * point difference and points scored across the group, then a lot. No
 * differential cap in FIBA play.
 */
export const BASKETBALL_FIBA_2026_PRESET: BasketballRuleset = {
  sport: 'basketball',
  variant: 'five_on_five',
  periods: 4,
  periodMinutes: 10,
  scoreLimit: null,
  differentialCap: null,
  formats: ['round_robin', 'single_elimination', 'pools_knockout'],
  entryKinds: ['team'],
  rosterMin: 5,
  rosterMax: 12,
  coachesMax: 3,
  minRestMinutes: null,
  maxMatchesPerDay: null,
  tiebreakOrder: [
    'match_points',
    'head_to_head_match_points',
    'head_to_head_point_differential',
    'head_to_head_points_scored',
    'point_differential',
    'points_scored',
    'lot',
  ],
  matchMinutes: 90,
};

/**
 * FIBA 3x3 (3x3 Official Rules of the Game, Arts. 3, 6 and 7): one 10-minute
 * period with sudden death at 21 in regular time, an overtime won by the first
 * team to score two points; a team is three players and one substitute, with no
 * coaching from the bench (so no coach on the roster); pools rank on wins, the
 * head-to-head result, the most points scored (equal games per pool make the
 * total and FIBA's average agree), then a lot in place of FIBA's seeding.
 */
export const BASKETBALL_FIBA_3X3_2026_PRESET: BasketballRuleset = {
  sport: 'basketball',
  variant: 'three_on_three',
  periods: 1,
  periodMinutes: 10,
  scoreLimit: 21,
  differentialCap: null,
  formats: ['round_robin', 'single_elimination', 'pools_knockout'],
  entryKinds: ['team'],
  rosterMin: 3,
  rosterMax: 4,
  coachesMax: 0,
  minRestMinutes: null,
  maxMatchesPerDay: null,
  tiebreakOrder: ['matches_won', 'head_to_head', 'points_scored', 'lot'],
  matchMinutes: 20,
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

/**
 * The highest number one side may report in a row. TASK-246 (q1382) widened it
 * from 99 for basketball scores; every other sport's rows stay far below it.
 */
export const GAME_SCORE_MAX = 199;

export const GameScoreSchema = z
  .object({ a: z.int().min(0).max(GAME_SCORE_MAX), b: z.int().min(0).max(GAME_SCORE_MAX) })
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
  | 'winner_required'
  // TASK-247: golf and bowling divisions play no matches, so no report is ever legal.
  | 'not_a_match_sport';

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

/** What one best-of-N match needs from its sport: its length and how a row is judged. */
interface BestOf {
  readonly best: number;
  /** The problem with row `index` of the reported games, or `null` when it is a finished game. */
  readonly rowProblem: (game: GameScore, index: number) => MatchProblem | null;
  /**
   * Whether a match not played to its end may stop on an unfinished last row
   * (tennis: "6–3 2–1 ret."). Pickleball and table tennis report finished games only.
   */
  readonly interruptedRow: boolean;
}

/** A row that could still be played on: a score the game or set passes through. */
const UNFINISHED: ReadonlySet<MatchProblem> = new Set([
  'game_tied',
  'game_not_finished',
  'game_margin',
]);

/**
 * The shared best-of-N reading (`TRN-7`). A played match must reach the
 * majority of `best` with no row after it was decided; a forfeit, retirement
 * or walkover names its winner and may carry the rows finished before it, each
 * of which must still be legal (and, where `interruptedRow`, one unfinished
 * last row).
 */
function validateBestOf(rules: BestOf, report: MatchReport): MatchVerdict {
  const needed = Math.floor(rules.best / 2) + 1;
  const won = { a: 0, b: 0 };
  const points = { a: 0, b: 0 };
  const last = report.games.length - 1;
  for (const [index, game] of report.games.entries()) {
    if (won.a === needed || won.b === needed)
      return { ok: false, problem: 'games_after_decided', game: index };
    const problem = rules.rowProblem(game, index);
    if (problem === null) {
      won[game.a > game.b ? 'a' : 'b'] += 1;
    } else {
      const interrupted =
        rules.interruptedRow &&
        index === last &&
        report.outcome !== 'played' &&
        UNFINISHED.has(problem);
      if (!interrupted) return { ok: false, problem, game: index };
    }
    points.a += game.a;
    points.b += game.b;
  }
  if (report.games.length > rules.best)
    return { ok: false, problem: 'games_after_decided', game: rules.best };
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

/**
 * Validates a reported pickleball match against the frozen ruleset (`TRN-7`):
 * best of `gamesPerMatch` (or `finalGamesPerMatch` in a final), every game legal.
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
  return validateBestOf(
    { best, rowProblem: (game) => pickleballGameProblem(rules, game), interruptedRow: false },
    report,
  );
}

/*
 * ---------------------------------------------------------------------------
 * Tennis (TASK-245, q1372)
 * ---------------------------------------------------------------------------
 */

/**
 * Whether one set's games are a legal final score (a row of a tennis report).
 * A set is won at `gamesPerSet` by two or more; past it only by exactly two
 * (7–5, or 10–8 in an advantage set); at `tiebreakAt`-all a tiebreak decides it
 * by one game (7–6, Fast4 4–3), so a score past that (8–6 with a tiebreak at
 * 6–6) never ends a set.
 */
export function tennisSetProblem(
  rules: Pick<TennisRuleset, 'gamesPerSet' | 'tiebreakAt'>,
  set: GameScore,
): MatchProblem | null {
  const high = Math.max(set.a, set.b);
  const low = Math.min(set.a, set.b);
  const at = rules.tiebreakAt;
  if (at !== null && low === at && high === at + 1) return null;
  if (at !== null && (low > at || (low === at && high > at + 1))) return 'game_over_target';
  if (high === low) return 'game_tied';
  if (high < rules.gamesPerSet) return 'game_not_finished';
  if (high - low < 2) return 'game_margin';
  if (high > rules.gamesPerSet && high - low !== 2) return 'game_over_target';
  return null;
}

/** The number of sets a match is played over (a final may differ). */
function tennisBest(rules: TennisRuleset, final: boolean): number {
  return final && rules.finalSetsPerMatch !== null ? rules.finalSetsPerMatch : rules.setsPerMatch;
}

/** The match tiebreak as a game: to `matchTiebreakPoints`, won by two, no cap. */
function matchTiebreakRules(
  rules: TennisRuleset,
): Pick<PickleballRuleset, 'pointsToWin' | 'winBy' | 'pointCap'> {
  return { pointsToWin: rules.matchTiebreakPoints, winBy: 2, pointCap: null };
}

/**
 * Validates a reported tennis match (`TRN-10`): one row per set in games; the
 * deciding row in points when `finalSet` is a match tiebreak (a tiebreak to
 * `matchTiebreakPoints`, won by two). A retirement or default may stop on an
 * unfinished set ("6–3 2–1 ret."); every other row must be a finished set.
 */
export function validateTennisMatch(
  rules: TennisRuleset,
  report: MatchReport,
  options: { readonly final?: boolean } = {},
): MatchVerdict {
  const best = tennisBest(rules, options.final === true);
  const tiebreak = matchTiebreakRules(rules);
  return validateBestOf(
    {
      best,
      rowProblem: (set, index) =>
        rules.finalSet === 'match_tiebreak' && best > 1 && index === best - 1
          ? pickleballGameProblem(tiebreak, set)
          : tennisSetProblem(rules, set),
      interruptedRow: true,
    },
    report,
  );
}

/**
 * USTA's result codes (Friend at Court 2025, Table 10) for the outcomes JEIGER
 * records: a walkover is `Wo`, a retirement `Ret`, a default `Def` (stored as
 * `forfeit`). A withdrawal (`Wd`) happens before the first match and is an
 * entry withdrawn, never a match outcome; a reason code goes in the result's
 * `reason` (q1372).
 */
export function tennisResultCode(outcome: MatchOutcome): 'Wo' | 'Ret' | 'Def' | null {
  switch (outcome) {
    case 'played':
      return null;
    case 'walkover':
      return 'Wo';
    case 'retired':
      return 'Ret';
    case 'forfeit':
      return 'Def';
  }
}

/*
 * ---------------------------------------------------------------------------
 * Table tennis (TASK-245, q1373)
 * ---------------------------------------------------------------------------
 */

/** Whether one table tennis game is a legal final score: to `pointsToWin`, won by two. */
export function tableTennisGameProblem(
  rules: Pick<TableTennisRuleset, 'pointsToWin'>,
  game: GameScore,
): MatchProblem | null {
  return pickleballGameProblem({ pointsToWin: rules.pointsToWin, winBy: 2, pointCap: null }, game);
}

/** Validates a reported table tennis match: best of `gamesPerMatch` (or the final's). */
export function validateTableTennisMatch(
  rules: TableTennisRuleset,
  report: MatchReport,
  options: { readonly final?: boolean } = {},
): MatchVerdict {
  const best =
    options.final === true && rules.finalGamesPerMatch !== null
      ? rules.finalGamesPerMatch
      : rules.gamesPerMatch;
  return validateBestOf(
    { best, rowProblem: (game) => tableTennisGameProblem(rules, game), interruptedRow: false },
    report,
  );
}

/*
 * ---------------------------------------------------------------------------
 * Volleyball and basketball (TASK-246, q1381, q1382)
 * ---------------------------------------------------------------------------
 */

/** The number of sets a volleyball match is played over (a final may differ). */
function volleyballBest(rules: VolleyballRuleset, final: boolean): number {
  return final && rules.finalSetsPerMatch !== null ? rules.finalSetsPerMatch : rules.setsPerMatch;
}

/**
 * Whether one volleyball set is a legal final score: to `pointsPerSet` (the
 * deciding set of a best-of to `decidingSetPoints`), won by `winBy`, ended at a
 * cap by one point when one is set.
 */
export function volleyballSetProblem(
  rules: VolleyballRuleset,
  set: GameScore,
  deciding: boolean,
): MatchProblem | null {
  return pickleballGameProblem(
    deciding
      ? { pointsToWin: rules.decidingSetPoints, winBy: rules.winBy, pointCap: rules.decidingSetCap }
      : { pointsToWin: rules.pointsPerSet, winBy: rules.winBy, pointCap: rules.pointCap },
    set,
  );
}

/**
 * Validates a reported volleyball match: best of `setsPerMatch` (or the
 * final's), one row per set in points, the deciding set's row against its own
 * target. A match not played to its end (an incomplete team, a default) names
 * its winner and carries only the sets finished before it.
 */
export function validateVolleyballMatch(
  rules: VolleyballRuleset,
  report: MatchReport,
  options: { readonly final?: boolean } = {},
): MatchVerdict {
  const best = volleyballBest(rules, options.final === true);
  return validateBestOf(
    {
      best,
      rowProblem: (set, index) => volleyballSetProblem(rules, set, best > 1 && index === best - 1),
      interruptedRow: false,
    },
    report,
  );
}

/**
 * Whether a basketball game's final score is legal. A played game is never
 * tied. With a 3x3 `scoreLimit` L the game ends at L (or L + 1, a two-point
 * basket from L − 1) in regular time, or in an overtime that starts level below
 * L and is won by the first team to score two points — so the winner never has
 * more than L + 1, and a loser at L or more lost that overtime by one point.
 */
export function basketballScoreProblem(
  rules: Pick<BasketballRuleset, 'scoreLimit'>,
  game: GameScore,
): MatchProblem | null {
  const high = Math.max(game.a, game.b);
  const low = Math.min(game.a, game.b);
  if (high === low) return 'game_tied';
  const limit = rules.scoreLimit;
  if (limit === null) return null;
  if (high > limit + 1) return 'game_over_target';
  if (low >= limit && high !== low + 1) return 'game_over_target';
  return null;
}

/**
 * Validates a reported basketball game: a played game is exactly one row, the
 * final score with any overtime, never tied. A forfeit, default or walkover
 * names its winner and may carry the score it stopped at (one row, any value).
 */
export function validateBasketballMatch(
  rules: BasketballRuleset,
  report: MatchReport,
): MatchVerdict {
  if (report.games.length > 1) return { ok: false, problem: 'games_after_decided', game: 1 };
  const row = report.games[0];
  const points = { a: row?.a ?? 0, b: row?.b ?? 0 };
  if (report.outcome === 'played') {
    if (row === undefined) return { ok: false, problem: 'too_few_games' };
    const problem = basketballScoreProblem(rules, row);
    if (problem !== null) return { ok: false, problem, game: 0 };
    const winner: MatchSide = row.a > row.b ? 'a' : 'b';
    if (report.winner !== null && report.winner !== winner) {
      return { ok: false, problem: 'winner_mismatch' };
    }
    const gamesWon = winner === 'a' ? { a: 1, b: 0 } : { a: 0, b: 1 };
    return { ok: true, winner, outcome: 'played', gamesWon, points };
  }
  if (report.winner === null) return { ok: false, problem: 'winner_required' };
  const gamesWon = report.winner === 'a' ? { a: 1, b: 0 } : { a: 0, b: 1 };
  return { ok: true, winner: report.winner, outcome: report.outcome, gamesWon, points };
}

/**
 * A basketball row as standings count it: with a `differentialCap`, a margin
 * above the cap counts as the cap (the winner's points become the loser's plus
 * the cap, q1382); the row as reported otherwise.
 */
export function cappedBasketballRow(cap: number | null, row: GameScore): GameScore {
  if (cap === null) return row;
  return { a: Math.min(row.a, row.b + cap), b: Math.min(row.b, row.a + cap) };
}

/*
 * ---------------------------------------------------------------------------
 * Any sport
 * ---------------------------------------------------------------------------
 */

/** Validates a match report for whichever sport the frozen ruleset is for. */
export function validateMatchReport(
  rules: TournamentRulesetSettings,
  report: MatchReport,
  options: {
    readonly final?: boolean;
    /** TASK-245b (q1441): the match is a table tennis team tie of this many rubbers. */
    readonly teamTie?: { readonly rubbers: number; readonly stopOnClinch: boolean };
  } = {},
): MatchVerdict {
  switch (rules.sport) {
    case 'pickleball':
      return validatePickleballMatch(rules, report, options);
    case 'tennis':
      return validateTennisMatch(rules, report, options);
    case 'table_tennis':
      // TASK-245b (q1441): a team division's match is a tie, reported as the rubbers won.
      return options.teamTie === undefined
        ? validateTableTennisMatch(rules, report, options)
        : validateTeamTieReport(options.teamTie, report);
    case 'volleyball':
      return validateVolleyballMatch(rules, report, options);
    case 'basketball':
      return validateBasketballMatch(rules, report);
    // TASK-247b (q1410): a golf knockout reports the holes each side won, one row.
    case 'golf':
      return validateGolfMatch(rules, report);
    case 'bowling':
      return { ok: false, problem: 'not_a_match_sport' };
  }
}

/** A golf match-play report (q1410); a ruleset without match play reports no match. */
function validateGolfMatch(rules: GolfRuleset, report: MatchReport): MatchVerdict {
  const play = rules.matchPlay;
  if (play === undefined) return { ok: false, problem: 'not_a_match_sport' };
  const verdict = golfMatchReportVerdict({ holes: rules.holes, matchPlay: play }, report);
  if (!verdict.ok) return { ok: false, problem: verdict.problem };
  const row = report.games[0];
  const gamesWon = verdict.winner === 'a' ? { a: 1, b: 0 } : { a: 0, b: 1 };
  return {
    ok: true,
    winner: verdict.winner,
    outcome: report.outcome,
    gamesWon,
    points: { a: row?.a ?? 0, b: row?.b ?? 0 },
  };
}

/** The most rows one match of these rules can report (games; sets in tennis), a final's included. */
export function maxMatchRows(rules: TournamentRulesetSettings): number {
  switch (rules.sport) {
    case 'pickleball':
    case 'table_tennis':
      return Math.max(rules.gamesPerMatch, rules.finalGamesPerMatch ?? 0);
    case 'tennis':
    case 'volleyball':
      return Math.max(rules.setsPerMatch, rules.finalSetsPerMatch ?? 0);
    case 'basketball':
      return 1;
    // TASK-247b (q1410): a golf knockout match is one row, the holes each side won.
    case 'golf':
      return rules.matchPlay === undefined ? 0 : 1;
    case 'bowling':
      return 0;
  }
}

/**
 * A match's rows as standings count them (`rankPool`'s games and points). In
 * tennis only **completed** sets count and a match tiebreak counts as one set
 * and one game (FAC 2025 Reg. II.B.6): the unfinished set a retirement stopped
 * on is dropped and a deciding match tiebreak becomes 1–0. Pool matches are
 * never finals, so the pool length (`setsPerMatch`) places the deciding row.
 * TASK-246 (q1382): basketball with a `differentialCap` counts each game's
 * margin at most the cap (`cappedBasketballRow`). Other sports count their
 * rows as reported.
 */
export function standingGamesFor(
  rules: TournamentRulesetSettings,
): (games: readonly GameScore[]) => readonly GameScore[] {
  if (rules.sport === 'basketball') {
    const cap = rules.differentialCap;
    if (cap === null) return (games) => games;
    return (games) => games.map((row) => cappedBasketballRow(cap, row));
  }
  if (rules.sport !== 'tennis') return (games) => games;
  const best = rules.setsPerMatch;
  const tiebreak = matchTiebreakRules(rules);
  return (games) =>
    games.flatMap((set, index): GameScore[] => {
      if (rules.finalSet === 'match_tiebreak' && best > 1 && index === best - 1) {
        if (pickleballGameProblem(tiebreak, set) !== null) return [];
        return [set.a > set.b ? { a: 1, b: 0 } : { a: 0, b: 1 }];
      }
      return tennisSetProblem(rules, set) === null ? [set] : [];
    });
}
