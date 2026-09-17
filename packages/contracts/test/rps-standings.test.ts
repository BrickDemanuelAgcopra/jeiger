/**
 * `rps-standings.ts` — `RPS-7`'s pure rules (P64 · TASK-064).
 *
 * Property-based where the rule is arithmetic over any input — a statistics
 * row is derived from any sequence of outcomes, a board from any set of rows —
 * and example-based where the rule is a specific boundary (an ISO week, a
 * detector's threshold). `fast-check` is a devDependency of this package since
 * P64; the earlier hand-rolled sweeps (`fees.test.ts`) stay as they are.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  BADGE_KEYS,
  RpsViewStateSchema,
  detectCheats,
  historyEntryToViewState,
  isoWeekKey,
  isoWeekStart,
  leaderboardPeriodKey,
  leaderboardWindow,
  rankStandings,
  rpsBadgesEarned,
  statsFromOutcomes,
  RPS_BADGE_KEYS,
  type RpsGameOutcomeRecord,
  type RpsHistoryEntry,
  type RpsLogLine,
  type StandingInput,
} from '../src/index.js';

const NOW = new Date('2026-09-17T12:00:00.000Z');
const USER = '11111111-1111-4111-8111-111111111111';
const onDay = (day: number) => new Date(Date.UTC(2026, 8, day));
const atHour = (hour: number) => new Date(Date.UTC(2026, 8, 17, hour));
const t = (ms: number) => new Date(NOW.getTime() + ms);
const line = (partial: Partial<RpsLogLine> & { kind: string }): RpsLogLine => ({
  cycleNo: null,
  seat: null,
  actorId: null,
  loggedAt: null,
  ...partial,
});

const outcomeArb = fc.record({
  gameId: fc.uuid(),
  decidedAt: fc.date({ min: new Date('2026-01-01T00:00:00.000Z'), max: NOW, noInvalidDate: true }),
  outcome: fc.constantFrom('win', 'loss', 'fallback' as const),
  byForfeit: fc.boolean(),
}) as fc.Arbitrary<RpsGameOutcomeRecord>;

describe('statsFromOutcomes', () => {
  it('is a recomputation: the same outcomes in any order give the same row', () => {
    fc.assert(
      fc.property(fc.array(outcomeArb, { maxLength: 40 }), (outcomes) => {
        const a = statsFromOutcomes(USER, outcomes, NOW);
        const b = statsFromOutcomes(USER, outcomes.toReversed(), NOW);
        expect(a).toStrictEqual(b);
      }),
    );
  });

  it('keeps its own arithmetic: played = wins + losses, streaks bounded, fallbacks apart', () => {
    fc.assert(
      fc.property(fc.array(outcomeArb, { maxLength: 40 }), (outcomes) => {
        const stats = statsFromOutcomes(USER, outcomes, NOW);
        expect(stats.played).toBe(stats.wins + stats.losses);
        expect(stats.currentStreak).toBeLessThanOrEqual(stats.bestStreak);
        expect(stats.bestStreak).toBeLessThanOrEqual(stats.wins);
        expect(stats.forfeitsGiven).toBeLessThanOrEqual(stats.losses);
        expect(stats.forfeitsTaken).toBeLessThanOrEqual(stats.wins);
        expect(stats.fallbacks).toBe(outcomes.filter((o) => o.outcome === 'fallback').length);
        expect(stats.played + stats.fallbacks).toBe(outcomes.length);
      }),
    );
  });

  it('counts a streak in decided order and resets it on a loss', () => {
    const stats = statsFromOutcomes(
      USER,
      [
        { gameId: 'a', decidedAt: onDay(1), outcome: 'win', byForfeit: false },
        { gameId: 'b', decidedAt: onDay(2), outcome: 'win', byForfeit: true },
        { gameId: 'c', decidedAt: onDay(3), outcome: 'fallback', byForfeit: false },
        { gameId: 'd', decidedAt: onDay(4), outcome: 'loss', byForfeit: true },
        { gameId: 'e', decidedAt: onDay(5), outcome: 'win', byForfeit: false },
      ],
      NOW,
    );
    expect(stats).toMatchObject({
      played: 4,
      wins: 3,
      losses: 1,
      forfeitsGiven: 1,
      forfeitsTaken: 1,
      fallbacks: 1,
      currentStreak: 1,
      bestStreak: 2,
      lastPlayedAt: onDay(5).toISOString(),
    });
  });

  it('answers an empty row for a player with no decided game', () => {
    expect(statsFromOutcomes(USER, [], NOW)).toMatchObject({
      played: 0,
      currentStreak: 0,
      bestStreak: 0,
      lastPlayedAt: null,
      computedAt: NOW.toISOString(),
    });
  });
});

const standingArb = fc.record({
  userId: fc.uuid(),
  wins: fc.nat({ max: 30 }),
  losses: fc.nat({ max: 30 }),
  forfeitsGiven: fc.nat({ max: 5 }),
  lastPlayedAt: fc.option(fc.date({ min: new Date(0), max: NOW, noInvalidDate: true }), {
    nil: null,
  }),
}) as fc.Arbitrary<StandingInput>;

describe('rankStandings', () => {
  it('is a permutation of the eligible rows, numbered from 1, capped at size', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(standingArb, { selector: (row) => row.userId, maxLength: 60 }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 5 }),
        (rows, size, minGames) => {
          const ranked = rankStandings(rows, { size, minGames });
          const eligible = rows.filter(
            (row) => row.lastPlayedAt !== null && row.wins + row.losses >= minGames,
          );
          expect(ranked.length).toBe(Math.min(size, eligible.length));
          expect(ranked.map((row) => row.rank)).toEqual(ranked.map((_, index) => index + 1));
          const ids = new Set(eligible.map((row) => row.userId));
          for (const row of ranked) expect(ids.has(row.userId)).toBe(true);
          expect(new Set(ranked.map((row) => row.userId)).size).toBe(ranked.length);
        },
      ),
    );
  });

  it('is a total order: the same rows in any order give the same board', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(standingArb, { selector: (row) => row.userId, maxLength: 40 }),
        (rows) => {
          const rule = { size: 100, minGames: 1 };
          expect(rankStandings(rows, rule)).toStrictEqual(rankStandings(rows.toReversed(), rule));
        },
      ),
    );
  });

  it('never ranks a row above one with more wins', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(standingArb, { selector: (row) => row.userId, maxLength: 40 }),
        (rows) => {
          const ranked = rankStandings(rows, { size: 100, minGames: 1 });
          for (let index = 1; index < ranked.length; index += 1) {
            expect(ranked[index - 1]!.wins).toBeGreaterThanOrEqual(ranked[index]!.wins);
          }
        },
      ),
    );
  });

  it('breaks a tie on win rate, then fewer forfeits, then who got there first', () => {
    const board = rankStandings(
      [
        { userId: 'late', wins: 3, losses: 0, forfeitsGiven: 0, lastPlayedAt: atHour(12) },
        { userId: 'forfeiter', wins: 3, losses: 0, forfeitsGiven: 1, lastPlayedAt: atHour(9) },
        { userId: 'early', wins: 3, losses: 0, forfeitsGiven: 0, lastPlayedAt: atHour(10) },
        { userId: 'worse-rate', wins: 3, losses: 2, forfeitsGiven: 0, lastPlayedAt: atHour(8) },
      ],
      { size: 10, minGames: 1 },
    );
    expect(board.map((row) => row.userId)).toEqual(['early', 'late', 'forfeiter', 'worse-rate']);
  });
});

describe('periods', () => {
  it('starts an ISO week on Monday 00:00 UTC and names it by the Thursday’s year', () => {
    expect(isoWeekStart(new Date('2026-09-17T23:59:59.000Z')).toISOString()).toBe(
      '2026-09-14T00:00:00.000Z',
    );
    expect(isoWeekKey(new Date('2026-09-17T12:00:00.000Z'))).toBe('2026-W38');
    // 2027-01-01 is a Friday; its ISO week is 2026-W53.
    expect(isoWeekKey(new Date('2027-01-01T00:00:00.000Z'))).toBe('2026-W53');
    // 2024-12-30 is a Monday; its ISO week is 2025-W01.
    expect(isoWeekKey(new Date('2024-12-30T00:00:00.000Z'))).toBe('2025-W01');
  });

  it('bounds a weekly window to [Monday, next Monday) and an all-time one to nothing', () => {
    const weekly = leaderboardWindow('weekly', NOW);
    expect(weekly.start?.toISOString()).toBe('2026-09-14T00:00:00.000Z');
    expect(weekly.end?.toISOString()).toBe('2026-09-21T00:00:00.000Z');
    expect(leaderboardWindow('all_time', NOW)).toStrictEqual({ start: null, end: null });
    expect(leaderboardPeriodKey('all_time', NOW)).toBe('all');
    expect(leaderboardPeriodKey('weekly', NOW)).toBe('2026-W38');
  });
});

describe('rpsBadgesEarned', () => {
  it('names only catalogued keys and answers every one of them', () => {
    const earned = rpsBadgesEarned(
      { wins: 0, bestStreak: 0, played: 0 },
      { hotStreakWins: 3, veteranGames: 10 },
    );
    expect(Object.keys(earned).toSorted()).toEqual([...RPS_BADGE_KEYS].toSorted());
    for (const key of RPS_BADGE_KEYS) expect(BADGE_KEYS).toContain(key);
  });

  it('is monotone in the figures: more wins, a longer streak or more games never lose a badge', () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 50 }),
        fc.nat({ max: 50 }),
        fc.nat({ max: 50 }),
        fc.nat({ max: 10 }),
        (wins, streak, played, more) => {
          const thresholds = { hotStreakWins: 3, veteranGames: 10 };
          const before = rpsBadgesEarned({ wins, bestStreak: streak, played }, thresholds);
          const after = rpsBadgesEarned(
            { wins: wins + more, bestStreak: streak + more, played: played + more },
            thresholds,
          );
          for (const key of RPS_BADGE_KEYS) {
            if (before[key]) expect(after[key]).toBe(true);
          }
        },
      ),
    );
  });

  it('reads the thresholds rather than holding them', () => {
    const stats = { wins: 4, bestStreak: 4, played: 6 };
    expect(rpsBadgesEarned(stats, { hotStreakWins: 5, veteranGames: 5 })).toStrictEqual({
      rps_first_win: true,
      rps_hot_streak: false,
      rps_veteran: true,
    });
    expect(rpsBadgesEarned(stats, { hotStreakWins: 4, veteranGames: 7 })).toStrictEqual({
      rps_first_win: true,
      rps_hot_streak: true,
      rps_veteran: false,
    });
  });
});

describe('detectCheats', () => {
  const rules = { minCommitMs: 500, minFastCycles: 2 };

  it('reports a rejected reveal per seat, with the count', () => {
    const findings = detectCheats(
      [
        line({ kind: 'cycle_opened', cycleNo: 1, loggedAt: t(0) }),
        line({
          kind: 'reveal_rejected',
          cycleNo: 1,
          seat: 'challengee',
          actorId: 'b',
          loggedAt: t(9_000),
        }),
        line({
          kind: 'reveal_rejected',
          cycleNo: 1,
          seat: 'challengee',
          actorId: 'b',
          loggedAt: t(9_500),
        }),
        line({ kind: 'reveal', cycleNo: 1, seat: 'challenger', actorId: 'a', loggedAt: t(10_000) }),
      ],
      rules,
    );
    expect(findings).toStrictEqual([
      {
        seat: 'challengee',
        actorId: 'b',
        kind: 'mismatched_reveal',
        detail: '2 reveals did not match the commit.',
      },
    ]);
  });

  it('reports fast commits only once they repeat across minFastCycles cycles', () => {
    const fast = (cycle: number, base: number) => [
      line({ kind: 'cycle_opened', cycleNo: cycle, loggedAt: t(base) }),
      line({
        kind: 'commit',
        cycleNo: cycle,
        seat: 'challenger',
        actorId: 'a',
        loggedAt: t(base + 120),
      }),
      line({
        kind: 'commit',
        cycleNo: cycle,
        seat: 'challengee',
        actorId: 'b',
        loggedAt: t(base + 8_000),
      }),
    ];
    expect(detectCheats(fast(1, 0), rules)).toEqual([]);
    const findings = detectCheats([...fast(1, 0), ...fast(2, 60_000)], rules);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ seat: 'challenger', actorId: 'a', kind: 'timing_anomaly' });
    expect(findings[0]?.detail).toContain('2 cycles');
  });

  it('ignores a commit before the cycle it names opened, and a seat’s second commit', () => {
    const findings = detectCheats(
      [
        line({ kind: 'commit', cycleNo: 1, seat: 'challenger', actorId: 'a', loggedAt: t(10) }),
        line({ kind: 'cycle_opened', cycleNo: 2, loggedAt: t(1_000) }),
        line({ kind: 'commit', cycleNo: 2, seat: 'challenger', actorId: 'a', loggedAt: t(9_000) }),
        line({ kind: 'commit', cycleNo: 2, seat: 'challenger', actorId: 'a', loggedAt: t(9_001) }),
        line({ kind: 'cycle_opened', cycleNo: 3, loggedAt: t(20_000) }),
        line({ kind: 'commit', cycleNo: 3, seat: 'challenger', actorId: 'a', loggedAt: t(20_010) }),
      ],
      rules,
    );
    expect(findings).toEqual([]);
  });

  it('answers nothing for an empty or wholly malformed log', () => {
    expect(detectCheats([], rules)).toEqual([]);
    expect(
      detectCheats([line({ kind: 'commit' }), line({ kind: 'reveal_rejected' })], rules),
    ).toEqual([]);
  });
});

describe('historyEntryToViewState', () => {
  const entry: RpsHistoryEntry = {
    gameId: '9a111111-0000-4000-8000-000000000001',
    eventId: '9a222222-0000-4000-8000-000000000001',
    eventTitle: 'Ramen night',
    state: 'Finished',
    seat: 'challengee',
    bestOf: 3,
    scores: { me: 2, opponent: 1 },
    opponent: { name: 'Ravi' },
    cycles: [
      { cycleNo: 1, myPick: 'rock', opponentPick: 'scissors', outcome: 'win', reason: 'played' },
      { cycleNo: 2, myPick: 'paper', opponentPick: 'scissors', outcome: 'loss', reason: 'played' },
      { cycleNo: 3, myPick: 'rock', opponentPick: null, outcome: 'win', reason: 'forfeit' },
    ],
    finalResult: { outcome: 'win', myPercent: 0, opponentPercent: 100 },
    decidedAt: '2026-09-17T10:00:00.000Z',
  };

  it('is a view state the arena components parse, in a terminal phase with no clock', () => {
    const state = RpsViewStateSchema.parse(historyEntryToViewState(entry, { me: { name: 'Me' } }));
    expect(state).toMatchObject({
      phase: 'match_result',
      cycleNo: 3,
      closesAt: null,
      myCommit: 'none',
      scores: { me: 2, opponent: 1 },
      finalResult: { outcome: 'win' },
      lastCycleResult: { cycleNo: 3 },
      renderMode: '2d',
    });
  });

  it('maps a fallback and a cancellation to their own phases', () => {
    const fallback = historyEntryToViewState(
      { ...entry, state: 'Fallback', finalResult: undefined, fallbackReason: 'server_outage' },
      { me: { name: 'Me' } },
    );
    expect(fallback.phase).toBe('fallback');
    expect(fallback.fallbackReason).toBe('server_outage');
    expect(fallback.finalResult).toBeUndefined();
    const cancelled = historyEntryToViewState(
      { ...entry, state: 'Cancelled', cycles: [], finalResult: undefined },
      { me: { name: 'Me' } },
    );
    expect(cancelled.phase).toBe('cancelled');
    expect(cancelled.cycleNo).toBe(0);
    expect(cancelled.lastCycleResult).toBeUndefined();
  });
});
