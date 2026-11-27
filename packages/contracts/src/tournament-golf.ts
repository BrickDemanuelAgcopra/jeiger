/**
 * Golf (`TRN-3`, `TRN-10`; TASK-247, PRD §12 q1356, q1387–q1390).
 *
 * A golf division is an **aggregate** division: nobody plays a match. Each
 * entry returns one card per round (hole-by-hole gross strokes) and the round
 * feeds every competition the ruleset names — gross stroke play, net stroke
 * play, Stableford, and for team divisions a scramble (one team score per hole).
 *
 * **Handicaps are entered, never issued (q1356).** A player (or the organizer)
 * enters a Handicap Index with its source and date; JEIGER turns it into a
 * Course Handicap and a Playing Handicap with the World Handicap System's
 * published arithmetic and the ruleset's Appendix C allowances, and labels the
 * result as entered. It never computes or shows an index of its own.
 *
 * The arithmetic follows the Rules of Handicapping (USGA/R&A, effective
 * January 2024), research recorded in q1387:
 *
 * - Rule 6.1a: Course Handicap = Index × (Slope ÷ 113) + (Course Rating − Par),
 *   kept **unrounded** — "rounding occurs only after the Playing Handicap
 *   calculation" (Rule 6.1 Note, Clarification 6.2a/1).
 * - Rule 6.1b: a 9-hole Course Handicap halves the index (rounded to the
 *   nearest tenth) against the 9-hole ratings.
 * - Rule 6.2a: Playing Handicap = unrounded Course Handicap × allowance, rounded
 *   to the nearest whole number with .5 rounded upwards (toward +∞, so a plus
 *   handicap of −2.5 becomes −2 — Appendix C: a plus handicap "moves up towards
 *   zero including rounding").
 * - Rule 7 guidance (scrambles): each player's allowance is applied to their
 *   unrounded Course Handicap, combined, and rounded once.
 * - Appendix C: strokes are received from stroke index 1 upward; a plus
 *   handicap gives strokes back from stroke index 18 (the highest) downward.
 * - Rules of Golf 21.1b: Stableford points are 2 + (par − net score), never
 *   below 0; a hole with no score returned scores 0.
 * - Committee Procedures 5A(6): ties are decided on the last 9, 6, 3 and 1
 *   holes by hole number (holes 10–18 for a shotgun too), net stroke play
 *   deducting the same fraction of the handicap, Stableford counting points.
 *
 * Every number is exact: the index and the Course Rating are integer tenths,
 * so `CH × 1130` is an integer and nothing passes through a float before the
 * one rounding. Written without ES2023 copy methods (Hermes, q856).
 */

import { z } from 'zod';

/*
 * ---------------------------------------------------------------------------
 * The ruleset
 * ---------------------------------------------------------------------------
 */

/** What one round feeds (q1388). A team division plays the scramble only. */
export const GOLF_COMPETITIONS = [
  'stroke_gross',
  'stroke_net',
  'stableford',
  'scramble_gross',
  'scramble_net',
  /**
   * TASK-247c (q1415): four-ball stroke play — two partners a side, each
   * playing their own ball; the side's score on a hole is the better of their
   * net scores (Rule 23), at Appendix C's 85 % of each Course Handicap.
   */
  'four_ball_stroke',
] as const;
export const GolfCompetitionSchema = z.enum(GOLF_COMPETITIONS);
export type GolfCompetition = z.infer<typeof GolfCompetitionSchema>;

/** The competitions an individual card feeds. */
export const GOLF_INDIVIDUAL_COMPETITIONS: readonly GolfCompetition[] = [
  'stroke_gross',
  'stroke_net',
  'stableford',
];
/** The competitions a scramble team's card feeds. */
export const GOLF_TEAM_COMPETITIONS: readonly GolfCompetition[] = [
  'scramble_gross',
  'scramble_net',
];

/** TASK-247c (q1415): the competitions a four-ball side's card (a `doubles` entry) feeds. */
export const GOLF_FOUR_BALL_COMPETITIONS: readonly GolfCompetition[] = ['four_ball_stroke'];

/** How a round's groups start (q1389): off one or two tees at intervals, or all at once. */
export const GOLF_START_TYPES = ['tee_times', 'shotgun'] as const;
export const GolfStartTypeSchema = z.enum(GOLF_START_TYPES);
export type GolfStartType = z.infer<typeof GolfStartTypeSchema>;

/** The highest Handicap Index the WHS issues (Rule 5.3). */
export const GOLF_HANDICAP_INDEX_MAX = 54;
/** The lowest (a plus index) an entry may name: +10.0. */
export const GOLF_HANDICAP_INDEX_MIN = -10;
/** The most strokes one hole may record (a sanity bound, not a rule). */
export const GOLF_HOLE_STROKES_MAX = 20;

const PercentSchema = z.int().min(0).max(100);

/**
 * TASK-247b (q1408): the match-play competitions a golf ruleset may name —
 * singles (one player a side) and four-ball (two partners a side, the better
 * ball counting, Rule 23).
 */
export const GOLF_MATCH_PLAY_COMPETITIONS = ['singles', 'four_ball'] as const;
export const GolfMatchPlayCompetitionSchema = z.enum(GOLF_MATCH_PLAY_COMPETITIONS);
export type GolfMatchPlayCompetition = z.infer<typeof GolfMatchPlayCompetitionSchema>;

/**
 * How a knockout match all square after the last hole is decided (q1409):
 * `extra_holes` — Rule 3.2a(4), the match goes on hole by hole (from the 1st,
 * handicap strokes as in the round) until a side wins a hole; `higher_seed` —
 * the side drawn with the better seed goes through, as a committee may decide.
 */
export const GOLF_HALVED_MATCH_RULES = ['extra_holes', 'higher_seed'] as const;
export const GolfHalvedMatchSchema = z.enum(GOLF_HALVED_MATCH_RULES);
export type GolfHalvedMatch = z.infer<typeof GolfHalvedMatchSchema>;

/** The formats a golf division may be drawn in: the cards' leaderboard, or a match-play knockout. */
export const GOLF_FORMATS = ['aggregate', 'single_elimination'] as const;
export type GolfFormat = (typeof GOLF_FORMATS)[number];

/**
 * TASK-247b (q1408): a golf ruleset's match play — the competitions it offers,
 * their Appendix C allowances (singles 100 %, four-ball 90 %, of the difference
 * from the lowest handicap) and the halved-match rule. **Optional, and absent
 * from every ruleset that offers no match play**, so a release that predates it
 * still parses every ruleset that does not use it (q1378's rule).
 */
export const GolfMatchPlaySchema = z
  .object({
    competitions: z.array(GolfMatchPlayCompetitionSchema).min(1).max(2),
    singlesAllowancePercent: PercentSchema,
    fourBallAllowancePercent: PercentSchema,
    halvedMatch: GolfHalvedMatchSchema,
  })
  .strict()
  .refine((play) => new Set(play.competitions).size === play.competitions.length, {
    message: 'each competition appears once',
    path: ['competitions'],
  });
export type GolfMatchPlay = z.infer<typeof GolfMatchPlaySchema>;

export const GolfRulesetSchema = z
  .object({
    sport: z.literal('golf'),
    /** Holes in one round: the course card a division names has this many. */
    holes: z.union([z.literal(9), z.literal(18)]),
    /** Rounds every entry plays (their totals are summed). */
    rounds: z.int().min(1).max(4),
    /**
     * The competitions an aggregate division's cards feed. TASK-247b: may be
     * empty only for a ruleset that offers match play alone (no `aggregate`).
     */
    competitions: z.array(GolfCompetitionSchema),
    /** Appendix C: individual stroke play 95 %. */
    strokeNetAllowancePercent: PercentSchema,
    /** Appendix C: individual Stableford 95 %. */
    stablefordAllowancePercent: PercentSchema,
    /** Players on a scramble team (2, 3 or 4); `null` when no team division is offered. */
    scrambleTeamSize: z.int().min(2).max(4).nullable(),
    /** Appendix C, low Course Handicap first: 4 players 25/20/15/10, 3 players 30/20/10, 2 players 35/15. */
    scrambleAllowancePercents: z.array(PercentSchema).max(4),
    /** The highest index an entry may name (WHS: 54.0). */
    maxHandicapIndex: z.number().min(0).max(GOLF_HANDICAP_INDEX_MAX),
    /** The last holes a tie is decided on, in order (5A(6): 9, 6, 3, 1); empty = ties stand. */
    countbackHoles: z.array(z.int().min(1).max(18)).max(6),
    startTypes: z.array(GolfStartTypeSchema).min(1),
    /** Players in one group off the tee. */
    groupSize: z.int().min(1).max(5),
    teeIntervalMinutes: z.int().min(4).max(30),
    /** TASK-247b (q1408): `single_elimination` only with `matchPlay`. */
    formats: z.array(z.enum(GOLF_FORMATS)).min(1),
    /** TASK-247b (q1408): `doubles` is a four-ball side, only with four-ball match play. */
    entryKinds: z.array(z.enum(['singles', 'doubles', 'team'])).min(1),
    /** Minutes one round takes (the workload estimate). */
    matchMinutes: z.int().min(30).max(480),
    /** TASK-247b (q1408): match play — absent when none is offered. */
    matchPlay: GolfMatchPlaySchema.optional(),
    /**
     * TASK-247c (q1415): four-ball stroke play's allowance (Appendix C: 85 % of
     * each partner's Course Handicap). **Present exactly when `competitions`
     * names `four_ball_stroke`, absent otherwise**, so a release that predates
     * it still parses every ruleset that does not use it (q1378's rule).
     */
    fourBallStrokeAllowancePercent: PercentSchema.optional(),
  })
  .strict()
  .refine((rules) => new Set(rules.competitions).size === rules.competitions.length, {
    message: 'each competition appears once',
    path: ['competitions'],
  })
  .refine(
    (rules) =>
      rules.countbackHoles.every(
        (holes, index) =>
          holes <= rules.holes && (index === 0 || holes < (rules.countbackHoles[index - 1] ?? 0)),
      ),
    { message: 'countback segments shrink and fit the round', path: ['countbackHoles'] },
  )
  .refine(
    (rules) =>
      rules.entryKinds.includes('team') === (rules.scrambleTeamSize !== null) &&
      (rules.scrambleTeamSize === null ||
        rules.scrambleAllowancePercents.length === rules.scrambleTeamSize),
    {
      message: 'a team division names its scramble size and one allowance per player',
      path: ['scrambleTeamSize'],
    },
  )
  .refine(
    (rules) =>
      !rules.formats.includes('aggregate') ||
      ((!rules.entryKinds.includes('singles') ||
        rules.competitions.some((c) => GOLF_INDIVIDUAL_COMPETITIONS.includes(c))) &&
        (!rules.entryKinds.includes('team') ||
          rules.competitions.some((c) => GOLF_TEAM_COMPETITIONS.includes(c)))),
    { message: 'every entry kind has a competition to feed', path: ['competitions'] },
  )
  .refine((rules) => new Set(rules.formats).size === rules.formats.length, {
    message: 'each format appears once',
    path: ['formats'],
  })
  .refine(
    (rules) =>
      rules.competitions.includes('four_ball_stroke') ===
      (rules.fourBallStrokeAllowancePercent !== undefined),
    {
      message: 'four-ball stroke play names its allowance, and only it does',
      path: ['fourBallStrokeAllowancePercent'],
    },
  )
  .refine((rules) => golfMatchPlayProblem(rules) === null, {
    message: 'match play is offered by a knockout format, with entry kinds to play it',
    path: ['matchPlay'],
  });
export type GolfRuleset = z.infer<typeof GolfRulesetSchema>;

/**
 * Why a golf ruleset's match play, formats and entry kinds disagree (q1408), or
 * `null`: a knockout needs `matchPlay` and `matchPlay` a knockout; `doubles` is
 * a four-ball side (four-ball named) and four-ball needs `doubles`; singles
 * match play needs singles entries; an aggregate format needs a competition.
 */
export function golfMatchPlayProblem(rules: {
  readonly formats: readonly GolfFormat[];
  readonly entryKinds: readonly ('singles' | 'doubles' | 'team')[];
  readonly competitions: readonly GolfCompetition[];
  readonly matchPlay?: GolfMatchPlay | undefined;
}): string | null {
  const play = rules.matchPlay;
  if (rules.formats.includes('single_elimination') !== (play !== undefined)) {
    return 'knockout_without_match_play';
  }
  if (rules.formats.includes('aggregate') && rules.competitions.length === 0) {
    return 'aggregate_without_competition';
  }
  // TASK-247c (q1415): a four-ball side plays match play, stroke play, or both.
  const fourBall =
    play?.competitions.includes('four_ball') === true ||
    (rules.formats.includes('aggregate') && rules.competitions.includes('four_ball_stroke'));
  if (rules.entryKinds.includes('doubles') !== fourBall) return 'doubles_is_four_ball';
  if (play?.competitions.includes('singles') === true && !rules.entryKinds.includes('singles')) {
    return 'singles_without_entries';
  }
  return null;
}

/**
 * Whether a division of `format` and `entryKind` can be played under golf
 * `rules` (q1408): stroke play (`aggregate`) for singles and scramble teams,
 * match play (`single_elimination`) for singles and four-ball sides (`doubles`).
 */
export function golfDivisionFits(
  rules: Pick<GolfRuleset, 'formats' | 'entryKinds' | 'matchPlay' | 'competitions'>,
  format: string,
  entryKind: string,
): boolean {
  const kinds: readonly string[] = rules.entryKinds;
  const formats: readonly string[] = rules.formats;
  if (!kinds.includes(entryKind) || !formats.includes(format)) return false;
  if (format === 'aggregate') {
    // TASK-247c (q1415): a four-ball side's cards feed four-ball stroke play.
    if (entryKind === 'doubles') return rules.competitions.includes('four_ball_stroke');
    return entryKind === 'singles' || entryKind === 'team';
  }
  const play = rules.matchPlay;
  if (play === undefined) return false;
  if (entryKind === 'singles') return play.competitions.includes('singles');
  if (entryKind === 'doubles') return play.competitions.includes('four_ball');
  return false;
}

/** The match-play competition a golf knockout division of `entryKind` plays (`doubles` → four-ball). */
export function golfMatchCompetitionOf(entryKind: string): GolfMatchPlayCompetition {
  return entryKind === 'doubles' ? 'four_ball' : 'singles';
}

/** The allowance a match-play competition applies (Appendix C, on the difference). */
export function golfMatchAllowanceOf(
  play: GolfMatchPlay,
  competition: GolfMatchPlayCompetition,
): number {
  return competition === 'four_ball' ? play.fourBallAllowancePercent : play.singlesAllowancePercent;
}

/**
 * The WHS 2024 defaults (q1387): 18 holes, gross, net and Stableford at
 * Appendix C's 95 %, countback on the last 9/6/3/1, tee times in fours at
 * 10-minute intervals or a shotgun. Individual only; the scramble preset below
 * is the team one.
 */
export const GOLF_WHS_2024_PRESET: GolfRuleset = {
  sport: 'golf',
  holes: 18,
  rounds: 1,
  competitions: ['stroke_gross', 'stroke_net', 'stableford'],
  strokeNetAllowancePercent: 95,
  stablefordAllowancePercent: 95,
  scrambleTeamSize: null,
  scrambleAllowancePercents: [],
  maxHandicapIndex: 54,
  countbackHoles: [9, 6, 3, 1],
  startTypes: ['tee_times', 'shotgun'],
  groupSize: 4,
  teeIntervalMinutes: 10,
  formats: ['aggregate'],
  entryKinds: ['singles'],
  matchMinutes: 270,
};

/**
 * TASK-247c (q1414): match play over the WHS 2024 handicaps (q1405, q1408) —
 * singles at 100 % and four-ball at 90 % of the difference from the lowest
 * unrounded Course Handicap (the `GOLF_*_MATCH_PLAY_ALLOWANCE` values, written
 * here as numbers because those constants are declared further down), a level
 * match going on to extra holes (Rule 3.2a(4)), drawn as a single-elimination
 * bracket of singles players or four-ball sides. It names only TASK-247b's
 * fields, so it is seeded one release after that schema (q1377).
 */
export const GOLF_MATCH_PLAY_WHS_2024_PRESET: GolfRuleset = {
  ...GOLF_WHS_2024_PRESET,
  competitions: [],
  startTypes: ['tee_times'],
  formats: ['single_elimination'],
  entryKinds: ['singles', 'doubles'],
  matchPlay: {
    competitions: ['singles', 'four_ball'],
    singlesAllowancePercent: 100,
    fourBallAllowancePercent: 90,
    halvedMatch: 'extra_holes',
  },
};

/**
 * TASK-247d (q1415, q1419): four-ball stroke play over the WHS 2024 handicaps —
 * two partners per side, each at Appendix C's 85 % of their Course Handicap, the
 * side's better net score on each hole counting — as an aggregate division of
 * `doubles` entries. It names TASK-247c's fields (`four_ball_stroke`,
 * `fourBallStrokeAllowancePercent`), so it is seeded one release after that
 * schema (q1377).
 */
export const GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET: GolfRuleset = {
  ...GOLF_WHS_2024_PRESET,
  competitions: ['four_ball_stroke'],
  fourBallStrokeAllowancePercent: 85,
  formats: ['aggregate'],
  entryKinds: ['doubles'],
  scrambleTeamSize: null,
  scrambleAllowancePercents: [],
};

/** A four-player scramble outing (Appendix C: 25/20/15/10 %), shotgun first. */
export const GOLF_SCRAMBLE_WHS_2024_PRESET: GolfRuleset = {
  ...GOLF_WHS_2024_PRESET,
  competitions: ['scramble_gross', 'scramble_net'],
  scrambleTeamSize: 4,
  scrambleAllowancePercents: [25, 20, 15, 10],
  startTypes: ['shotgun', 'tee_times'],
  entryKinds: ['team'],
  matchMinutes: 300,
};

/*
 * ---------------------------------------------------------------------------
 * The course a division plays
 * ---------------------------------------------------------------------------
 */

export const GolfHoleSchema = z
  .object({ par: z.int().min(3).max(6), strokeIndex: z.int().min(1).max(18) })
  .strict();
export type GolfHole = z.infer<typeof GolfHoleSchema>;

/**
 * The tee a division plays (q1388): its ratings as the course publishes them —
 * the 18-hole ratings for an 18-hole card, the 9-hole ratings for a 9-hole one —
 * and each hole's par and stroke index (a permutation of 1…holes).
 */
export const GolfCourseSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    tee: z.string().trim().min(1).max(40),
    /** One decimal, as published (e.g. 71.4); a 9-hole rating for a 9-hole card. */
    courseRating: z.number().min(25).max(85),
    slopeRating: z.int().min(55).max(155),
    holes: z.array(GolfHoleSchema).refine((h) => h.length === 9 || h.length === 18, {
      message: 'a card has 9 or 18 holes',
    }),
  })
  .strict()
  .refine(
    (course) => Math.abs(course.courseRating * 10 - Math.round(course.courseRating * 10)) < 1e-9,
    {
      message: 'a course rating has one decimal',
      path: ['courseRating'],
    },
  )
  .refine(
    (course) => {
      const seen = new Set(course.holes.map((hole) => hole.strokeIndex));
      return (
        seen.size === course.holes.length &&
        course.holes.every((hole) => hole.strokeIndex <= course.holes.length)
      );
    },
    { message: 'stroke indexes are 1…holes, each once', path: ['holes'] },
  );
export type GolfCourse = z.infer<typeof GolfCourseSchema>;

export function golfCoursePar(course: Pick<GolfCourse, 'holes'>): number {
  return course.holes.reduce((sum, hole) => sum + hole.par, 0);
}

/*
 * ---------------------------------------------------------------------------
 * Handicaps (WHS Rules 6.1, 6.2, Appendix C)
 * ---------------------------------------------------------------------------
 */

/** An index as integer tenths (12.4 → 124; a plus 2.1 → −21). */
export function indexTenths(index: number): number {
  return Math.round(index * 10);
}

/**
 * The unrounded Course Handicap × 1130, an exact integer (Rule 6.1). An
 * 18-hole card uses the whole index; a 9-hole card half of it, rounded to the
 * nearest tenth with .05 upward (Rule 6.1b).
 */
export function courseHandicapScaled(
  index: number,
  course: Pick<GolfCourse, 'courseRating' | 'slopeRating' | 'holes'>,
): number {
  const tenths = indexTenths(index);
  const played = course.holes.length === 9 ? Math.floor((tenths + 1) / 2) : tenths;
  const ratingTenths = Math.round(course.courseRating * 10);
  return played * course.slopeRating + (ratingTenths - 10 * golfCoursePar(course)) * 113;
}

/** `numerator ÷ denominator` (> 0) to the nearest whole number, .5 upward (toward +∞). */
function roundHalfUp(numerator: number, denominator: number): number {
  return Math.floor((2 * numerator + denominator) / (2 * denominator));
}

/** The Course Handicap as shown: the unrounded value rounded, .5 upward (100 % allowance). */
export function courseHandicap(
  index: number,
  course: Pick<GolfCourse, 'courseRating' | 'slopeRating' | 'holes'>,
): number {
  return roundHalfUp(courseHandicapScaled(index, course), 1130);
}

/** Rule 6.2a: the unrounded Course Handicap × `percent` %, rounded once, .5 upward. */
export function playingHandicap(
  index: number,
  course: Pick<GolfCourse, 'courseRating' | 'slopeRating' | 'holes'>,
  percent: number,
): number {
  return roundHalfUp(courseHandicapScaled(index, course) * percent, 113_000);
}

/**
 * A scramble team's Playing Handicap (Rule 7 guidance): the players' unrounded
 * Course Handicaps ordered low to high, each taken at its allowance (the first
 * percent to the lowest), summed, and rounded once.
 */
export function scrambleTeamHandicap(
  indexes: readonly number[],
  course: Pick<GolfCourse, 'courseRating' | 'slopeRating' | 'holes'>,
  percents: readonly number[],
): number {
  const scaled = indexes.map((index) => courseHandicapScaled(index, course));
  scaled.sort((x, y) => x - y);
  let sum = 0;
  for (const [position, value] of scaled.entries()) sum += value * (percents[position] ?? 0);
  return roundHalfUp(sum, 113_000);
}

/**
 * Strokes a Playing Handicap receives on the hole of `strokeIndex` on a card of
 * `holes` (Appendix C): from stroke index 1 upward, a second round of strokes
 * past `holes`; a plus handicap gives strokes back from the highest index down
 * (−1 on stroke index 18 and 17 for a +2 on 18 holes).
 */
export function strokesReceived(playing: number, strokeIndex: number, holes: number): number {
  const count = Math.abs(playing);
  const base = Math.floor(count / holes);
  const extra = count % holes;
  if (playing >= 0) return base + (strokeIndex <= extra ? 1 : 0);
  // `0 - x`, never `-x`: a plus handicap that gives nothing back on this hole is 0, not −0.
  return 0 - (base + (strokeIndex > holes - extra ? 1 : 0));
}

/** Rules of Golf 21.1b: 2 + (par − net), never below 0; a hole with no score returned is 0. */
export function stablefordPoints(par: number, gross: number, received: number): number {
  if (gross === 0) return 0;
  return Math.max(0, 2 + par - (gross - received));
}

/*
 * ---------------------------------------------------------------------------
 * Cards and leaderboards
 * ---------------------------------------------------------------------------
 */

/**
 * One hole of a card: strokes taken (1…20), `0` for "no score returned" (a
 * pick-up — Stableford scores it 0, stroke play has no total), or `null` not
 * entered yet.
 */
export type GolfHoleScore = number | null;

/** One entry's round as the leaderboards read it. */
export interface GolfCard {
  readonly entryId: string;
  readonly round: number;
  readonly holes: readonly GolfHoleScore[];
  /** The entered index of each player (one for an individual card, every player for a scramble). */
  readonly indexes: readonly number[];
}

export interface GolfRoundLine {
  readonly round: number;
  /** Holes with a score (a pick-up counts as played). */
  readonly thru: number;
  readonly gross: number | null;
  readonly playingHandicap: number;
  readonly value: number | null;
}

export interface GolfLeaderboardRow {
  readonly entryId: string;
  /** 1-based; equal positions share it; `null` until every round is complete. */
  readonly position: number | null;
  /** Strokes (lower is better) or Stableford points (higher is better). */
  readonly total: number | null;
  /** Stroke play: the total against the card's par over the rounds completed. */
  readonly toPar: number | null;
  readonly rounds: readonly GolfRoundLine[];
  /** Separated from an equal total by the countback on the last round's last N holes. */
  readonly countback: number | null;
}

export interface GolfLeaderboard {
  readonly competition: GolfCompetition;
  readonly lowerIsBetter: boolean;
  /** The allowance applied (100 for gross). */
  readonly allowancePercent: number;
  readonly rows: readonly GolfLeaderboardRow[];
}

/**
 * The allowance a competition applies: gross none (0), net and Stableford their
 * own; a scramble's net is the per-player allowances (`scrambleAllowancePercents`),
 * shown as 100.
 */
function allowanceOf(rules: GolfRuleset, competition: GolfCompetition): number {
  switch (competition) {
    case 'stroke_net':
      return rules.strokeNetAllowancePercent;
    case 'stableford':
      return rules.stablefordAllowancePercent;
    case 'stroke_gross':
    case 'scramble_gross':
      return 0;
    case 'scramble_net':
      return 100;
    case 'four_ball_stroke':
      return rules.fourBallStrokeAllowancePercent ?? GOLF_FOUR_BALL_STROKE_PLAY_ALLOWANCE;
  }
}

/** The Playing Handicap a card plays to in a competition. */
export function cardPlayingHandicap(
  rules: GolfRuleset,
  course: GolfCourse,
  competition: GolfCompetition,
  indexes: readonly number[],
): number {
  if (competition === 'stroke_gross' || competition === 'scramble_gross') return 0;
  if (competition === 'scramble_net') {
    return scrambleTeamHandicap(indexes, course, rules.scrambleAllowancePercents);
  }
  return playingHandicap(indexes[0] ?? 0, course, allowanceOf(rules, competition));
}

/** Problems a card can have, in the order they are checked. */
export type GolfCardProblem =
  | 'holes_mismatch'
  | 'hole_strokes'
  | 'indexes_mismatch'
  | 'index_over_max'
  | 'index_below_min'
  | 'index_tenths';

/** Whether a card's numbers fit its rules and course (`null` when they do). */
export function golfCardProblem(
  rules: GolfRuleset,
  course: Pick<GolfCourse, 'holes'>,
  card: { readonly holes: readonly GolfHoleScore[]; readonly indexes: readonly number[] },
  players: number,
  /** TASK-247c (q1415): every player's holes, player by player (a four-ball side's card). */
  memberCards = false,
): GolfCardProblem | null {
  const rows = memberCards ? players : 1;
  if (card.holes.length !== course.holes.length * rows || course.holes.length !== rules.holes) {
    return 'holes_mismatch';
  }
  for (const strokes of card.holes) {
    if (strokes === null) continue;
    if (!Number.isInteger(strokes) || strokes < 0 || strokes > GOLF_HOLE_STROKES_MAX) {
      return 'hole_strokes';
    }
  }
  if (card.indexes.length !== players) return 'indexes_mismatch';
  for (const index of card.indexes) {
    if (Math.abs(index * 10 - Math.round(index * 10)) > 1e-9) return 'index_tenths';
    if (index > rules.maxHandicapIndex) return 'index_over_max';
    if (index < GOLF_HANDICAP_INDEX_MIN) return 'index_below_min';
  }
  return null;
}

interface Scored {
  readonly entryId: string;
  readonly lines: GolfRoundLine[];
  readonly complete: boolean;
  readonly total: number | null;
  readonly toPar: number | null;
  /** The last round's card and handicap, for the countback. */
  readonly last: { readonly holes: readonly GolfHoleScore[]; readonly playing: number } | null;
}

function isStableford(competition: GolfCompetition): boolean {
  return competition === 'stableford';
}

/** A round's value in a competition: gross or net strokes, or Stableford points. */
function roundValue(
  competition: GolfCompetition,
  course: GolfCourse,
  holes: readonly GolfHoleScore[],
  playing: number,
): { readonly gross: number | null; readonly value: number | null; readonly thru: number } {
  const thru = holes.filter((strokes) => strokes !== null).length;
  const entered = thru === holes.length;
  const pickedUp = holes.some((strokes) => strokes === 0);
  const gross = entered && !pickedUp ? holes.reduce<number>((s, h) => s + (h ?? 0), 0) : null;
  if (isStableford(competition)) {
    if (!entered) return { gross, value: null, thru };
    let points = 0;
    for (const [index, hole] of course.holes.entries()) {
      points += stablefordPoints(
        hole.par,
        holes[index] ?? 0,
        strokesReceived(playing, hole.strokeIndex, course.holes.length),
      );
    }
    return { gross, value: points, thru };
  }
  return { gross, value: gross === null ? null : gross - playing, thru };
}

/**
 * The countback value of the last `segment` holes by hole number (5A(6)):
 * strokes × holes − handicap × segment (net strokes with the handicap's
 * fraction deducted, scaled to an integer), or Stableford points.
 */
function countbackValue(
  competition: GolfCompetition,
  course: GolfCourse,
  last: NonNullable<Scored['last']>,
  segment: number,
): number {
  const count = course.holes.length;
  const from = count - segment;
  if (isStableford(competition)) {
    let points = 0;
    for (let index = from; index < count; index += 1) {
      const hole = course.holes[index];
      if (hole === undefined) continue;
      points += stablefordPoints(
        hole.par,
        last.holes[index] ?? 0,
        strokesReceived(last.playing, hole.strokeIndex, count),
      );
    }
    return points;
  }
  let strokes = 0;
  for (let index = from; index < count; index += 1) strokes += last.holes[index] ?? 0;
  return strokes * count - last.playing * segment;
}

/**
 * One competition's leaderboard (`TRN-3`: aggregate, lower is better in stroke
 * play). Entries with every round complete are ranked on the summed total;
 * equal totals are separated by the countback on the last round (`countbackHoles`)
 * and otherwise share a position. Entries still playing follow, unranked, with
 * the holes they have played.
 */
export function golfLeaderboard(input: {
  readonly rules: GolfRuleset;
  readonly course: GolfCourse;
  readonly competition: GolfCompetition;
  readonly entryIds: readonly string[];
  readonly cards: readonly GolfCard[];
}): GolfLeaderboard {
  const { rules, course, competition } = input;
  const lowerIsBetter = !isStableford(competition);
  const par = golfCoursePar(course);
  const scored: Scored[] = input.entryIds.map((entryId) => {
    const lines: GolfRoundLine[] = [];
    let last: Scored['last'] = null;
    let total = 0;
    let parPlayed = 0;
    let complete = true;
    for (let round = 1; round <= rules.rounds; round += 1) {
      const card = input.cards.find((c) => c.entryId === entryId && c.round === round);
      if (card === undefined) {
        complete = false;
        continue;
      }
      if (competition === 'four_ball_stroke') {
        // TASK-247c (q1415): the side's better net ball per hole; the countback
        // reads those net scores, so it is handed them with no handicap left.
        const side = fourBallStrokeRound(
          course,
          card.holes,
          card.indexes,
          allowanceOf(rules, competition),
        );
        lines.push({
          round,
          playingHandicap: side.playingHandicap,
          thru: side.thru,
          gross: side.gross,
          value: side.value,
        });
        if (side.value === null) {
          complete = false;
          continue;
        }
        total += side.value;
        parPlayed += par;
        if (round === rules.rounds) {
          last = { holes: side.netHoles.map((net) => net ?? 0), playing: 0 };
        }
        continue;
      }
      const playing = cardPlayingHandicap(rules, course, competition, card.indexes);
      const line = roundValue(competition, course, card.holes, playing);
      lines.push({ round, playingHandicap: playing, ...line });
      if (line.value === null) {
        complete = false;
        continue;
      }
      total += line.value;
      parPlayed += par;
      if (round === rules.rounds) last = { holes: card.holes, playing };
    }
    return {
      entryId,
      lines,
      complete: complete && last !== null,
      total: complete && last !== null ? total : null,
      toPar: lowerIsBetter && parPlayed > 0 && complete ? total - parPlayed : null,
      last,
    };
  });
  const ranked = scored.filter((row) => row.complete);
  const playing = scored.filter((row) => !row.complete);
  const better = (x: number, y: number): number => (lowerIsBetter ? x - y : y - x);
  /** The first countback segment that separates two equal totals, and its order. */
  const countbackOrder = (x: Scored, y: Scored): { order: number; segment: number | null } => {
    if (x.last === null || y.last === null) return { order: 0, segment: null };
    for (const segment of rules.countbackHoles) {
      const order = better(
        countbackValue(competition, course, x.last, segment),
        countbackValue(competition, course, y.last, segment),
      );
      if (order !== 0) return { order, segment };
    }
    return { order: 0, segment: null };
  };
  ranked.sort(
    (x, y) =>
      better(x.total ?? 0, y.total ?? 0) ||
      countbackOrder(x, y).order ||
      (x.entryId < y.entryId ? -1 : 1),
  );
  const rows: GolfLeaderboardRow[] = [];
  for (const [index, row] of ranked.entries()) {
    const before = ranked[index - 1];
    const after = ranked[index + 1];
    const sharesBefore =
      before !== undefined && before.total === row.total && countbackOrder(before, row).order === 0;
    const previous = rows[index - 1];
    const position = sharesBefore && previous !== undefined ? previous.position : index + 1;
    const decided = [before, after]
      .filter((other): other is Scored => other !== undefined && other.total === row.total)
      .map((other) => countbackOrder(row, other).segment)
      .filter((segment): segment is number => segment !== null);
    rows.push({
      entryId: row.entryId,
      position,
      total: row.total,
      toPar: row.toPar,
      rounds: row.lines,
      countback: decided.length === 0 ? null : Math.min(...decided),
    });
  }
  playing.sort((x, y) => (x.entryId < y.entryId ? -1 : 1));
  for (const row of playing) {
    rows.push({
      entryId: row.entryId,
      position: null,
      total: null,
      toPar: null,
      rounds: row.lines,
      countback: null,
    });
  }
  return {
    competition,
    lowerIsBetter,
    allowancePercent: allowanceOf(rules, competition),
    rows,
  };
}

/**
 * The competitions a division's cards feed, as the ruleset lists them:
 * individual, scramble team (`true` / `'team'`) or four-ball side
 * (`'doubles'`, TASK-247c).
 */
export function golfCompetitionsFor(
  rules: GolfRuleset,
  kind: boolean | 'singles' | 'doubles' | 'team',
): GolfCompetition[] {
  const allowed =
    kind === 'doubles'
      ? GOLF_FOUR_BALL_COMPETITIONS
      : kind === true || kind === 'team'
        ? GOLF_TEAM_COMPETITIONS
        : GOLF_INDIVIDUAL_COMPETITIONS;
  return rules.competitions.filter((competition) => allowed.includes(competition));
}

/** One four-ball stroke-play round of a side (TASK-247c, q1415). */
export interface GolfFourBallRound {
  /** Holes both partners have an entry on (a pick-up counts as entered). */
  readonly thru: number;
  /** The counting partner's gross strokes summed; `null` until the side has a score on every hole. */
  readonly gross: number | null;
  /** The side's net score; `null` until it has a score on every hole. */
  readonly value: number | null;
  /** The lower of the partners' Playing Handicaps (shown on the line). */
  readonly playingHandicap: number;
  /** The side's net score on each hole (`null`: not entered, or no partner scored). */
  readonly netHoles: readonly (number | null)[];
}

/**
 * A four-ball side's stroke-play round (Rules of Golf 23.2, Appendix C): each
 * partner plays to `percent` % of their own unrounded Course Handicap (Rule
 * 6.2a, rounded once); on each hole the side scores the **lower net** of the
 * partners who returned a score (a pick-up, `0`, does not count; equal nets
 * count the lower gross); a hole on which neither partner scored leaves the
 * side with no score for the round (Rule 23.2b), so the round has no total.
 * `holes` is the card player by player: the first partner's holes, then the
 * second's.
 */
export function fourBallStrokeRound(
  course: GolfCourse,
  holes: readonly GolfHoleScore[],
  indexes: readonly number[],
  percent: number,
): GolfFourBallRound {
  const count = course.holes.length;
  const players = Math.max(1, indexes.length);
  const playing = indexes.map((index) => playingHandicap(index, course, percent));
  const netHoles: (number | null)[] = [];
  let thru = 0;
  let gross = 0;
  let value = 0;
  let scored = true;
  for (const [hole, card] of course.holes.entries()) {
    let entered = true;
    let best: { readonly net: number; readonly gross: number } | null = null;
    for (let player = 0; player < players; player += 1) {
      const strokes = holes[player * count + hole] ?? null;
      if (strokes === null) {
        entered = false;
        continue;
      }
      if (strokes === 0) continue;
      const net = strokes - strokesReceived(playing[player] ?? 0, card.strokeIndex, count);
      if (best === null || net < best.net || (net === best.net && strokes < best.gross)) {
        best = { net, gross: strokes };
      }
    }
    if (entered) thru += 1;
    if (!entered || best === null) {
      netHoles.push(null);
      scored = false;
      continue;
    }
    netHoles.push(best.net);
    gross += best.gross;
    value += best.net;
  }
  const complete = scored && thru === count;
  return {
    thru,
    gross: complete ? gross : null,
    value: complete ? value : null,
    playingHandicap: playing.length === 0 ? 0 : Math.min(...playing),
    netHoles,
  };
}

/*
 * ---------------------------------------------------------------------------
 * The start list: tee times and shotgun starts (q1389)
 * ---------------------------------------------------------------------------
 */

export interface GolfStartSlot {
  readonly entryId: string;
  /** 1-based group number. */
  readonly group: number;
  readonly startsAt: Date;
  /** The hole the group starts on (1 or 10 off two tees; any hole in a shotgun). */
  readonly startHole: number;
}

export type GolfStartRequest =
  | {
      readonly start: 'tee_times';
      readonly firstTeeAt: Date;
      readonly intervalMinutes: number;
      /** `[1]` off the first tee, `[1, 10]` off two tees at once. */
      readonly tees: readonly number[];
    }
  | {
      readonly start: 'shotgun';
      readonly at: Date;
      /** Groups sent off each hole (1, or 2 for an "A" and "B" group). */
      readonly groupsPerHole: number;
    };

export type GolfStartProblem = 'too_many_groups' | 'tee_invalid';

/**
 * Groups entries in their order, `perGroup` to a group, and starts each group:
 * off the tees at `intervalMinutes` (two tees share a time), or a shotgun with
 * groups spread over holes 1…`holes` (`groupsPerHole` to a hole). A shotgun
 * with more groups than holes × `groupsPerHole` is refused.
 */
export function golfStartList(
  entryIds: readonly string[],
  perGroup: number,
  holes: number,
  request: GolfStartRequest,
):
  | { readonly ok: true; readonly slots: GolfStartSlot[] }
  | {
      readonly ok: false;
      readonly problem: GolfStartProblem;
    } {
  const size = Math.max(1, perGroup);
  const groups = Math.ceil(entryIds.length / size);
  const slots: GolfStartSlot[] = [];
  if (request.start === 'tee_times') {
    const tees = request.tees;
    if (tees.length === 0 || tees.some((tee) => tee < 1 || tee > holes)) {
      return { ok: false, problem: 'tee_invalid' };
    }
    for (const [index, entryId] of entryIds.entries()) {
      const group = Math.floor(index / size);
      const wave = Math.floor(group / tees.length);
      slots.push({
        entryId,
        group: group + 1,
        startsAt: new Date(request.firstTeeAt.getTime() + wave * request.intervalMinutes * 60_000),
        startHole: tees[group % tees.length] ?? 1,
      });
    }
    return { ok: true, slots };
  }
  if (groups > holes * Math.max(1, request.groupsPerHole)) {
    return { ok: false, problem: 'too_many_groups' };
  }
  for (const [index, entryId] of entryIds.entries()) {
    const group = Math.floor(index / size);
    slots.push({
      entryId,
      group: group + 1,
      startsAt: request.at,
      startHole: (group % holes) + 1,
    });
  }
  return { ok: true, slots };
}

/*
 * ---------------------------------------------------------------------------
 * Match play and four-ball (`TRN-10`; TASK-247a, PRD §12 q1405)
 * ---------------------------------------------------------------------------
 *
 * Pure engines first, wired later (the TASK-245 rule): a golf division still
 * draws no matches, and storing a golf match-play bracket is TASK-247b's. The
 * arithmetic follows the Rules of Golf (2023) and the Rules of Handicapping
 * (2024), research recorded in q1405:
 *
 * - Appendix C: singles match play 100 %, four-ball match play 90 %, four-ball
 *   stroke play 85 %. In match play the player with the lowest handicap plays
 *   off zero and the others receive the allowance **of the difference** (the
 *   2024 change: applied to the difference, not to each player's handicap),
 *   from the **unrounded** Course Handicaps, rounded once (Rule 6.1 Note) —
 *   the USGA's example: Course Handicaps 10, 18, 27, 39 at 90 % → 0, 7, 15, 26.
 * - Rule 3.2a: a hole is won by the side with the lower net score and halved on
 *   equal scores; the match is won when a side leads by more holes than are left
 *   ("3&2"), or leads after the last hole ("1 up").
 * - Rule 23.2: in four-ball each partner plays their own ball and the side's
 *   score on a hole is the lower net score of the partners; a partner who
 *   returns no score (picks up) does not count, and a side with no score at all
 *   loses the hole (a conceded hole, Rule 3.2b).
 */

/** Appendix C's recommended allowances for the match-play family. */
export const GOLF_SINGLES_MATCH_PLAY_ALLOWANCE = 100;
export const GOLF_FOUR_BALL_MATCH_PLAY_ALLOWANCE = 90;
export const GOLF_FOUR_BALL_STROKE_PLAY_ALLOWANCE = 85;

/**
 * Strokes each player receives in a match (Appendix C, 2024): the lowest
 * unrounded Course Handicap plays off zero; every other player receives
 * `percent` % of the difference from it, rounded once with .5 upward. Order is
 * kept: the answer's `n`-th number is `indexes[n]`'s.
 */
export function matchPlayStrokes(
  indexes: readonly number[],
  course: Pick<GolfCourse, 'courseRating' | 'slopeRating' | 'holes'>,
  percent: number,
): number[] {
  const scaled = indexes.map((index) => courseHandicapScaled(index, course));
  if (scaled.length === 0) return [];
  const lowest = Math.min(...scaled);
  return scaled.map((value) => roundHalfUp((value - lowest) * percent, 113_000));
}

/** One player's card in a match: gross strokes per hole (`0` = no score, `null` = not played yet). */
export interface GolfMatchPlayer {
  readonly holes: readonly GolfHoleScore[];
  /** Strokes received in the match (`matchPlayStrokes`). */
  readonly strokes: number;
}

export type GolfMatchHole = 'a' | 'b' | 'halved';

export interface GolfMatchState {
  /** Each hole played, in order, until the match was decided or the cards stop. */
  readonly holes: readonly GolfMatchHole[];
  /** Holes up for side a (negative: side b leads). */
  readonly up: number;
  /** Holes played. */
  readonly thru: number;
  /** `null` while the match goes on, and when it is all square after the last hole. */
  readonly winner: 'a' | 'b' | null;
  /** How it ended: "3&2", "1 up", "AS" (all square after the last hole), or `null` while on. */
  readonly result: string | null;
}

/**
 * A side's net score on hole `index` (Rule 23.2): the lowest net of its players
 * who returned a score; `0` when none did (the hole is conceded); `null` when a
 * player has not entered the hole yet.
 */
function sideNet(
  side: readonly GolfMatchPlayer[],
  index: number,
  hole: GolfHole,
  count: number,
): number | null {
  let best: number | null = null;
  for (const player of side) {
    const gross = player.holes[index];
    if (gross === undefined || gross === null) return null;
    if (gross === 0) continue;
    const net = gross - strokesReceived(player.strokes, hole.strokeIndex, count);
    if (best === null || net < best) best = net;
  }
  return best ?? 0;
}

function holeOutcome(netA: number, netB: number): GolfMatchHole {
  if (netA === netB) return 'halved';
  // 0 is a side with no score: it loses to any score.
  if (netA === 0) return 'b';
  if (netB === 0) return 'a';
  return netA < netB ? 'a' : 'b';
}

/**
 * A match between two sides of one player (singles) or two (four-ball), hole
 * by hole from hole 1 (Rule 3.2a). The walk stops at the first hole a player
 * has not entered, or when the match is decided.
 */
export function golfMatchPlay(
  course: Pick<GolfCourse, 'holes'>,
  a: readonly GolfMatchPlayer[],
  b: readonly GolfMatchPlayer[],
): GolfMatchState {
  const count = course.holes.length;
  const holes: GolfMatchHole[] = [];
  let up = 0;
  for (const [index, hole] of course.holes.entries()) {
    const netA = sideNet(a, index, hole, count);
    const netB = sideNet(b, index, hole, count);
    if (netA === null || netB === null) break;
    const outcome = holeOutcome(netA, netB);
    holes.push(outcome);
    if (outcome === 'a') up += 1;
    if (outcome === 'b') up -= 1;
    const left = count - holes.length;
    if (Math.abs(up) > left) {
      const lead = String(Math.abs(up));
      return {
        holes,
        up,
        thru: holes.length,
        winner: up > 0 ? 'a' : 'b',
        result: left === 0 ? `${lead} up` : `${lead}&${String(left)}`,
      };
    }
  }
  const finished = holes.length === count;
  return {
    holes,
    up,
    thru: holes.length,
    winner: null,
    result: finished && up === 0 ? 'AS' : null,
  };
}

/*
 * ---------------------------------------------------------------------------
 * A match-play knockout match decided (TASK-247b, q1408–q1410)
 * ---------------------------------------------------------------------------
 */

/** How a decided match was decided: on the holes, on extra holes, or by the seed rule. */
export type GolfMatchDecidedBy = 'holes' | 'extra_holes' | 'seed';

export interface GolfMatchDecision {
  /** The stipulated round, as `golfMatchPlay` walks it. */
  readonly round: GolfMatchState;
  /** Extra holes played after an all-square round (Rule 3.2a(4)); 0 when none. */
  readonly extraHoles: number;
  /** Holes each side won, extra holes included — the result row a bracket stores. */
  readonly holesWon: { readonly a: number; readonly b: number };
  readonly winner: 'a' | 'b' | null;
  readonly decidedBy: GolfMatchDecidedBy | null;
}

/**
 * A knockout match-play match (q1409): the stipulated round (`golfMatchPlay`),
 * then, when it ends all square, the ruleset's halved-match rule —
 * `extra_holes` walks the players' entries past the last hole (extra hole `k`
 * is played as course hole `k mod holes`, strokes received as in the round,
 * Appendix C) until a side wins a hole; `higher_seed` hands the match to
 * `betterSeed`. `winner` is `null` while the match is not decided.
 */
export function golfMatchDecision(
  course: Pick<GolfCourse, 'holes'>,
  a: readonly GolfMatchPlayer[],
  b: readonly GolfMatchPlayer[],
  halved: GolfHalvedMatch,
  betterSeed: 'a' | 'b',
): GolfMatchDecision {
  const round = golfMatchPlay(course, a, b);
  const won = { a: 0, b: 0 };
  for (const hole of round.holes) {
    if (hole === 'a') won.a += 1;
    if (hole === 'b') won.b += 1;
  }
  if (round.winner !== null) {
    return { round, extraHoles: 0, holesWon: won, winner: round.winner, decidedBy: 'holes' };
  }
  if (round.result !== 'AS') {
    return { round, extraHoles: 0, holesWon: won, winner: null, decidedBy: null };
  }
  if (halved === 'higher_seed') {
    return { round, extraHoles: 0, holesWon: won, winner: betterSeed, decidedBy: 'seed' };
  }
  const count = course.holes.length;
  let extra = 0;
  for (;;) {
    const hole = course.holes[extra % count];
    if (hole === undefined) break;
    const index = count + extra;
    const netA = sideNet(a, index, hole, count);
    const netB = sideNet(b, index, hole, count);
    if (netA === null || netB === null) break;
    extra += 1;
    const outcome = holeOutcome(netA, netB);
    if (outcome === 'halved') continue;
    won[outcome] += 1;
    return { round, extraHoles: extra, holesWon: won, winner: outcome, decidedBy: 'extra_holes' };
  }
  return { round, extraHoles: extra, holesWon: won, winner: null, decidedBy: null };
}

export type GolfMatchReportProblem =
  | 'games_after_decided'
  | 'game_over_target'
  | 'winner_required'
  | 'too_few_games'
  | 'game_tied'
  | 'winner_mismatch';

/**
 * Whether a reported golf match-play result is possible (q1410): at most one
 * row, the holes each side won (extra holes included). A played match goes to
 * the side that won more holes; a level row is a match the seed rule decided
 * (`higher_seed`) and must name its winner — under `extra_holes` a played match
 * never ends level. A walkover, forfeit or retirement names its winner and may
 * carry the holes it stopped at.
 */
export function golfMatchReportVerdict(
  rules: Pick<GolfRuleset, 'holes'> & { readonly matchPlay: GolfMatchPlay },
  report: {
    readonly outcome: string;
    readonly games: readonly { readonly a: number; readonly b: number }[];
    readonly winner: 'a' | 'b' | null;
  },
):
  | { readonly ok: true; readonly winner: 'a' | 'b' }
  | { readonly ok: false; readonly problem: GolfMatchReportProblem } {
  if (report.games.length > 1) return { ok: false, problem: 'games_after_decided' };
  const row = report.games[0];
  if (row !== undefined && row.a + row.b > 2 * rules.holes) {
    return { ok: false, problem: 'game_over_target' };
  }
  if (report.outcome !== 'played' || (row !== undefined && row.a === row.b)) {
    if (report.outcome === 'played' && rules.matchPlay.halvedMatch === 'extra_holes') {
      return { ok: false, problem: 'game_tied' };
    }
    return report.winner === null
      ? { ok: false, problem: 'winner_required' }
      : { ok: true, winner: report.winner };
  }
  if (row === undefined) return { ok: false, problem: 'too_few_games' };
  const winner = row.a > row.b ? 'a' : 'b';
  if (report.winner !== null && report.winner !== winner) {
    return { ok: false, problem: 'winner_mismatch' };
  }
  return { ok: true, winner };
}
