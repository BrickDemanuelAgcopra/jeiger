/**
 * R2 of the tournament engine (`TRN-3`, `TRN-10`; TASK-245, PRD §12 q1372–q1376):
 * tennis and table tennis rulesets and validators, the USTA draw sheet, ITTF
 * group ranking, table tennis team ties and double elimination.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  RULESET_SPORTS,
  TABLE_TENNIS_ITTF_2026_PRESET,
  TEAM_TIE_SYSTEMS,
  TENNIS_USTA_FAC_2025_PRESET,
  TOURNAMENT_SPORT_FLAGS,
  TableTennisRulesetSchema,
  TennisRulesetSchema,
  TournamentRulesetSettingsSchema,
  doubleEliminationBracket,
  matchPointsOf,
  maxMatchRows,
  planSeats,
  rankPool,
  standingExplanation,
  standingGamesFor,
  tableTennisGameProblem,
  teamTieState,
  tennisResultCode,
  tennisSetProblem,
  ustaDrawSheet,
  ustaMaxSeeds,
  ustaSeedLineGroups,
  validateMatchReport,
  validateTableTennisMatch,
  validateTennisMatch,
  type EliminationMatch,
  type EliminationSource,
  type GameScore,
  type GrandFinalReset,
  type MatchOutcome,
  type MatchReport,
  type MatchSide,
  type PoolResult,
  type SeatMatch,
  type TennisRuleset,
} from '../src/index.js';

const USTA = TENNIS_USTA_FAC_2025_PRESET;
const ITTF = TABLE_TENNIS_ITTF_2026_PRESET;
const g = (a: number, b: number): GameScore => ({ a, b });
const playedReport = (games: GameScore[], winner: MatchSide | null = null): MatchReport => ({
  outcome: 'played',
  games,
  winner,
});

/** A pool result whose winner is the side that won more rows. */
function result(
  a: string,
  b: string,
  games: GameScore[],
  outcome: MatchOutcome = 'played',
): PoolResult {
  const wonA = games.filter((game) => game.a > game.b).length;
  const wonB = games.length - wonA;
  return { a, b, games, outcome, winner: wonA > wonB ? 'a' : 'b' };
}

/** A bracket position's key. */
function key(source: { bracket: string; round: number; slot: number }): string {
  return `${source.bracket}:${String(source.round)}:${String(source.slot)}`;
}

/** A final pool match of a tennis round robin. */
function poolMatch(
  id: string,
  a: string,
  b: string,
  games: GameScore[],
  winner: MatchSide,
): SeatMatch {
  return {
    id,
    stageKind: 'pools',
    pool: 0,
    round: 1,
    slot: 0,
    thirdPlace: false,
    sourceA: { kind: 'seed', seed: 1 },
    sourceB: { kind: 'seed', seed: 2 },
    entryA: a,
    entryB: b,
    status: 'final',
    winnerSide: winner,
    outcome: 'played',
    games,
  };
}

describe('sports with rulesets (q1361)', () => {
  it('tennis and table tennis have a schema, a preset and a flag', () => {
    // TASK-246 added volleyball and basketball (q1381, q1382), TASK-247 golf and bowling.
    expect(RULESET_SPORTS).toEqual([
      'pickleball',
      'tennis',
      'table_tennis',
      'volleyball',
      'basketball',
      'golf',
      'bowling',
    ]);
    expect(TOURNAMENT_SPORT_FLAGS.tennis).toBe('tournaments_tennis');
    expect(TOURNAMENT_SPORT_FLAGS.table_tennis).toBe('tournaments_table_tennis');
    expect(TennisRulesetSchema.parse(USTA)).toEqual(USTA);
    expect(TableTennisRulesetSchema.parse(ITTF)).toEqual(ITTF);
    expect(TournamentRulesetSettingsSchema.parse(USTA)).toEqual(USTA);
    expect(TournamentRulesetSettingsSchema.parse(ITTF)).toEqual(ITTF);
  });

  it('refuses a tiebreak off the games-all line, a match tiebreak in a one-set match and unknown keys', () => {
    const bad = [
      { ...USTA, tiebreakAt: 4 },
      { ...USTA, setsPerMatch: 1, finalSet: 'match_tiebreak' },
      { ...USTA, extra: true },
      { ...USTA, setsPerMatch: 2 },
      { ...USTA, scoring: 'rally' },
    ];
    for (const value of bad) expect(TennisRulesetSchema.safeParse(value).success).toBe(false);
    const badTableTennis = [
      { ...ITTF, gamesPerMatch: 4 },
      { ...ITTF, winBy: 2 },
      { ...ITTF, tiebreakOrder: ['match_points'] },
    ];
    for (const value of badTableTennis) {
      expect(TableTennisRulesetSchema.safeParse(value).success).toBe(false);
    }
  });

  it('the score form draws the longest match, a final included', () => {
    expect(maxMatchRows(USTA)).toBe(3);
    expect(maxMatchRows({ ...USTA, finalSetsPerMatch: 5 })).toBe(5);
    expect(maxMatchRows(ITTF)).toBe(5);
    expect(maxMatchRows({ ...ITTF, finalGamesPerMatch: 7 })).toBe(7);
  });
});

describe('tennis sets', () => {
  const standard = { gamesPerSet: 6, tiebreakAt: 6 };

  it('a tiebreak set: 6–4, 7–5 and 7–6 end a set; 6–5, 6–6, 8–6 and 7–4 never do', () => {
    for (const set of [g(6, 4), g(6, 0), g(5, 7), g(7, 6), g(6, 7)]) {
      expect(tennisSetProblem(standard, set), JSON.stringify(set)).toBeNull();
    }
    expect(tennisSetProblem(standard, g(6, 5))).toBe('game_margin');
    expect(tennisSetProblem(standard, g(6, 6))).toBe('game_tied');
    expect(tennisSetProblem(standard, g(5, 3))).toBe('game_not_finished');
    expect(tennisSetProblem(standard, g(8, 6))).toBe('game_over_target');
    expect(tennisSetProblem(standard, g(7, 4))).toBe('game_over_target');
  });

  it('an advantage set (no tiebreak) runs on until two games clear', () => {
    const advantage = { gamesPerSet: 6, tiebreakAt: null };
    expect(tennisSetProblem(advantage, g(12, 10))).toBeNull();
    expect(tennisSetProblem(advantage, g(7, 6))).toBe('game_margin');
    expect(tennisSetProblem(advantage, g(12, 9))).toBe('game_over_target');
  });

  it('short sets and Fast4: first to 4, the tiebreak at 4–4 or at 3–3', () => {
    const short = { gamesPerSet: 4, tiebreakAt: 4 };
    expect(tennisSetProblem(short, g(4, 2))).toBeNull();
    expect(tennisSetProblem(short, g(5, 3))).toBeNull();
    expect(tennisSetProblem(short, g(5, 4))).toBeNull();
    expect(tennisSetProblem(short, g(6, 4))).toBe('game_over_target');
    const fast4 = { gamesPerSet: 4, tiebreakAt: 3 };
    expect(tennisSetProblem(fast4, g(4, 3))).toBeNull();
    expect(tennisSetProblem(fast4, g(4, 2))).toBeNull();
    expect(tennisSetProblem(fast4, g(5, 3))).toBe('game_over_target');
    expect(tennisSetProblem(fast4, g(3, 3))).toBe('game_tied');
  });

  it('a pro set: eight games, the tiebreak at 8–8', () => {
    const pro = { gamesPerSet: 8, tiebreakAt: 8 };
    expect(tennisSetProblem(pro, g(8, 6))).toBeNull();
    expect(tennisSetProblem(pro, g(9, 7))).toBeNull();
    expect(tennisSetProblem(pro, g(9, 8))).toBeNull();
    expect(tennisSetProblem(pro, g(6, 4))).toBe('game_not_finished');
  });

  it('a finished set never passed through another; with a tiebreak every set ends', () => {
    const rules = [
      { gamesPerSet: 6, tiebreakAt: 6 },
      { gamesPerSet: 6, tiebreakAt: null },
      { gamesPerSet: 4, tiebreakAt: 3 },
      { gamesPerSet: 4, tiebreakAt: 4 },
      { gamesPerSet: 8, tiebreakAt: 8 },
    ];
    for (const rule of rules) {
      for (let a = 1; a <= 16; a += 1) {
        for (let b = 0; b < a; b += 1) {
          if (tennisSetProblem(rule, g(a, b)) !== null) continue;
          // The winner took the last game, and the score before it had not ended the set.
          expect(tennisSetProblem(rule, g(a - 1, b)), `${String(a)}–${String(b)}`).not.toBeNull();
          expect(tennisSetProblem(rule, g(b, a))).toBeNull();
        }
      }
    }
    for (const rule of rules.filter((candidate) => candidate.tiebreakAt !== null)) {
      fc.assert(
        fc.property(fc.array(fc.boolean(), { minLength: 40, maxLength: 40 }), (games) => {
          let a = 0;
          let b = 0;
          for (const won of games) {
            if (won) a += 1;
            else b += 1;
            if (tennisSetProblem(rule, g(a, b)) === null) return;
            // Every score on the way is one a set passes through, never an impossible one.
            expect(tennisSetProblem(rule, g(a, b))).not.toBe('game_over_target');
          }
          throw new Error('a tiebreak set never ended');
        }),
      );
    }
  });
});

describe('tennis matches', () => {
  it('best of three tiebreak sets: decided at two sets, never a set after', () => {
    expect(validateTennisMatch(USTA, playedReport([g(6, 4), g(7, 6)]))).toMatchObject({
      ok: true,
      winner: 'a',
      gamesWon: { a: 2, b: 0 },
    });
    expect(validateTennisMatch(USTA, playedReport([g(4, 6), g(6, 3), g(3, 6)]))).toMatchObject({
      ok: true,
      winner: 'b',
    });
    expect(validateTennisMatch(USTA, playedReport([g(6, 4), g(6, 4), g(6, 4)]))).toEqual({
      ok: false,
      problem: 'games_after_decided',
      game: 2,
    });
    expect(validateTennisMatch(USTA, playedReport([g(6, 4)]))).toEqual({
      ok: false,
      problem: 'too_few_games',
    });
    expect(validateTennisMatch(USTA, playedReport([g(6, 4), g(8, 6)]))).toEqual({
      ok: false,
      problem: 'game_over_target',
      game: 1,
    });
  });

  it('ad and no-ad accept the same set scores: the scoring changes games, not sets', () => {
    const noAd: TennisRuleset = { ...USTA, scoring: 'no_ad' };
    for (const games of [
      [g(6, 4), g(7, 6)],
      [g(6, 4), g(8, 6)],
      [g(7, 5), g(3, 6), g(6, 0)],
    ]) {
      expect(validateTennisMatch(noAd, playedReport(games))).toEqual(
        validateTennisMatch(USTA, playedReport(games)),
      );
    }
  });

  it('a 10-point match tiebreak replaces the deciding set, reported in points', () => {
    const rules: TennisRuleset = { ...USTA, finalSet: 'match_tiebreak' };
    expect(validateTennisMatch(rules, playedReport([g(6, 4), g(3, 6), g(10, 8)]))).toMatchObject({
      ok: true,
      winner: 'a',
    });
    expect(validateTennisMatch(rules, playedReport([g(6, 4), g(3, 6), g(12, 14)]))).toMatchObject({
      ok: true,
      winner: 'b',
    });
    expect(validateTennisMatch(rules, playedReport([g(6, 4), g(3, 6), g(6, 4)]))).toEqual({
      ok: false,
      problem: 'game_not_finished',
      game: 2,
    });
    expect(validateTennisMatch(rules, playedReport([g(6, 4), g(3, 6), g(10, 9)]))).toEqual({
      ok: false,
      problem: 'game_margin',
      game: 2,
    });
    // The first two rows are still sets, never tiebreaks.
    expect(validateTennisMatch(rules, playedReport([g(10, 8), g(6, 4)]))).toMatchObject({
      ok: false,
      game: 0,
    });
  });

  it('short sets with a match tiebreak, and a final played over five sets', () => {
    const short: TennisRuleset = {
      ...USTA,
      gamesPerSet: 4,
      tiebreakAt: 4,
      finalSet: 'match_tiebreak',
    };
    expect(validateTennisMatch(short, playedReport([g(4, 2), g(2, 4), g(10, 7)]))).toMatchObject({
      ok: true,
      winner: 'a',
    });
    expect(validateTennisMatch(short, playedReport([g(6, 4), g(4, 1)]))).toMatchObject({
      ok: false,
    });
    const finals: TennisRuleset = { ...USTA, finalSetsPerMatch: 5 };
    const fiveSets = playedReport([g(6, 4), g(4, 6), g(6, 3), g(3, 6), g(7, 6)]);
    expect(validateTennisMatch(finals, fiveSets, { final: true })).toMatchObject({ ok: true });
    expect(validateTennisMatch(finals, fiveSets)).toMatchObject({ ok: false });
  });

  it('a retirement or default may stop on an unfinished set; a played match may not', () => {
    const retired: MatchReport = { outcome: 'retired', games: [g(6, 3), g(2, 1)], winner: 'b' };
    expect(validateTennisMatch(USTA, retired)).toMatchObject({
      ok: true,
      winner: 'b',
      outcome: 'retired',
      gamesWon: { a: 1, b: 0 },
    });
    expect(validateTennisMatch(USTA, { ...retired, outcome: 'forfeit' })).toMatchObject({
      ok: true,
    });
    expect(validateTennisMatch(USTA, { ...retired, winner: null })).toEqual({
      ok: false,
      problem: 'winner_required',
    });
    expect(validateTennisMatch(USTA, playedReport([g(6, 3), g(2, 1)]))).toEqual({
      ok: false,
      problem: 'game_not_finished',
      game: 1,
    });
    // Only the last row may be unfinished, and never an impossible one.
    expect(
      validateTennisMatch(USTA, { outcome: 'retired', games: [g(2, 1), g(6, 3)], winner: 'a' }),
    ).toMatchObject({ ok: false, game: 0 });
    expect(
      validateTennisMatch(USTA, { outcome: 'retired', games: [g(8, 6)], winner: 'a' }),
    ).toMatchObject({ ok: false, problem: 'game_over_target' });
    expect(
      validateTennisMatch(USTA, { outcome: 'walkover', games: [], winner: 'a' }),
    ).toMatchObject({ ok: true, outcome: 'walkover' });
  });

  it('USTA result codes: Wo, Ret, Def; a played match has none', () => {
    const codes = (['played', 'walkover', 'retired', 'forfeit'] as MatchOutcome[]).map(
      tennisResultCode,
    );
    expect(codes).toEqual([null, 'Wo', 'Ret', 'Def']);
  });

  it('dispatches by sport', () => {
    expect(validateMatchReport(USTA, playedReport([g(6, 4), g(6, 4)]))).toMatchObject({ ok: true });
    expect(validateMatchReport(ITTF, playedReport([g(11, 9), g(11, 9), g(11, 9)]))).toMatchObject({
      ok: true,
    });
  });

  it('standings count completed sets only, a match tiebreak as one set and one game', () => {
    const rules: TennisRuleset = { ...USTA, finalSet: 'match_tiebreak' };
    expect(standingGamesFor(rules)([g(6, 4), g(3, 6), g(10, 8)])).toEqual([
      g(6, 4),
      g(3, 6),
      g(1, 0),
    ]);
    expect(standingGamesFor(USTA)([g(6, 3), g(2, 1)])).toEqual([g(6, 3)]);
    const same = [g(11, 9), g(3, 11)];
    expect(standingGamesFor(ITTF)(same)).toBe(same);
  });
});

describe('table tennis', () => {
  it('games to 11 won by two; deuce runs on', () => {
    expect(tableTennisGameProblem(ITTF, g(11, 9))).toBeNull();
    expect(tableTennisGameProblem(ITTF, g(14, 12))).toBeNull();
    expect(tableTennisGameProblem(ITTF, g(11, 10))).toBe('game_margin');
    expect(tableTennisGameProblem(ITTF, g(15, 12))).toBe('game_over_target');
    expect(tableTennisGameProblem(ITTF, g(10, 8))).toBe('game_not_finished');
  });

  it('best of five, three or seven; a final may be longer', () => {
    expect(
      validateTableTennisMatch(ITTF, playedReport([g(11, 9), g(9, 11), g(11, 5), g(11, 7)])),
    ).toMatchObject({ ok: true, winner: 'a', gamesWon: { a: 3, b: 1 } });
    expect(validateTableTennisMatch(ITTF, playedReport([g(11, 9), g(11, 9)]))).toEqual({
      ok: false,
      problem: 'too_few_games',
    });
    const bestOfThree = { ...ITTF, gamesPerMatch: 3 as const, finalGamesPerMatch: 7 as const };
    expect(validateTableTennisMatch(bestOfThree, playedReport([g(11, 9), g(11, 9)]))).toMatchObject(
      {
        ok: true,
      },
    );
    const seven = playedReport([
      g(11, 9),
      g(9, 11),
      g(11, 9),
      g(9, 11),
      g(11, 9),
      g(9, 11),
      g(11, 9),
    ]);
    expect(validateTableTennisMatch(bestOfThree, seven, { final: true })).toMatchObject({
      ok: true,
      gamesWon: { a: 4, b: 3 },
    });
    // No unfinished game, even in a retirement.
    expect(
      validateTableTennisMatch(ITTF, {
        outcome: 'retired',
        games: [g(11, 9), g(5, 3)],
        winner: 'b',
      }),
    ).toMatchObject({ ok: false, game: 1 });
  });
});

describe('ITTF group ranking (q1373)', () => {
  it('match points are 2 a win, 1 a played loss, 0 a walkover or retirement lost', () => {
    const points = matchPointsOf(
      ['A', 'B', 'C', 'D'],
      [
        result('A', 'B', [g(11, 5), g(11, 5), g(11, 5)]),
        { a: 'C', b: 'D', games: [], outcome: 'walkover', winner: 'a' },
        { a: 'A', b: 'C', games: [g(11, 5)], outcome: 'retired', winner: 'a' },
      ],
    );
    expect(Object.fromEntries(points)).toEqual({ A: 4, B: 1, C: 2, D: 0 });
  });

  it('a three-way tie is broken only on the tied players’ own games, never on the whole group', () => {
    // A beat B 3–1, B beat C 3–0, C beat A 3–2: five match points each. Against D,
    // A and C won 3–0 and B 3–2, which would put A first on the whole group's games.
    const results = [
      result('A', 'B', [g(11, 5), g(5, 11), g(11, 5), g(11, 5)]),
      result('B', 'C', [g(11, 5), g(11, 5), g(11, 5)]),
      result('C', 'A', [g(11, 5), g(5, 11), g(11, 5), g(5, 11), g(11, 5)]),
      result('A', 'D', [g(11, 5), g(11, 5), g(11, 5)]),
      result('B', 'D', [g(11, 5), g(5, 11), g(11, 5), g(5, 11), g(11, 5)]),
      result('C', 'D', [g(11, 5), g(11, 5), g(11, 5)]),
    ];
    const ranked = rankPool({
      entries: ['A', 'B', 'C', 'D'],
      results,
      order: ITTF.tiebreakOrder,
      lotSeed: 'pool',
    });
    // Among the tied: B 4–3 games (.571), A 5–4 (.556), C 3–5 (.375).
    expect(ranked.map((standing) => standing.entryId)).toEqual(['B', 'A', 'C', 'D']);
    expect(ranked.map((standing) => standing.decidedBy)).toEqual([
      'head_to_head_game_ratio',
      'head_to_head_game_ratio',
      'head_to_head_game_ratio',
      'match_points',
    ]);
    const overall = rankPool({
      entries: ['A', 'B', 'C', 'D'],
      results,
      order: ['matches_won', 'game_ratio', 'lot'],
      lotSeed: 'pool',
    });
    expect(overall.map((standing) => standing.entryId)).toEqual(['A', 'B', 'C', 'D']);
    for (const standing of ranked) expect(standingExplanation(standing)).toMatch(/\.$/u);
  });

  it('a walkover lost costs the point a played loss earns', () => {
    // B and C both beat A and lost to each other… but C's loss to D was a walkover.
    const results = [
      result('B', 'A', [g(11, 5), g(11, 5), g(11, 5)]),
      result('C', 'A', [g(11, 5), g(11, 5), g(11, 5)]),
      result('B', 'C', [g(11, 5), g(11, 5), g(11, 5)]),
      result('C', 'B', [g(11, 5), g(11, 5), g(11, 5)]),
      result('B', 'D', [g(5, 11), g(5, 11), g(5, 11)]),
      { a: 'C', b: 'D', games: [], outcome: 'walkover', winner: 'b' } satisfies PoolResult,
    ];
    const ranked = rankPool({
      entries: ['A', 'B', 'C', 'D'],
      results,
      order: ITTF.tiebreakOrder,
      lotSeed: 'pool',
    });
    expect(ranked.slice(0, 2).map((standing) => standing.entryId)).toEqual(['B', 'C']);
    expect(ranked[1]?.decidedBy).toBe('match_points');
  });
});

describe('the USTA draw sheet (q1374)', () => {
  it('seed lines in 32 and 64 draws, as Friend at Court Table 6 places them', () => {
    expect(ustaSeedLineGroups(32).slice(0, 4)).toEqual([[1], [32], [9, 24], [5, 13, 20, 28]]);
    expect(ustaSeedLineGroups(64).slice(0, 5)).toEqual([
      [1],
      [64],
      [17, 48],
      [9, 25, 40, 56],
      [5, 13, 21, 29, 36, 44, 52, 60],
    ]);
  });

  it('at most one seed per three entrants, a power of two, two always allowed, sixteen at most', () => {
    expect([3, 8, 12, 23, 24, 48, 100].map(ustaMaxSeeds)).toEqual([2, 2, 4, 4, 8, 16, 16]);
    expect(() => ustaDrawSheet(23, { seeds: 8, lotSeed: 'x' })).toThrow(RangeError);
    expect(() => ustaDrawSheet(24, { seeds: 6, lotSeed: 'x' })).toThrow(RangeError);
  });

  it('a 27 draw with 8 seeds: byes on top-half even and bottom-half odd lines, to seeds 1–5', () => {
    const { lines, matches } = ustaDrawSheet(27, { seeds: 8, lotSeed: 'draw' });
    const line = (k: number): number | null | undefined => lines[k - 1];
    expect(line(1)).toBe(1);
    expect(line(32)).toBe(2);
    expect([line(9), line(24)].toSorted()).toEqual([3, 4]);
    expect([line(5), line(13), line(20), line(28)].toSorted()).toEqual([5, 6, 7, 8]);
    const byes = lines.flatMap((value, index) => (value === null ? [index + 1] : []));
    expect(byes).toHaveLength(5);
    for (const bye of byes) expect(bye <= 16 ? bye % 2 === 0 : bye % 2 === 1).toBe(true);
    const seededAgainstBye = byes.map((bye) => line(bye <= 16 ? bye - 1 : bye + 1));
    expect(seededAgainstBye.toSorted()).toEqual([1, 2, 3, 4, 5]);
    expect(matches).toHaveLength(26);
  });

  it('every entrant once, byes to the top seeds, never a bye against a bye, n − 1 matches', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 128 }), fc.string(), fc.boolean(), (n, lot, third) => {
        const max = ustaMaxSeeds(n);
        for (const seeds of [0, ...[1, 2, 4, 8, 16].filter((s) => s <= max)]) {
          const { lines, matches } = ustaDrawSheet(n, { seeds, lotSeed: lot, thirdPlace: third });
          const size = lines.length;
          expect(
            lines.filter((value) => value !== null).toSorted((x, y) => (x ?? 0) - (y ?? 0)),
          ).toEqual(Array.from({ length: n }, (_, i) => i + 1));
          const byes = size - n;
          for (let pair = 0; pair < size / 2; pair += 1) {
            expect(lines[2 * pair] === null && lines[2 * pair + 1] === null).toBe(false);
          }
          for (const [index, value] of lines.entries()) {
            if (value !== null) continue;
            const lineNumber = index + 1;
            expect(lineNumber <= size / 2 ? lineNumber % 2 : (lineNumber + 1) % 2).toBe(0);
          }
          // The seeds that face a bye are exactly the top min(byes, seeds) seeds.
          const facingBye = new Set<number>();
          for (let pair = 0; pair < size / 2; pair += 1) {
            const top = lines[2 * pair] ?? null;
            const bottom = lines[2 * pair + 1] ?? null;
            if (top === null && bottom !== null) facingBye.add(bottom);
            if (bottom === null && top !== null) facingBye.add(top);
          }
          for (let seed = 1; seed <= Math.min(byes, seeds); seed += 1) {
            expect(facingBye.has(seed)).toBe(true);
          }
          const semis = Math.log2(size) >= 2;
          expect(matches).toHaveLength(n - 1 + (third && semis && n >= 4 ? 1 : 0));
          // Same input, same sheet.
          expect(ustaDrawSheet(n, { seeds, lotSeed: lot, thirdPlace: third }).lines).toEqual(lines);
        }
      }),
      { numRuns: 60 },
    );
  });

  it('seeds 1 and 2 only meet in the final; 1–4 not before the semifinals', () => {
    const { lines } = ustaDrawSheet(32, { seeds: 8, lotSeed: 'q' });
    const half = (seed: number): boolean => lines.indexOf(seed) < 16;
    const quarter = (seed: number): number => Math.floor(lines.indexOf(seed) / 8);
    expect(half(1)).not.toBe(half(2));
    expect(new Set([1, 2, 3, 4].map(quarter)).size).toBe(4);
  });
});

describe('table tennis team ties (q1376)', () => {
  it('five ITTF systems, each an odd number of rubbers', () => {
    expect(Object.keys(TEAM_TIE_SYSTEMS)).toHaveLength(5);
    for (const rubbers of Object.values(TEAM_TIE_SYSTEMS)) expect(rubbers.length % 2).toBe(1);
    expect(TEAM_TIE_SYSTEMS.swaythling.map((rubber) => `${rubber.a}-${rubber.b}`)).toEqual([
      'A-X',
      'B-Y',
      'C-Z',
      'A-Y',
      'B-X',
    ]);
  });

  it('a tie stops once a team holds a majority, and refuses a rubber after it', () => {
    expect(teamTieState({ rubbers: 5, results: ['a', 'a', 'a'] })).toEqual({
      ok: true,
      won: { a: 3, b: 0 },
      needed: 3,
      winner: 'a',
      complete: true,
      next: null,
      unplayed: [3, 4],
    });
    expect(teamTieState({ rubbers: 5, results: ['a', 'b', 'a', 'a'] })).toMatchObject({
      winner: 'a',
      unplayed: [4],
    });
    expect(teamTieState({ rubbers: 5, results: ['a', 'a', 'a', 'b'] })).toEqual({
      ok: false,
      problem: 'rubber_after_clinch',
      rubber: 3,
    });
    expect(teamTieState({ rubbers: 5, results: ['a', 'b'] })).toMatchObject({
      winner: null,
      complete: false,
      next: 2,
    });
    expect(teamTieState({ rubbers: 5, results: ['a', null, 'a'] })).toEqual({
      ok: false,
      problem: 'rubber_out_of_order',
      rubber: 2,
    });
    expect(teamTieState({ rubbers: 3, results: ['a', 'a', 'a', 'a'] })).toMatchObject({
      ok: false,
      problem: 'too_many_rubbers',
    });
  });

  it('without stop-on-clinch every rubber is played, the winner fixed at the majority', () => {
    expect(
      teamTieState({ rubbers: 5, results: ['a', 'a', 'a', 'b'], stopOnClinch: false }),
    ).toMatchObject({ ok: true, winner: 'a', complete: false, next: 4, unplayed: [] });
  });

  it('any order of results: the winner holds the majority, nothing after the clinch is played', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(5, 7, 9),
        fc.array(fc.constantFrom<MatchSide>('a', 'b'), { minLength: 9, maxLength: 9 }),
        (rubbers, winners) => {
          const needed = Math.floor(rubbers / 2) + 1;
          const results: MatchSide[] = [];
          const won = { a: 0, b: 0 };
          for (const side of winners.slice(0, rubbers)) {
            results.push(side);
            won[side] += 1;
            if (won[side] === needed) break;
          }
          const state = teamTieState({ rubbers, results });
          expect(state.ok).toBe(true);
          if (!state.ok) return;
          expect(state.complete).toBe(true);
          expect(state.winner === null ? 0 : state.won[state.winner]).toBe(needed);
          expect(results.length + state.unplayed.length).toBe(rubbers);
        },
      ),
    );
  });
});

describe('double elimination (q1375)', () => {
  /** Plays a bracket with the given coin flips; answers losses per seed and the champion. */
  function play(
    matches: readonly EliminationMatch[],
    flips: readonly boolean[],
  ): { losses: Map<number, number>; champion: number; played: number } {
    const outcome = new Map<string, { winner: number; loser: number; sideA: number }>();
    const losses = new Map<number, number>();
    const resolve = (source: EliminationSource): number => {
      if (source.kind === 'seed') return source.seed;
      const decided = outcome.get(key(source));
      if (decided === undefined) throw new Error(`unplayed source ${key(source)}`);
      return source.kind === 'winner' ? decided.winner : decided.loser;
    };
    let played = 0;
    let champion = 0;
    for (const [index, match] of matches.entries()) {
      const a = resolve(match.a);
      const b = resolve(match.b);
      expect(a).not.toBe(b);
      if (match.conditional === true) {
        const first = outcome.get('grand_final:1:0');
        // The reset is played only when the losers' champion took the first grand final.
        if (first !== undefined && first.winner === first.sideA) continue;
      }
      const aWins = flips[index % flips.length] ?? true;
      const [winner, loser] = aWins ? [a, b] : [b, a];
      outcome.set(key(match), { winner, loser, sideA: a });
      losses.set(loser, (losses.get(loser) ?? 0) + 1);
      champion = winner;
      played += 1;
    }
    return { losses, champion, played };
  }

  it('2n − 3 matches before the grand final; none, single, or one and a conditional reset', () => {
    for (const n of [2, 3, 5, 8, 9, 13, 16, 33]) {
      expect(doubleEliminationBracket(n, { reset: 'none' })).toHaveLength(2 * n - 3);
      expect(doubleEliminationBracket(n, { reset: 'single' })).toHaveLength(2 * n - 2);
      const double = doubleEliminationBracket(n, { reset: 'double' });
      expect(double).toHaveLength(2 * n - 1);
      expect(double.filter((match) => match.conditional === true)).toHaveLength(1);
    }
    expect(doubleEliminationBracket(1, { reset: 'double' })).toEqual([]);
  });

  it('with a reset, everybody but the champion leaves on a second loss and the champion has at most one', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 40 }),
        fc.constantFrom<GrandFinalReset>('none', 'single', 'double'),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 64 }),
        (n, reset, flips) => {
          const matches = doubleEliminationBracket(n, { reset });
          const { losses, played } = play(matches, flips);
          const total = [...losses.values()].reduce((sum, value) => sum + value, 0);
          expect(total).toBe(played);
          for (const value of losses.values()) expect(value).toBeLessThanOrEqual(2);
          const out = new Set(
            [...losses.entries()].filter(([, value]) => value === 2).map(([seed]) => seed),
          );
          const standing = Array.from({ length: n }, (_, i) => i + 1).filter(
            (seed) => !out.has(seed),
          );
          if (reset === 'double') {
            // Only the champion is still standing.
            expect(standing).toHaveLength(1);
            expect(played === 2 * n - 2 || played === 2 * n - 1).toBe(true);
          } else {
            // The two finalists may both stand (`none`: no grand final; `single`: one).
            expect(standing.length).toBeGreaterThanOrEqual(1);
            expect(standing.length).toBeLessThanOrEqual(2);
            expect(played).toBe(reset === 'none' ? 2 * n - 3 : 2 * n - 2);
          }
          // No bye is ever a match: every source resolves to a real entrant.
          for (const match of matches) {
            expect(match.a).not.toEqual(match.b);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('the reset is between the two grand finalists, the winners’ champion as side a', () => {
    const matches = doubleEliminationBracket(8, { reset: 'double' });
    const [first, reset] = matches.slice(-2);
    expect(first).toMatchObject({
      bracket: 'grand_final',
      round: 1,
      a: { kind: 'winner', bracket: 'winners', round: 3, slot: 0 },
      b: { kind: 'winner', bracket: 'losers', round: 4, slot: 0 },
    });
    expect(reset).toMatchObject({
      bracket: 'grand_final',
      round: 2,
      conditional: true,
      a: { kind: 'winner', bracket: 'grand_final', round: 1 },
      b: { kind: 'loser', bracket: 'grand_final', round: 1 },
    });
    // An 8 draw: 7 winners' matches, losers' rounds of 2, 2, 1, 1.
    const losersRounds = matches
      .filter((match) => match.bracket === 'losers')
      .map((match) => match.round);
    expect(losersRounds).toEqual([1, 1, 2, 2, 3, 4]);
  });
});

describe('seats from tennis pools count a match tiebreak as one set', () => {
  it('planSeats ranks a tennis pool on completed sets', () => {
    const rules: TennisRuleset = {
      ...USTA,
      finalSet: 'match_tiebreak',
      tiebreakOrder: ['matches_won', 'point_ratio', 'lot'],
    };
    // A, B and C each win once. In games, a tiebreak 1–0: A 18–15, C 13–13, B 15–18. Raw rows
    // would count the 10–0 and 10–8 tiebreaks' points as games: B 24–18, A 26–24, C 22–30.
    const matches = [
      poolMatch('m1', 'A', 'B', [g(6, 4), g(6, 4)], 'a'),
      poolMatch('m2', 'B', 'C', [g(0, 6), g(6, 0), g(10, 0)], 'a'),
      poolMatch('m3', 'C', 'A', [g(0, 6), g(6, 0), g(10, 8)], 'a'),
    ];
    const order = (standingGames?: (games: readonly GameScore[]) => readonly GameScore[]) =>
      planSeats({
        matches,
        withdrawn: new Set(),
        order: rules.tiebreakOrder,
        lotSeed: 'd',
        ...(standingGames === undefined ? {} : { standingGames }),
      }).poolPlaces.get(0);
    expect(order(standingGamesFor(rules))).toEqual(['A', 'C', 'B']);
    expect(order()).toEqual(['B', 'A', 'C']);
  });
});
