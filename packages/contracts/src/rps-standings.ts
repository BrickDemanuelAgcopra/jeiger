/**
 * Standings, badges and integrity for the RPS game (`RPS-7`; P64 · TASK-064;
 * ADR-072).
 *
 * Feature map §13's last consumer row is "Game history, stats, badges,
 * leaderboard" with "Gamification config, visualization" beside it, §16 files
 * "RPS badges" under the recognition rule engine, and §40 gives the Super Admin
 * a Games section. None of those documents says how a streak is counted, what
 * ranks one player above another, which badge exists or what a "timing
 * anomaly" is — so every one of those is written **here, once, as a pure
 * function** the API's aggregation job, the admin console and both clients all
 * read (the P58 rule for the game's rules and the P63 rule for its projection),
 * with every number it takes coming from a `config` row (PRD §12 q359–q361).
 *
 * Four rules and their reasons:
 *
 * 1. **A player's statistics are recomputed, never incremented.** {@link
 *    statsFromOutcomes} takes every decided game and answers the row; the job
 *    that calls it can run twice, or on a redelivered `rps.result`, and produce
 *    the same numbers. A counter that was bumped per event would be wrong
 *    forever after the first duplicate delivery.
 * 2. **A fallback is neither a win nor a loss.** A game the server could not
 *    finish (`FIFTY_FIFTY`, PDD §9.2) says nothing about either player, so it
 *    is counted on its own and left out of `played`, the win rate and the
 *    streak. A cancelled game is not counted at all.
 * 3. **The ranking is a total order.** Two players with identical figures are
 *    ordered by who reached them first and then by id, so the same rows always
 *    produce the same board and a tie never depends on the database's order.
 * 4. **The detectors say what they saw, not what it means.** A rejected reveal
 *    is a fact in the append-only log (ADR-066 §8); a commit landing under a
 *    threshold after the window opened is a fact too. Whether either is
 *    cheating is Trust & Safety's decision on the case the scan files, which
 *    is why the output is a *report* and never an action.
 */

import { z } from 'zod';

import { BadgeKeySchema } from './badges.js';
import { CountryCodeSchema, EntityIdSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';
import { RpsSeatSchema, RPS_LOSER_PERCENT, RPS_WINNER_PERCENT, type RpsSeat } from './rps.js';
import {
  RpsCycleResultSchema,
  RpsFallbackReasonSchema,
  RpsFinalResultSchema,
  RpsGameStateSchema,
  RpsPlayerSchema,
  RpsScoresSchema,
  type RpsGameState,
  type RpsPhase,
  type RpsPlayer,
  type RpsRenderMode,
  type RpsSkins,
  type RpsViewState,
} from './rps-view-state.js';

/*
 * ---------------------------------------------------------------------------
 * A player's statistics
 * ---------------------------------------------------------------------------
 */

/** How one decided game ended for one of its two players. */
export const RPS_GAME_OUTCOMES = ['win', 'loss', 'fallback'] as const;
export const RpsGameOutcomeSchema = z.enum(RPS_GAME_OUTCOMES);
export type RpsGameOutcome = z.infer<typeof RpsGameOutcomeSchema>;

/**
 * One finished game as the aggregation reads it — the input to
 * {@link statsFromOutcomes}, ordered by `decidedAt` ascending by the caller.
 *
 * `byForfeit` is the game's own `forfeited_by` column: the match was decided
 * because somebody never picked (PDD §9.1), not by a played hand. With a `win`
 * it means the opponent forfeited; with a `loss` it means this player did.
 */
export interface RpsGameOutcomeRecord {
  readonly gameId: string;
  readonly decidedAt: Date;
  readonly outcome: RpsGameOutcome;
  readonly byForfeit: boolean;
}

/** The row `rps_player_stats` holds and `GET /games/me/stats` answers. */
export const RpsPlayerStatsSchema = z
  .object({
    userId: IdSchema,
    /** Decided games — wins plus losses. Fallbacks and cancellations are not played. */
    played: z.int().nonnegative(),
    wins: z.int().nonnegative(),
    losses: z.int().nonnegative(),
    /** Games this player lost by never picking. */
    forfeitsGiven: z.int().nonnegative(),
    /** Games this player won because the opponent never picked. */
    forfeitsTaken: z.int().nonnegative(),
    /** Games the server could not finish and split evenly (PDD §9.2). */
    fallbacks: z.int().nonnegative(),
    /** Consecutive wins ending at the most recent decided game; 0 after a loss. */
    currentStreak: z.int().nonnegative(),
    bestStreak: z.int().nonnegative(),
    lastPlayedAt: IsoDateTimeSchema.nullable(),
    computedAt: IsoDateTimeSchema,
  })
  .strict();
export type RpsPlayerStats = z.infer<typeof RpsPlayerStatsSchema>;

/** Every figure in {@link RpsPlayerStatsSchema}, from a player's decided games (rule 1). */
export function statsFromOutcomes(
  userId: string,
  outcomes: readonly RpsGameOutcomeRecord[],
  computedAt: Date,
): RpsPlayerStats {
  const ordered = outcomes.toSorted(
    (a, b) => a.decidedAt.getTime() - b.decidedAt.getTime() || a.gameId.localeCompare(b.gameId),
  );

  let wins = 0;
  let losses = 0;
  let forfeitsGiven = 0;
  let forfeitsTaken = 0;
  let fallbacks = 0;
  let currentStreak = 0;
  let bestStreak = 0;
  let lastPlayedAt: Date | null = null;

  for (const game of ordered) {
    if (game.outcome === 'fallback') {
      fallbacks += 1;
      continue;
    }
    lastPlayedAt = game.decidedAt;
    if (game.outcome === 'win') {
      wins += 1;
      if (game.byForfeit) forfeitsTaken += 1;
      currentStreak += 1;
      bestStreak = Math.max(bestStreak, currentStreak);
    } else {
      losses += 1;
      if (game.byForfeit) forfeitsGiven += 1;
      currentStreak = 0;
    }
  }

  return {
    userId,
    played: wins + losses,
    wins,
    losses,
    forfeitsGiven,
    forfeitsTaken,
    fallbacks,
    currentStreak,
    bestStreak,
    lastPlayedAt: lastPlayedAt?.toISOString() ?? null,
    computedAt: computedAt.toISOString(),
  };
}

/*
 * ---------------------------------------------------------------------------
 * Leaderboards
 * ---------------------------------------------------------------------------
 */

/**
 * The two boards §13 asks for by name ("weekly/all-time"). A weekly board is
 * the ISO week in UTC — the engine has no viewer to take a zone from, and a
 * week that rolled over at a different instant per region would be two boards
 * pretending to be one (PRD §12 q359).
 */
export const LEADERBOARD_PERIODS = ['weekly', 'all_time'] as const;
export const LeaderboardPeriodSchema = z.enum(LEADERBOARD_PERIODS);
export type LeaderboardPeriod = z.infer<typeof LeaderboardPeriodSchema>;

/** The all-time board's one period key. */
export const ALL_TIME_PERIOD_KEY = 'all';

/** Monday 00:00 UTC of the ISO week containing `at`. */
export function isoWeekStart(at: Date): Date {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  // ISO weeks start on Monday; `getUTCDay()` is 0 for Sunday.
  const offset = (day.getUTCDay() + 6) % 7;
  day.setUTCDate(day.getUTCDate() - offset);
  return day;
}

/** `YYYY-Www`, the ISO 8601 week of `at` in UTC — the weekly board's period key. */
export function isoWeekKey(at: Date): string {
  const monday = isoWeekStart(at);
  // The ISO year is the year of that week's Thursday.
  const thursday = new Date(monday);
  thursday.setUTCDate(monday.getUTCDate() + 3);
  const isoYear = thursday.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(isoYear, 0, 4));
  const firstMonday = isoWeekStart(firstThursday);
  const week = Math.round((monday.getTime() - firstMonday.getTime()) / (7 * 86_400_000)) + 1;
  return `${isoYear}-W${String(week).padStart(2, '0')}`;
}

/** The period key a board is written under. */
export function leaderboardPeriodKey(period: LeaderboardPeriod, at: Date): string {
  return period === 'weekly' ? isoWeekKey(at) : ALL_TIME_PERIOD_KEY;
}

/** The games a period counts: `[start, end)`, or `null` bounds for all time. */
export function leaderboardWindow(
  period: LeaderboardPeriod,
  at: Date,
): { readonly start: Date | null; readonly end: Date | null } {
  if (period === 'all_time') return { start: null, end: null };
  const start = isoWeekStart(at);
  const end = new Date(start);
  end.setUTCDate(start.getUTCDate() + 7);
  return { start, end };
}

/** `rps.leaderboard` — how long a board is and who qualifies for it. */
export const LeaderboardRuleSchema = z
  .object({
    /** Ranks published per board. */
    size: z.int().min(1).max(1000),
    /** Decided games a player needs before appearing at all. */
    minGames: z.int().min(1),
  })
  .strict();
export type LeaderboardRule = z.infer<typeof LeaderboardRuleSchema>;

/** What {@link rankStandings} needs to know about one eligible player. */
export interface StandingInput {
  readonly userId: string;
  readonly wins: number;
  readonly losses: number;
  readonly forfeitsGiven: number;
  /** When the player's last decided game ended; `null` means never (and never ranks). */
  readonly lastPlayedAt: Date | null;
}

export interface RankedStanding extends StandingInput {
  readonly rank: number;
  readonly played: number;
  /** Wins over played, in `[0, 1]`. */
  readonly winRate: number;
}

/**
 * The board, from every eligible player's figures (rule 3).
 *
 * Wins first — the figure §13 puts on a leaderboard — then the win rate, then
 * fewer forfeits given (a player who shows up outranks one who does not at the
 * same score), then who got there first, then id. Players under `minGames` and
 * players who never played are left out; the top `size` are numbered from 1.
 */
export function rankStandings(
  rows: readonly StandingInput[],
  rule: LeaderboardRule,
): RankedStanding[] {
  const eligible = rows
    .filter((row) => row.lastPlayedAt !== null && row.wins + row.losses >= rule.minGames)
    .map((row): Omit<RankedStanding, 'rank'> => {
      const played = row.wins + row.losses;
      return {
        userId: row.userId,
        wins: row.wins,
        losses: row.losses,
        forfeitsGiven: row.forfeitsGiven,
        lastPlayedAt: row.lastPlayedAt,
        played,
        winRate: played === 0 ? 0 : row.wins / played,
      };
    });

  eligible.sort(
    (a, b) =>
      b.wins - a.wins ||
      b.winRate - a.winRate ||
      a.forfeitsGiven - b.forfeitsGiven ||
      (a.lastPlayedAt as Date).getTime() - (b.lastPlayedAt as Date).getTime() ||
      a.userId.localeCompare(b.userId),
  );

  return eligible.slice(0, rule.size).map((row, index): RankedStanding => ({
    rank: index + 1,
    userId: row.userId,
    wins: row.wins,
    losses: row.losses,
    forfeitsGiven: row.forfeitsGiven,
    lastPlayedAt: row.lastPlayedAt,
    played: row.played,
    winRate: row.winRate,
  }));
}

/*
 * ---------------------------------------------------------------------------
 * Badges
 * ---------------------------------------------------------------------------
 */

/** The three RPS keys in `BADGES`, all `awardedBy: 'earned'` (PRD §12 q360). */
export const RPS_BADGE_KEYS = ['rps_first_win', 'rps_hot_streak', 'rps_veteran'] as const;
export type RpsBadgeKey = (typeof RPS_BADGE_KEYS)[number];

/** `rps.badge_thresholds` — the two numbers the badge rules take. */
export const RpsBadgeThresholdsSchema = z
  .object({
    /** Consecutive wins that earn `rps_hot_streak`. */
    hotStreakWins: z.int().min(2),
    /** Decided games that earn `rps_veteran`. */
    veteranGames: z.int().min(1),
  })
  .strict();
export type RpsBadgeThresholds = z.infer<typeof RpsBadgeThresholdsSchema>;

/**
 * Which RPS badges a player's figures earn.
 *
 * Every key is answered, `true` or `false`, because the engine sets both
 * directions: a threshold an administrator lowers grants, and one they raise
 * revokes — unless an administrator decided that badge by hand, which the
 * `EARNED_BADGES` port already refuses to override.
 */
export function rpsBadgesEarned(
  stats: Pick<RpsPlayerStats, 'wins' | 'bestStreak' | 'played'>,
  thresholds: RpsBadgeThresholds,
): Readonly<Record<RpsBadgeKey, boolean>> {
  return {
    rps_first_win: stats.wins >= 1,
    rps_hot_streak: stats.bestStreak >= thresholds.hotStreakWins,
    rps_veteran: stats.played >= thresholds.veteranGames,
  };
}

/*
 * ---------------------------------------------------------------------------
 * Integrity — the cheat detectors
 * ---------------------------------------------------------------------------
 */

/**
 * The two signals the scan reports (PRD §12 q361).
 *
 * `mismatched_reveal`: a reveal whose `sha256(pick‖nonce)` did not match the
 * commit — the `reveal_rejected` entry the log exists to hold. `timing_anomaly`:
 * commits landing faster after a window opened than a person reading the arena
 * could manage, in enough cycles of one game to be a pattern rather than luck.
 */
export const RPS_CHEAT_KINDS = ['mismatched_reveal', 'timing_anomaly'] as const;
export const RpsCheatKindSchema = z.enum(RPS_CHEAT_KINDS);
export type RpsCheatKind = z.infer<typeof RpsCheatKindSchema>;

/** `rps.cheat_rules` — the two thresholds the timing detector takes. */
export const RpsCheatRulesSchema = z
  .object({
    /** A commit under this many milliseconds after `cycle_opened` is "fast". */
    minCommitMs: z.int().min(0),
    /** Fast commits in this many cycles of one game make a `timing_anomaly`. */
    minFastCycles: z.int().min(1),
  })
  .strict();
export type RpsCheatRules = z.infer<typeof RpsCheatRulesSchema>;

/** The columns of one `rps_game_log` entry the detectors read. */
export interface RpsLogLine {
  readonly kind: string;
  readonly cycleNo: number | null;
  readonly seat: RpsSeat | null;
  readonly actorId: string | null;
  readonly loggedAt: Date | null;
}

export interface RpsCheatFinding {
  readonly seat: RpsSeat;
  readonly actorId: string | null;
  readonly kind: RpsCheatKind;
  /** One sentence for the case's evidence and the feed; numbers, not judgement. */
  readonly detail: string;
}

/** The findings for one game, from its log in order (rule 4). Pure. */
export function detectCheats(
  lines: readonly RpsLogLine[],
  rules: RpsCheatRules,
): RpsCheatFinding[] {
  const findings: RpsCheatFinding[] = [];
  const rejected = new Map<RpsSeat, { count: number; actorId: string | null }>();
  const opened = new Map<number, Date>();
  const fastCycles = new Map<RpsSeat, { cycles: Set<number>; actorId: string | null }>();
  const seenCommit = new Set<string>();

  for (const line of lines) {
    if (line.kind === 'cycle_opened' && line.cycleNo !== null && line.loggedAt !== null) {
      opened.set(line.cycleNo, line.loggedAt);
      continue;
    }
    if (line.seat === null) continue;

    if (line.kind === 'reveal_rejected') {
      const entry = rejected.get(line.seat) ?? { count: 0, actorId: line.actorId };
      rejected.set(line.seat, { count: entry.count + 1, actorId: entry.actorId ?? line.actorId });
      continue;
    }

    if (line.kind === 'commit' && line.cycleNo !== null && line.loggedAt !== null) {
      // Only the first commit of a seat in a cycle: a refused duplicate is not a move.
      const key = `${line.seat}:${line.cycleNo}`;
      if (seenCommit.has(key)) continue;
      seenCommit.add(key);
      const openedAt = opened.get(line.cycleNo);
      if (openedAt === undefined) continue;
      if (line.loggedAt.getTime() - openedAt.getTime() < rules.minCommitMs) {
        const entry = fastCycles.get(line.seat) ?? { cycles: new Set(), actorId: line.actorId };
        entry.cycles.add(line.cycleNo);
        fastCycles.set(line.seat, entry);
      }
    }
  }

  for (const [seat, entry] of rejected) {
    findings.push({
      seat,
      actorId: entry.actorId,
      kind: 'mismatched_reveal',
      detail: `${entry.count} reveal${entry.count === 1 ? '' : 's'} did not match the commit.`,
    });
  }
  for (const [seat, entry] of fastCycles) {
    if (entry.cycles.size < rules.minFastCycles) continue;
    findings.push({
      seat,
      actorId: entry.actorId,
      kind: 'timing_anomaly',
      detail: `Committed under ${rules.minCommitMs} ms after the window opened in ${entry.cycles.size} cycle${entry.cycles.size === 1 ? '' : 's'}.`,
    });
  }

  return findings.toSorted((a, b) => a.seat.localeCompare(b.seat) || a.kind.localeCompare(b.kind));
}

/*
 * ---------------------------------------------------------------------------
 * Wire shapes — what the routes answer
 * ---------------------------------------------------------------------------
 */

/**
 * One finished game in `GET /games/history`, from the caller's side.
 *
 * Deliberately the arena's own vocabulary — `cycles` are `RpsCycleResult`s and
 * `finalResult` is the same shape the result sheet took — so
 * {@link historyEntryToViewState} is a copy, not a translation, and the
 * `RpsHistoryRow` both design systems already ship needs no second shape.
 */
export const RpsHistoryEntrySchema = z
  .object({
    gameId: EntityIdSchema,
    eventId: EntityIdSchema,
    eventTitle: z.string().min(1).max(200),
    state: RpsGameStateSchema,
    seat: RpsSeatSchema,
    bestOf: z.int().positive(),
    scores: RpsScoresSchema,
    opponent: RpsPlayerSchema,
    cycles: z.array(RpsCycleResultSchema).max(64).readonly(),
    finalResult: RpsFinalResultSchema.optional(),
    fallbackReason: RpsFallbackReasonSchema.optional(),
    /** When the game ended; `null` for a cancelled game that never started. */
    decidedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type RpsHistoryEntry = z.infer<typeof RpsHistoryEntrySchema>;

export const RpsHistoryPageSchema = z
  .object({
    items: z.array(RpsHistoryEntrySchema),
    nextCursor: z.string().nullable(),
    hasMore: z.boolean(),
  })
  .strict();
export type RpsHistoryPage = z.infer<typeof RpsHistoryPageSchema>;

/** The phase a finished game's history row is drawn in. */
export function historyPhaseOf(state: RpsGameState): RpsPhase {
  switch (state) {
    case 'Finished':
      return 'match_result';
    case 'Fallback':
      return 'fallback';
    case 'Cancelled':
      return 'cancelled';
    case 'Created':
      return 'waiting';
    default:
      return 'commit';
  }
}

export interface HistoryPresentation {
  readonly me: RpsPlayer;
  readonly renderMode?: RpsRenderMode;
  readonly skins?: RpsSkins;
}

/** The `RpsViewState` a history row renders — no clock, no commit, no room. */
export function historyEntryToViewState(
  entry: RpsHistoryEntry,
  presentation: HistoryPresentation,
): RpsViewState {
  const lastCycle = entry.cycles.at(-1);
  return {
    gameId: entry.gameId,
    eventId: entry.eventId,
    eventTitle: entry.eventTitle,
    phase: historyPhaseOf(entry.state),
    cycleNo: lastCycle?.cycleNo ?? 0,
    bestOf: entry.bestOf,
    closesAt: null,
    scores: entry.scores,
    myCommit: 'none',
    opponentConnected: false,
    opponentCommitted: false,
    me: presentation.me,
    opponent: entry.opponent,
    ...(lastCycle === undefined ? {} : { lastCycleResult: lastCycle }),
    cycles: entry.cycles,
    ...(entry.finalResult === undefined ? {} : { finalResult: entry.finalResult }),
    ...(entry.fallbackReason === undefined ? {} : { fallbackReason: entry.fallbackReason }),
    renderMode: presentation.renderMode ?? '2d',
    skins: presentation.skins ?? { arena: 'default' },
  };
}

/** `finalResult` for a decided game, from the seat that won. */
export function finalResultFor(
  seat: RpsSeat,
  winner: RpsSeat | null,
): RpsHistoryEntry['finalResult'] {
  if (winner === null) return undefined;
  const won = winner === seat;
  return {
    outcome: won ? 'win' : 'loss',
    myPercent: won ? RPS_WINNER_PERCENT : RPS_LOSER_PERCENT,
    opponentPercent: won ? RPS_LOSER_PERCENT : RPS_WINNER_PERCENT,
  };
}

export const RpsLeaderboardEntrySchema = z
  .object({
    rank: z.int().positive(),
    userId: IdSchema,
    displayName: z.string().min(1).max(120),
    wins: z.int().nonnegative(),
    played: z.int().nonnegative(),
    /** Percent, integer — the figure a row shows. */
    winRatePct: z.int().min(0).max(100),
  })
  .strict();
export type RpsLeaderboardEntry = z.infer<typeof RpsLeaderboardEntrySchema>;

/** `GET /games/leaderboard`. */
export const RpsLeaderboardSchema = z
  .object({
    period: LeaderboardPeriodSchema,
    periodKey: z.string().min(1),
    /** ISO country, or `null` for the global board. */
    region: CountryCodeSchema.nullable(),
    /** When the board was last built; `null` when it never has been. */
    computedAt: IsoDateTimeSchema.nullable(),
    entries: z.array(RpsLeaderboardEntrySchema).readonly(),
    viewer: z
      .object({
        /** The caller's rank on this board, or `null` when unranked or hidden. */
        rank: z.int().positive().nullable(),
        /** True when the caller has opted out (or a contributor hides them). */
        hidden: z.boolean(),
        /** The caller's own regional board, when their home location names one. */
        region: CountryCodeSchema.nullable(),
      })
      .strict(),
  })
  .strict();
export type RpsLeaderboard = z.infer<typeof RpsLeaderboardSchema>;

/** One row of §40's Games ▸ Cheat Reports, and the feed the scan writes. */
export const RpsCheatReportSchema = z
  .object({
    id: IdSchema,
    gameId: IdSchema,
    userId: IdSchema,
    kind: RpsCheatKindSchema,
    detail: z.string().min(1).max(500),
    /** The Trust & Safety case the finding was filed to; `null` when filing failed. */
    caseId: IdSchema.nullable(),
    detectedAt: IsoDateTimeSchema,
  })
  .strict();
export type RpsCheatReport = z.infer<typeof RpsCheatReportSchema>;

/** One live game in §40's Games ▸ RPS Rooms. */
export const AdminRpsRoomSchema = z
  .object({
    gameId: IdSchema,
    eventId: IdSchema,
    state: RpsGameStateSchema,
    bestOf: z.int().positive(),
    currentCycle: z.int().nonnegative(),
    score: z
      .object({ challenger: z.int().nonnegative(), challengee: z.int().nonnegative() })
      .strict(),
    /** The open cycle's deadline, when one is open. */
    cycleClosesAt: IsoDateTimeSchema.nullable(),
    roomId: z.string().nullable(),
    startedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminRpsRoom = z.infer<typeof AdminRpsRoomSchema>;

export const AdminRpsRoomsSchema = z
  .object({
    /** The game server's last heartbeat (`rps:heartbeat`); `null` when never seen. */
    heartbeatAt: IsoDateTimeSchema.nullable(),
    items: z.array(AdminRpsRoomSchema),
    total: z.int().nonnegative(),
  })
  .strict();
export type AdminRpsRooms = z.infer<typeof AdminRpsRoomsSchema>;

/** One ended game in §40's Games ▸ Results & Forfeits. */
export const AdminRpsResultSchema = z
  .object({
    gameId: IdSchema,
    eventId: IdSchema,
    state: RpsGameStateSchema,
    challengerId: IdSchema,
    challengeeId: IdSchema,
    winnerId: IdSchema.nullable(),
    forfeitedBy: IdSchema.nullable(),
    fallbackReason: RpsFallbackReasonSchema.nullable(),
    score: z
      .object({ challenger: z.int().nonnegative(), challengee: z.int().nonnegative() })
      .strict(),
    cyclesPlayed: z.int().nonnegative(),
    decidedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type AdminRpsResult = z.infer<typeof AdminRpsResultSchema>;

/** The results screen's one filter — §40's "Results & Forfeits" as presets. */
export const ADMIN_RPS_RESULT_FILTERS = [
  'all',
  'decided',
  'forfeits',
  'fallbacks',
  'cancelled',
] as const;
export const AdminRpsResultFilterSchema = z.enum(ADMIN_RPS_RESULT_FILTERS);
export type AdminRpsResultFilter = z.infer<typeof AdminRpsResultFilterSchema>;

/** One board as the admin console reads it, with ids beside the names. */
export const AdminRpsLeaderboardSchema = RpsLeaderboardSchema.omit({ viewer: true }).extend({
  /** Players the build left out because they are hidden — a count, never who. */
  hiddenCount: z.int().nonnegative(),
});
export type AdminRpsLeaderboard = z.infer<typeof AdminRpsLeaderboardSchema>;

/** Keeps `RPS_BADGE_KEYS` a subset of the catalogue at type level. */
export const RpsBadgeKeySchema = BadgeKeySchema.extract(RPS_BADGE_KEYS);
