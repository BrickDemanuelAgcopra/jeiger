/**
 * Scoring, advancement, scheduling checks and standings views (`TRN-6`, `TRN-7`,
 * `TRN-8`; TASK-244d, PDD §8.14 "Scoring").
 *
 * Pure functions over rows the API reads, so the rules are unit-tested with no
 * database and the clients can draw the same answers:
 *
 * 1. **Seats are planned, never incremented** (`planSeats`). Every bracket
 *    match's entries are recomputed from its sources — a seed written at the
 *    draw, the winner or loser of a **final** earlier match, a pool place once
 *    **every** pool match is final — so a disputed result holds every match that
 *    depends on it simply by not being final. The API compares the plan with
 *    what is stored: a match that has not started (`unassigned`, `scheduled`)
 *    is re-seated; one that has started is never touched — a correction that
 *    would change it needs a director's ruling, never an automatic re-draw.
 *    TASK-245a (q1375): a double elimination's sources name their bracket, and
 *    its conditional grand-final reset is planned too — voided when the
 *    winners' champion (side `a`) takes the first grand final, re-opened when a
 *    correction hands that final to the losers' champion.
 * 2. **A schedule is checked against everything else in the tournament**
 *    (`scheduleProblems`): no player in two overlapping matches (across every
 *    division — the player is an account, not an entry), the configured rest
 *    between a player's matches, a court never double-booked, and a match never
 *    before one whose result it needs. TASK-246 (q1384, q1385) adds the
 *    constraint scheduler's checks: a coach in two overlapping matches (a coach
 *    may hold several teams), an entry over its matches in one local day, two
 *    courts sharing one floor used at once, and **work commitments** — a team
 *    assigned to work (referee) a match is never scheduled to play, or to work,
 *    another match at that time, and never works its own.
 * 3. **A standing says why it ranks there** (`standingExplanation`), from the
 *    criterion `rankPool` reports.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import {
  TournamentMatchBracketSchema,
  type DrawSource,
  type TournamentMatchBracket,
} from './tournament-draws.js';
import {
  TournamentResultKindSchema,
  TournamentStageKindSchema,
  type TournamentStageKind,
} from './tournament-records.js';
import {
  GameScoreSchema,
  MatchOutcomeSchema,
  MatchSideSchema,
  TiebreakCriterionSchema,
  type GameScore,
  type MatchOutcome,
  type MatchSide,
  type TiebreakCriterion,
} from './tournament-rulesets.js';
import { rankPool, type PoolResult, type Standing } from './tournament-standings.js';
import { TournamentMatchStatusSchema, type TournamentMatchStatus } from './tournament-states.js';

/*
 * ---------------------------------------------------------------------------
 * Match states the rules read
 * ---------------------------------------------------------------------------
 */

/** A match whose entries may still be re-seated: nobody has been called to play it. */
export const TOURNAMENT_MATCH_UNSTARTED: ReadonlySet<TournamentMatchStatus> = new Set([
  'unassigned',
  'scheduled',
]);

/** A match that has started or ended: its entries are never changed without a ruling. */
export function matchHasStarted(status: TournamentMatchStatus): boolean {
  return !TOURNAMENT_MATCH_UNSTARTED.has(status) && status !== 'void';
}

/*
 * ---------------------------------------------------------------------------
 * Advancement
 * ---------------------------------------------------------------------------
 */

/** One match as the seat planner reads it. */
export interface SeatMatch {
  readonly id: string;
  readonly stageKind: TournamentStageKind;
  /** A double elimination's bracket (q1375); `null` or absent for every other stage. */
  readonly bracket?: TournamentMatchBracket | null;
  readonly pool: number | null;
  readonly round: number;
  readonly slot: number;
  readonly thirdPlace: boolean;
  readonly sourceA: DrawSource;
  readonly sourceB: DrawSource;
  readonly entryA: string | null;
  readonly entryB: string | null;
  readonly status: TournamentMatchStatus;
  readonly winnerSide: MatchSide | null;
  readonly outcome: MatchOutcome | null;
  readonly games: readonly GameScore[];
}

export interface SeatPlan {
  /** Each bracket match's entries as its sources say now (`null`: not known yet). */
  readonly seats: ReadonlyMap<
    string,
    { readonly entryA: string | null; readonly entryB: string | null }
  >;
  /** Whether the division has a pool stage and every match of it is final (or void). */
  readonly poolsComplete: boolean;
  /** Pool → entry ids in finishing order; filled only once the pools are complete. */
  readonly poolPlaces: ReadonlyMap<number, readonly string[]>;
  /**
   * TASK-245a (q1375): each conditional grand-final reset — `true` when it must
   * be played (the losers' champion won the first grand final), `false` when it
   * is not needed (the winners' champion did), `null` while that final is not final.
   */
  readonly resets: ReadonlyMap<string, boolean | null>;
}

/** Stages whose matches advance by winner/loser sources. */
export function isBracketStage(kind: TournamentStageKind): boolean {
  return kind === 'single_elimination' || kind === 'double_elimination';
}

/** The conditional grand-final reset of a double elimination (q1375). */
export function isConditionalReset(
  match: Pick<SeatMatch, 'round'> & { readonly bracket?: TournamentMatchBracket | null },
): boolean {
  return match.bracket === 'grand_final' && match.round === 2;
}

/** A bracket position as sources name it: bracket (none in single elimination), round, slot. */
function positionKey(
  bracket: TournamentMatchBracket | null | undefined,
  round: number,
  slot: number,
): string {
  return `${bracket ?? '-'}:${String(round)}:${String(slot)}`;
}

/**
 * The final results of a set of round-robin matches, as `rankPool` reads them.
 * `standingGames` turns a match's rows into what standings count
 * (`standingGamesFor(snapshot)`: tennis drops an unfinished set and counts a
 * match tiebreak 1–0); the rows as reported when omitted.
 */
export function poolResultsOf(
  matches: readonly SeatMatch[],
  standingGames: (games: readonly GameScore[]) => readonly GameScore[] = (games) => games,
): PoolResult[] {
  return matches.flatMap((match) =>
    match.status === 'final' &&
    match.winnerSide !== null &&
    match.outcome !== null &&
    match.entryA !== null &&
    match.entryB !== null
      ? [
          {
            a: match.entryA,
            b: match.entryB,
            winner: match.winnerSide,
            outcome: match.outcome,
            games: standingGames(match.games),
          },
        ]
      : [],
  );
}

/** Every entry that appears in these matches, in first-appearance order. */
export function entriesOfMatches(matches: readonly SeatMatch[]): string[] {
  const seen = new Set<string>();
  for (const match of matches) {
    if (match.entryA !== null) seen.add(match.entryA);
    if (match.entryB !== null) seen.add(match.entryB);
  }
  return [...seen];
}

/** The entry on a side of a match; the other side's entry is the loser's. */
function sideEntry(match: SeatMatch, side: MatchSide): string | null {
  return side === 'a' ? match.entryA : match.entryB;
}

/**
 * Plans every bracket match's entries of one division from its sources
 * (rule 1). `withdrawn` entries leave pool standings (USA Pickleball
 * 15.B.4.a); `order` is the snapshot's tiebreak order and `lotSeed` makes the
 * draw of lots stable (the division id).
 */
export function planSeats(input: {
  readonly matches: readonly SeatMatch[];
  readonly withdrawn: ReadonlySet<string>;
  readonly order: readonly TiebreakCriterion[];
  readonly lotSeed: string;
  /** What standings count of a match's rows (`standingGamesFor(snapshot)`); the rows as reported when omitted. */
  readonly standingGames?: (games: readonly GameScore[]) => readonly GameScore[];
}): SeatPlan {
  const poolMatches = input.matches.filter((match) => match.stageKind === 'pools');
  const poolsComplete =
    poolMatches.length > 0 &&
    poolMatches.every((match) => match.status === 'final' || match.status === 'void');
  const poolPlaces = new Map<number, readonly string[]>();
  if (poolsComplete) {
    const pools = [...new Set(poolMatches.map((match) => match.pool ?? 0))].toSorted(
      (x, y) => x - y,
    );
    for (const pool of pools) {
      const inPool = poolMatches.filter((match) => (match.pool ?? 0) === pool);
      const standings = rankPool({
        entries: entriesOfMatches(inPool),
        results: poolResultsOf(inPool, input.standingGames),
        withdrawn: input.withdrawn,
        order: input.order,
        lotSeed: `${input.lotSeed}:${String(pool)}`,
      });
      poolPlaces.set(
        pool,
        standings.map((standing) => standing.entryId),
      );
    }
  }

  const bracket = input.matches
    .filter((match) => isBracketStage(match.stageKind))
    .toSorted((x, y) => x.round - y.round || Number(x.thirdPlace) - Number(y.thirdPlace));
  const byPosition = new Map(
    bracket
      .filter((match) => !match.thirdPlace)
      .map((match) => [positionKey(match.bracket, match.round, match.slot), match] as const),
  );

  const resolve = (source: DrawSource, current: string | null): string | null => {
    switch (source.kind) {
      case 'seed':
        // Written at the draw; a seed's entry never moves.
        return current;
      case 'pool_place':
        return poolsComplete ? (poolPlaces.get(source.pool)?.[source.place - 1] ?? null) : null;
      case 'winner':
      case 'loser': {
        const from = byPosition.get(positionKey(source.bracket, source.round, source.slot));
        if (from === undefined || from.status !== 'final' || from.winnerSide === null) return null;
        const side: MatchSide =
          source.kind === 'winner' ? from.winnerSide : from.winnerSide === 'a' ? 'b' : 'a';
        return sideEntry(from, side);
      }
    }
  };

  const seats = new Map<string, { entryA: string | null; entryB: string | null }>();
  const resets = new Map<string, boolean | null>();
  for (const match of bracket) {
    if (isConditionalReset(match)) {
      // Played only when the losers' champion (side b) won the first grand final.
      const first = byPosition.get(positionKey('grand_final', 1, match.slot));
      const needed =
        first === undefined || first.status !== 'final' || first.winnerSide === null
          ? null
          : first.winnerSide === 'b';
      resets.set(match.id, needed);
      if (needed !== true) {
        seats.set(match.id, { entryA: null, entryB: null });
        continue;
      }
    }
    seats.set(match.id, {
      entryA: resolve(match.sourceA, match.entryA),
      entryB: resolve(match.sourceB, match.entryB),
    });
  }
  return { seats, poolsComplete, poolPlaces, resets };
}

/** A bracket match whose stored entries differ from the plan. */
export interface SeatChange {
  readonly matchId: string;
  readonly entryA: string | null;
  readonly entryB: string | null;
  /** Started (or ended): never re-seated without a director's ruling. */
  readonly started: boolean;
  /**
   * TASK-245a (q1375): a conditional reset the plan voids (`void`: not needed,
   * its entries cleared) or re-opens (`reopen`: a voided reset needed again);
   * absent for an ordinary re-seat.
   */
  readonly reset?: 'void' | 'reopen';
}

/**
 * The matches whose stored entries the plan would change. Void matches are left
 * alone, except a conditional reset the plan needs again (q1375).
 */
export function seatChanges(plan: SeatPlan, matches: readonly SeatMatch[]): SeatChange[] {
  return matches.flatMap((match): SeatChange[] => {
    const seat = plan.seats.get(match.id);
    if (seat === undefined) return [];
    const reset = plan.resets.get(match.id);
    if (reset === false) {
      if (match.status === 'void') return [];
      const started = matchHasStarted(match.status);
      return [{ matchId: match.id, entryA: null, entryB: null, started, reset: 'void' }];
    }
    if (match.status === 'void') {
      if (reset !== true) return [];
      const { entryA, entryB } = seat;
      return [{ matchId: match.id, entryA, entryB, started: false, reset: 'reopen' }];
    }
    if (seat.entryA === match.entryA && seat.entryB === match.entryB) return [];
    return [
      {
        matchId: match.id,
        entryA: seat.entryA,
        entryB: seat.entryB,
        started: matchHasStarted(match.status),
      },
    ];
  });
}

/**
 * The matches whose result a match needs before it can be played: the
 * winner's or loser's match for a bracket source, and every match of the
 * pool for a pool place.
 */
export function feederMatchIds(match: SeatMatch, matches: readonly SeatMatch[]): string[] {
  const ids = new Set<string>();
  for (const source of [match.sourceA, match.sourceB]) {
    if (source.kind === 'winner' || source.kind === 'loser') {
      for (const other of matches) {
        if (
          isBracketStage(other.stageKind) &&
          !other.thirdPlace &&
          (other.bracket ?? null) === (source.bracket ?? null) &&
          other.round === source.round &&
          other.slot === source.slot
        ) {
          ids.add(other.id);
        }
      }
    } else if (source.kind === 'pool_place') {
      for (const other of matches) {
        if (other.stageKind === 'pools' && other.pool === source.pool) ids.add(other.id);
      }
    }
  }
  return [...ids];
}

/**
 * Whether this is the division's final (it may play a different number of
 * games). In a double elimination (q1375, q1379) every grand-final match is a
 * final — the first and its reset; with no grand final (`none`) the winners'
 * bracket final decides the title and is the final.
 */
export function isFinalMatch(match: SeatMatch, matches: readonly SeatMatch[]): boolean {
  if (match.stageKind === 'double_elimination') {
    if (match.bracket === 'grand_final') return true;
    const inStage = matches.filter((other) => other.stageKind === 'double_elimination');
    if (match.bracket !== 'winners' || inStage.some((other) => other.bracket === 'grand_final')) {
      return false;
    }
    const lastWinners = Math.max(
      ...inStage.filter((other) => other.bracket === 'winners').map((other) => other.round),
    );
    return match.round === lastWinners;
  }
  if (match.stageKind !== 'single_elimination' || match.thirdPlace) return false;
  const last = Math.max(
    ...matches
      .filter((other) => other.stageKind === 'single_elimination')
      .map((other) => other.round),
  );
  return match.round === last;
}

/*
 * ---------------------------------------------------------------------------
 * Scheduling checks (TRN-6)
 * ---------------------------------------------------------------------------
 */

/** One match on the clock: when, how long, where, who and what it waits for. */
export interface ScheduleSlot {
  readonly matchId: string;
  /** Epoch milliseconds. */
  readonly startMs: number;
  readonly minutes: number;
  readonly court: string | null;
  /** The account ids of everybody playing (across every division). */
  readonly players: readonly string[];
  /** Matches whose result this one needs (`feederMatchIds`). */
  readonly dependsOn: readonly string[];
  /** TASK-246: the two entries playing (per-day caps, work commitments). */
  readonly entries?: readonly string[];
  /** TASK-246: the account ids of both entries' coaches (they need no rest, only presence). */
  readonly coaches?: readonly string[];
  /** TASK-246 (q1385): the entry assigned to work (referee) this match, if any. */
  readonly workEntryId?: string | null;
}

/**
 * TASK-246 (q1384): what else the constraint scheduler is told. Every value
 * comes from the frozen ruleset (`scheduleRulesOf`) or the tournament's own
 * settings (`court_groups`), never from code.
 */
export interface ScheduleConstraints {
  /** Courts sharing one floor: two courts of one group are never used at once. */
  readonly courtGroups?: readonly (readonly string[])[];
  /** The most matches one entry plays in one local day; `null` or absent: no cap. */
  readonly maxMatchesPerDay?: number | null;
  /** The local day of an instant (the tournament's zone); the UTC date when absent. */
  readonly dayOf?: (ms: number) => string;
}

export const SCHEDULE_PROBLEM_KINDS = [
  'player_overlap',
  'player_rest',
  'court_overlap',
  'stage_order',
  // TASK-246 (q1384, q1385).
  'coach_overlap',
  'work_conflict',
  'work_self',
  'daily_cap',
  'floor_overlap',
] as const;
export type ScheduleProblemKind = (typeof SCHEDULE_PROBLEM_KINDS)[number];

export interface ScheduleProblem {
  readonly kind: ScheduleProblemKind;
  readonly matchId: string;
  readonly otherMatchId: string;
  /** The player or coach twice booked or short of rest. */
  readonly userId?: string;
  /** TASK-246: the entry over its daily cap, or the work team committed elsewhere. */
  readonly entryId?: string;
}

const MINUTE_MS = 60_000;

/** Court labels compare without case or surrounding space ("Court 1" = "court 1 "). */
export function courtKey(label: string): string {
  return label.trim().toLowerCase();
}

/** The UTC calendar date of an instant, `YYYY-MM-DD` (the default `dayOf`). */
export function scheduleUtcDayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Whether two court labels name courts of one shared floor (and not the same court). */
function shareFloor(
  groups: readonly (readonly string[])[],
  court: string | null,
  otherCourt: string | null,
): boolean {
  if (court === null || otherCourt === null) return false;
  const one = courtKey(court);
  const two = courtKey(otherCourt);
  if (one === two) return false;
  return groups.some((group) => {
    const keys = new Set(group.map(courtKey));
    return keys.has(one) && keys.has(two);
  });
}

/** The entry a work commitment of one slot shares with the other slot, if any. */
function workClash(slot: ScheduleSlot, other: ScheduleSlot): string | null {
  const work = slot.workEntryId ?? null;
  const otherWork = other.workEntryId ?? null;
  if (work !== null && ((other.entries ?? []).includes(work) || otherWork === work)) return work;
  if (otherWork !== null && (slot.entries ?? []).includes(otherWork)) return otherWork;
  return null;
}

/**
 * What stops these slots from standing beside every other scheduled match of
 * the tournament (rule 2). Each candidate is checked against the others and
 * against the other candidates; an empty answer means the schedule holds.
 */
export function scheduleProblems(
  candidates: readonly ScheduleSlot[],
  others: readonly ScheduleSlot[],
  restMinutes: number,
  constraints: ScheduleConstraints = {},
): ScheduleProblem[] {
  const candidateIds = new Set(candidates.map((slot) => slot.matchId));
  const field = [...others.filter((slot) => !candidateIds.has(slot.matchId)), ...candidates];
  const problems: ScheduleProblem[] = [];
  const rest = restMinutes * MINUTE_MS;
  const groups = constraints.courtGroups ?? [];
  const cap = constraints.maxMatchesPerDay ?? null;
  const dayOf = constraints.dayOf ?? scheduleUtcDayOf;
  for (const slot of candidates) {
    const end = slot.startMs + slot.minutes * MINUTE_MS;
    const work = slot.workEntryId ?? null;
    if (work !== null && (slot.entries ?? []).includes(work)) {
      problems.push({
        kind: 'work_self',
        matchId: slot.matchId,
        otherMatchId: slot.matchId,
        entryId: work,
      });
    }
    if (cap !== null) {
      const day = dayOf(slot.startMs);
      for (const entryId of slot.entries ?? []) {
        const sameDay = field.filter(
          (other) => (other.entries ?? []).includes(entryId) && dayOf(other.startMs) === day,
        );
        if (sameDay.length > cap) {
          const other = sameDay.find((each) => each.matchId !== slot.matchId);
          problems.push({
            kind: 'daily_cap',
            matchId: slot.matchId,
            otherMatchId: other?.matchId ?? slot.matchId,
            entryId,
          });
        }
      }
    }
    for (const other of field) {
      if (other.matchId === slot.matchId) continue;
      const otherEnd = other.startMs + other.minutes * MINUTE_MS;
      const overlap = slot.startMs < otherEnd && other.startMs < end;
      const gap = Math.max(other.startMs - end, slot.startMs - otherEnd);
      for (const userId of slot.players) {
        if (!other.players.includes(userId)) continue;
        if (overlap) {
          problems.push({
            kind: 'player_overlap',
            matchId: slot.matchId,
            otherMatchId: other.matchId,
            userId,
          });
        } else if (gap < rest) {
          problems.push({
            kind: 'player_rest',
            matchId: slot.matchId,
            otherMatchId: other.matchId,
            userId,
          });
        }
      }
      if (overlap) {
        const coaches = slot.coaches ?? [];
        const otherCoaches = other.coaches ?? [];
        const coachClash = [
          ...coaches.filter((id) => otherCoaches.includes(id) || other.players.includes(id)),
          ...slot.players.filter((id) => otherCoaches.includes(id)),
        ];
        for (const userId of new Set(coachClash)) {
          problems.push({
            kind: 'coach_overlap',
            matchId: slot.matchId,
            otherMatchId: other.matchId,
            userId,
          });
        }
        const workEntry = workClash(slot, other);
        if (workEntry !== null) {
          problems.push({
            kind: 'work_conflict',
            matchId: slot.matchId,
            otherMatchId: other.matchId,
            entryId: workEntry,
          });
        }
        if (shareFloor(groups, slot.court, other.court)) {
          problems.push({
            kind: 'floor_overlap',
            matchId: slot.matchId,
            otherMatchId: other.matchId,
          });
        }
      }
      if (
        overlap &&
        slot.court !== null &&
        other.court !== null &&
        courtKey(slot.court) === courtKey(other.court)
      ) {
        problems.push({
          kind: 'court_overlap',
          matchId: slot.matchId,
          otherMatchId: other.matchId,
        });
      }
      const feedsThis = slot.dependsOn.includes(other.matchId) && slot.startMs < otherEnd;
      const thisFeeds = other.dependsOn.includes(slot.matchId) && other.startMs < end;
      if (feedsThis || thisFeeds) {
        problems.push({ kind: 'stage_order', matchId: slot.matchId, otherMatchId: other.matchId });
      }
    }
  }
  return problems;
}

/*
 * ---------------------------------------------------------------------------
 * Standings (TRN-8)
 * ---------------------------------------------------------------------------
 */

/** Why a standing ranks where it does, in one sentence (rule 3). */
export function standingExplanation(standing: Standing): string {
  const { stats } = standing;
  switch (standing.decidedBy) {
    case null:
      return 'The only entry left to place.';
    case 'matches_won':
      return `Placed by matches won (${String(stats.won)}–${String(stats.lost)}).`;
    case 'head_to_head':
      return 'Level on the criteria before; placed by results among the tied entries.';
    case 'game_ratio':
      return `Level on the criteria before; placed by games won and lost (${String(stats.gamesWon)}–${String(stats.gamesLost)}).`;
    case 'point_ratio':
      return `Level on the criteria before; placed by points won and lost (${String(stats.pointsFor)}–${String(stats.pointsAgainst)}).`;
    case 'point_differential': {
      const difference = stats.pointsFor - stats.pointsAgainst;
      return `Level on the criteria before; placed by point difference (${difference > 0 ? '+' : ''}${String(difference)}).`;
    }
    case 'lot':
      return 'Level on every criterion; placed by a seeded draw of lots.';
    case 'match_points':
      return `Placed by match points (2 a win, 1 a played loss): ${String(stats.won)}–${String(stats.lost)}.`;
    case 'head_to_head_match_points':
      return 'Level on the criteria before; placed by match points among the tied entries.';
    case 'head_to_head_game_ratio':
      return 'Level on the criteria before; placed by games won and lost among the tied entries.';
    case 'head_to_head_point_ratio':
      return 'Level on the criteria before; placed by points won and lost among the tied entries.';
    case 'set_points':
      return 'Level on the criteria before; placed by match points by set score (3 a win, 2 and 1 a deciding-set result).';
    case 'head_to_head_point_differential':
      return 'Level on the criteria before; placed by point difference among the tied entries.';
    case 'head_to_head_points_scored':
      return 'Level on the criteria before; placed by points scored among the tied entries.';
    case 'points_scored':
      return `Level on the criteria before; placed by points scored (${String(stats.pointsFor)}).`;
  }
}

/*
 * ---------------------------------------------------------------------------
 * Wire shapes
 * ---------------------------------------------------------------------------
 */

/** One row of the append-only result log, as the two sides and the staff read it. */
export const TournamentMatchResultViewSchema = z
  .object({
    id: IdSchema,
    kind: TournamentResultKindSchema,
    outcome: MatchOutcomeSchema,
    games: z.array(GameScoreSchema),
    winnerSide: MatchSideSchema.nullable(),
    reason: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type TournamentMatchResultView = z.infer<typeof TournamentMatchResultViewSchema>;

export const TournamentMatchEntryRefSchema = z
  .object({ id: IdSchema, displayName: z.string() })
  .strict();
export type TournamentMatchEntryRef = z.infer<typeof TournamentMatchEntryRefSchema>;

/** Who the viewer is to this match, and what they may do now. */
export const TournamentMatchViewerSchema = z
  .object({
    /** The side the viewer plays on, or `null`. */
    side: MatchSideSchema.nullable(),
    /** `organizer`, a staff role, or `null` for a player or nobody. */
    staffRole: z.enum(['organizer', 'director', 'scorer']).nullable(),
    canReport: z.boolean(),
    canConfirm: z.boolean(),
    canDispute: z.boolean(),
    canRule: z.boolean(),
    canCorrect: z.boolean(),
    canSchedule: z.boolean(),
    canCall: z.boolean(),
    canStart: z.boolean(),
  })
  .strict();
export type TournamentMatchViewer = z.infer<typeof TournamentMatchViewerSchema>;

/**
 * `GET /tournaments/:id/matches[/:matchId]` and every scoring write's answer:
 * one match with its court and time, its accepted result, the latest row of
 * its log and what the viewer may do.
 */
export const TournamentMatchDetailViewSchema = z
  .object({
    id: IdSchema,
    tournamentId: IdSchema,
    divisionId: IdSchema,
    divisionName: z.string(),
    stageId: IdSchema,
    stageKind: TournamentStageKindSchema,
    /** TASK-245a (q1375): a double elimination's bracket; omitted for every other stage. */
    bracket: TournamentMatchBracketSchema.optional(),
    pool: z.int().min(0).nullable(),
    round: z.int().min(1),
    slot: z.int().min(0),
    thirdPlace: z.boolean(),
    entryA: TournamentMatchEntryRefSchema.nullable(),
    entryB: TournamentMatchEntryRefSchema.nullable(),
    status: TournamentMatchStatusSchema,
    winnerEntry: IdSchema.nullable(),
    outcome: MatchOutcomeSchema.nullable(),
    games: z.array(GameScoreSchema),
    courtLabel: z.string().nullable(),
    scheduledAt: IsoDateTimeSchema.nullable(),
    /**
     * TASK-246 (q1385): the team assigned to work (referee) this match;
     * **omitted** when none, so an app built before it still parses every match.
     */
    workEntry: TournamentMatchEntryRefSchema.optional(),
    /**
     * TASK-248a (q1420): a rotating-partner game's second player on each side
     * (`entryA`/`entryB` are the first); **omitted** for every other match.
     */
    partners: z
      .object({ a: TournamentMatchEntryRefSchema, b: TournamentMatchEntryRefSchema })
      .strict()
      .optional(),
    scheduleVersion: z.int().min(0),
    /** While `awaiting_confirmation`: when the reported result confirms itself. */
    confirmDueAt: IsoDateTimeSchema.nullable(),
    /** The side whose player reported the pending result; `null` when staff did. */
    reportedBySide: MatchSideSchema.nullable(),
    /** A correction is recorded but waits for a director's ruling (a later match had started). */
    rulingRequired: z.boolean(),
    latestResult: TournamentMatchResultViewSchema.nullable(),
    viewer: TournamentMatchViewerSchema,
  })
  .strict();
export type TournamentMatchDetailView = z.infer<typeof TournamentMatchDetailViewSchema>;

export const TournamentStandingRowViewSchema = z
  .object({
    entryId: IdSchema,
    displayName: z.string(),
    rank: z.int().min(1),
    played: z.int().min(0),
    won: z.int().min(0),
    lost: z.int().min(0),
    gamesWon: z.int().min(0),
    gamesLost: z.int().min(0),
    pointsFor: z.int().min(0),
    pointsAgainst: z.int().min(0),
    decidedBy: TiebreakCriterionSchema.nullable(),
    explanation: z.string(),
  })
  .strict();
export type TournamentStandingRowView = z.infer<typeof TournamentStandingRowViewSchema>;

export const TournamentPoolStandingsViewSchema = z
  .object({
    /** The pool's index, or `null` for a single round robin. */
    pool: z.int().min(0).nullable(),
    /** Every match of the pool is final. */
    complete: z.boolean(),
    rows: z.array(TournamentStandingRowViewSchema),
  })
  .strict();
export type TournamentPoolStandingsView = z.infer<typeof TournamentPoolStandingsViewSchema>;

/** `GET /tournaments/:id/divisions/:divisionId/standings`. */
export const TournamentStandingsViewSchema = z
  .object({
    divisionId: IdSchema,
    tiebreakOrder: z.array(TiebreakCriterionSchema),
    pools: z.array(TournamentPoolStandingsViewSchema),
  })
  .strict();
export type TournamentStandingsView = z.infer<typeof TournamentStandingsViewSchema>;

/** `PUT /tournaments/:id/matches/schedule`: at most this many matches in one call. */
export const TOURNAMENT_SCHEDULE_BATCH_MAX = 200;
/** The longest court label (a court, table or lane name). */
export const TOURNAMENT_COURT_LABEL_MAX = 60;

/**
 * TASK-246 (q1384): a tournament's shared-floor groups — each a list of court
 * labels that share one floor, so no two of them are used at once. Set by the
 * organizer or a director (`PUT /tournaments/:id/court-groups`).
 */
export const TOURNAMENT_COURT_GROUPS_MAX = 20;
export const TournamentCourtGroupsSchema = z
  .array(
    z
      .array(z.string().trim().min(1).max(TOURNAMENT_COURT_LABEL_MAX))
      .min(2)
      .max(20)
      .refine((labels) => new Set(labels.map(courtKey)).size === labels.length, {
        message: 'a court appears once in its group',
      }),
  )
  .max(TOURNAMENT_COURT_GROUPS_MAX);
export type TournamentCourtGroups = z.infer<typeof TournamentCourtGroupsSchema>;

/** `PUT /tournaments/:id/court-groups`'s body and answer. */
export const TournamentCourtGroupsViewSchema = z
  .object({ tournamentId: IdSchema, courtGroups: TournamentCourtGroupsSchema })
  .strict();
export type TournamentCourtGroupsView = z.infer<typeof TournamentCourtGroupsViewSchema>;
