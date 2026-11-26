/**
 * Pool standings and the ordered tiebreak builder (`TRN-8`; TASK-244a, ADR-182).
 *
 * Standings are **recomputed from final results, never incremented** (the RPS
 * standings rule): the same results always give the same table. Four rules:
 *
 * 1. **A withdrawn entry's results leave the table** (USA Pickleball 15.B.4.a)
 *    and the entry is not ranked.
 * 2. **Criteria run in the ruleset's order.** `head_to_head` counts only the
 *    matches among the entries still tied; every other criterion reads the
 *    whole pool.
 * 3. **A tie that splits restarts.** When a criterion separates a tied group
 *    into smaller groups, each smaller group still tied starts again from the
 *    first criterion — the ITTF and USTA procedure for three-way ties.
 * 4. **The order is total.** `lot` is a seeded draw (FNV-1a over the seed and
 *    the entry id), so a published table never depends on database order, and
 *    each entry says which criterion fixed its place.
 *
 * Ratios are compared by cross-multiplication of integers (won ÷ (won + lost)),
 * so there is no float and no division by zero: an entry with nothing played
 * has ratio 0.
 *
 * TASK-245 (q1373) adds ITTF match points (2/1/0) and the `head_to_head_*`
 * steps that read only the tied group's own matches — with rule 3's restart
 * that is the ITTF Statutes 2026 §3.7.5 procedure, and USTA's within-the-group
 * percentages (FAC Reg. II.B.6 steps 6 and 8).
 *
 * TASK-246 (q1381, q1382) adds volleyball's match points by set score
 * (`set_points`, FIVB) and FIBA's steps: point difference and points scored
 * among the tied teams, and points scored across the group.
 */

import type { MatchOutcome, MatchSide, TiebreakCriterion } from './tournament-rulesets.js';

export interface PoolResult {
  readonly a: string;
  readonly b: string;
  readonly winner: MatchSide;
  readonly outcome: MatchOutcome;
  readonly games: readonly { readonly a: number; readonly b: number }[];
}

export interface StandingStats {
  readonly played: number;
  readonly won: number;
  readonly lost: number;
  readonly gamesWon: number;
  readonly gamesLost: number;
  readonly pointsFor: number;
  readonly pointsAgainst: number;
}

export interface Standing {
  readonly entryId: string;
  readonly rank: number;
  readonly stats: StandingStats;
  /** The criterion that separated this entry from the rest; `null` only in a one-entry pool. */
  readonly decidedBy: TiebreakCriterion | null;
}

const EMPTY: StandingStats = {
  played: 0,
  won: 0,
  lost: 0,
  gamesWon: 0,
  gamesLost: 0,
  pointsFor: 0,
  pointsAgainst: 0,
};

/** Per-entry figures over the given results (only played games count games and points). */
export function standingStats(
  entries: readonly string[],
  results: readonly PoolResult[],
): Map<string, StandingStats> {
  const stats = new Map<string, StandingStats>(entries.map((id) => [id, EMPTY]));
  for (const result of results) {
    const sides: readonly [MatchSide, string][] = [
      ['a', result.a],
      ['b', result.b],
    ];
    for (const [side, id] of sides) {
      const current = stats.get(id);
      if (current === undefined) continue;
      const other: MatchSide = side === 'a' ? 'b' : 'a';
      let gamesWon = 0;
      let gamesLost = 0;
      let pointsFor = 0;
      let pointsAgainst = 0;
      for (const game of result.games) {
        pointsFor += game[side];
        pointsAgainst += game[other];
        if (game[side] > game[other]) gamesWon += 1;
        else if (game[side] < game[other]) gamesLost += 1;
      }
      stats.set(id, {
        played: current.played + 1,
        won: current.won + (result.winner === side ? 1 : 0),
        lost: current.lost + (result.winner === side ? 0 : 1),
        gamesWon: current.gamesWon + gamesWon,
        gamesLost: current.gamesLost + gamesLost,
        pointsFor: current.pointsFor + pointsFor,
        pointsAgainst: current.pointsAgainst + pointsAgainst,
      });
    }
  }
  return stats;
}

/** FNV-1a, 32-bit — a stable draw of lots that needs no randomness at read time. */
export function lotValue(seed: string, entryId: string): number {
  let hash = 0x811c9dc5;
  for (const char of `${seed}\u0000${entryId}`) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/** Negative when x ranks above y on a ratio won ÷ (won + lost). */
function compareRatio(xWon: number, xLost: number, yWon: number, yLost: number): number {
  return yWon * (xWon + xLost) - xWon * (yWon + yLost);
}

type Comparator = (x: string, y: string) => number;

/**
 * ITTF match points (Statutes 2026 §3.7.5.1, q1373): 2 for a win, 1 for a loss
 * in a match played to its end, 0 for a loss in one not played or not
 * finished (a walkover, a default, a retirement).
 */
export function matchPointsOf(
  entries: readonly string[],
  results: readonly PoolResult[],
): Map<string, number> {
  const points = new Map<string, number>(entries.map((id) => [id, 0]));
  for (const result of results) {
    const loserGets = result.outcome === 'played' ? 1 : 0;
    const winner = result.winner === 'a' ? result.a : result.b;
    const loser = result.winner === 'a' ? result.b : result.a;
    if (points.has(winner)) points.set(winner, (points.get(winner) ?? 0) + 2);
    if (points.has(loser)) points.set(loser, (points.get(loser) ?? 0) + loserGets);
  }
  return points;
}

/**
 * Volleyball match points by set score (FIVB pool ranking, q1381): a win by two
 * or more sets (3–0, 3–1, 2–0) is 3 for the winner and 0 for the loser; a win in
 * the deciding set (3–2, 2–1) is 2 and 1; a match not played to its end (a
 * forfeit, a default, an incomplete team) is 3 and 0. Sets are the rows as
 * standings count them.
 */
export function setPointsOf(
  entries: readonly string[],
  results: readonly PoolResult[],
): Map<string, number> {
  const points = new Map<string, number>(entries.map((id) => [id, 0]));
  for (const result of results) {
    const winner = result.winner === 'a' ? result.a : result.b;
    const loser = result.winner === 'a' ? result.b : result.a;
    const other: MatchSide = result.winner === 'a' ? 'b' : 'a';
    let winnerSets = 0;
    let loserSets = 0;
    for (const game of result.games) {
      if (game[result.winner] > game[other]) winnerSets += 1;
      else if (game[other] > game[result.winner]) loserSets += 1;
    }
    const decider = result.outcome === 'played' && loserSets >= 1 && winnerSets - loserSets === 1;
    if (points.has(winner)) points.set(winner, (points.get(winner) ?? 0) + (decider ? 2 : 3));
    if (points.has(loser)) points.set(loser, (points.get(loser) ?? 0) + (decider ? 1 : 0));
  }
  return points;
}

/** Results among `group` only, as head-to-head steps read them. */
function amongGroup(group: readonly string[], results: readonly PoolResult[]): PoolResult[] {
  const members = new Set(group);
  return results.filter((result) => members.has(result.a) && members.has(result.b));
}

function comparatorFor(
  criterion: TiebreakCriterion,
  group: readonly string[],
  all: Map<string, StandingStats>,
  results: readonly PoolResult[],
  lotSeed: string,
): Comparator {
  const of = (id: string): StandingStats => all.get(id) ?? EMPTY;
  switch (criterion) {
    case 'matches_won':
      return (x, y) => of(y).won - of(x).won;
    case 'head_to_head': {
      const among = standingStats(group, amongGroup(group, results));
      return (x, y) => (among.get(y)?.won ?? 0) - (among.get(x)?.won ?? 0);
    }
    case 'match_points': {
      const points = matchPointsOf([...all.keys()], results);
      return (x, y) => (points.get(y) ?? 0) - (points.get(x) ?? 0);
    }
    case 'head_to_head_match_points': {
      const points = matchPointsOf(group, amongGroup(group, results));
      return (x, y) => (points.get(y) ?? 0) - (points.get(x) ?? 0);
    }
    case 'head_to_head_game_ratio': {
      const among = standingStats(group, amongGroup(group, results));
      const at = (id: string): StandingStats => among.get(id) ?? EMPTY;
      return (x, y) =>
        compareRatio(at(x).gamesWon, at(x).gamesLost, at(y).gamesWon, at(y).gamesLost);
    }
    case 'head_to_head_point_ratio': {
      const among = standingStats(group, amongGroup(group, results));
      const at = (id: string): StandingStats => among.get(id) ?? EMPTY;
      return (x, y) =>
        compareRatio(at(x).pointsFor, at(x).pointsAgainst, at(y).pointsFor, at(y).pointsAgainst);
    }
    case 'set_points': {
      const points = setPointsOf([...all.keys()], results);
      return (x, y) => (points.get(y) ?? 0) - (points.get(x) ?? 0);
    }
    case 'head_to_head_point_differential': {
      const among = standingStats(group, amongGroup(group, results));
      const at = (id: string): StandingStats => among.get(id) ?? EMPTY;
      return (x, y) =>
        at(y).pointsFor - at(y).pointsAgainst - (at(x).pointsFor - at(x).pointsAgainst);
    }
    case 'head_to_head_points_scored': {
      const among = standingStats(group, amongGroup(group, results));
      return (x, y) => (among.get(y)?.pointsFor ?? 0) - (among.get(x)?.pointsFor ?? 0);
    }
    case 'points_scored':
      return (x, y) => of(y).pointsFor - of(x).pointsFor;
    case 'game_ratio':
      return (x, y) =>
        compareRatio(of(x).gamesWon, of(x).gamesLost, of(y).gamesWon, of(y).gamesLost);
    case 'point_ratio':
      return (x, y) =>
        compareRatio(of(x).pointsFor, of(x).pointsAgainst, of(y).pointsFor, of(y).pointsAgainst);
    case 'point_differential':
      return (x, y) =>
        of(y).pointsFor - of(y).pointsAgainst - (of(x).pointsFor - of(x).pointsAgainst);
    case 'lot':
      return (x, y) => lotValue(lotSeed, x) - lotValue(lotSeed, y) || (x < y ? -1 : x > y ? 1 : 0);
  }
}

/** Splits an ordered list into runs the comparator calls equal. */
function runsOf(sorted: readonly string[], compare: Comparator): string[][] {
  const runs: string[][] = [];
  for (const id of sorted) {
    const run = runs.at(-1);
    const head = run?.[0];
    if (run !== undefined && head !== undefined && compare(head, id) === 0) run.push(id);
    else runs.push([id]);
  }
  return runs;
}

/**
 * Ranks one pool. `order` is the ruleset's tiebreak order (it ends with `lot`,
 * which the schema enforces; one is appended here if a caller forgot).
 */
export function rankPool(input: {
  readonly entries: readonly string[];
  readonly results: readonly PoolResult[];
  readonly withdrawn?: ReadonlySet<string>;
  readonly order: readonly TiebreakCriterion[];
  readonly lotSeed: string;
}): Standing[] {
  const withdrawn = input.withdrawn ?? new Set<string>();
  const entries = input.entries.filter((id) => !withdrawn.has(id));
  const results = input.results.filter((r) => !withdrawn.has(r.a) && !withdrawn.has(r.b));
  const order: TiebreakCriterion[] = input.order.includes('lot')
    ? [...input.order]
    : [...input.order, 'lot'];
  const all = standingStats(entries, results);
  const decidedBy = new Map<string, TiebreakCriterion | null>();

  const resolve = (group: string[], from: number): string[] => {
    if (group.length === 1) {
      const only = group[0];
      if (only !== undefined && !decidedBy.has(only)) decidedBy.set(only, null);
      return group;
    }
    for (let index = from; index < order.length; index += 1) {
      const criterion = order[index];
      if (criterion === undefined) break;
      const compare = comparatorFor(criterion, group, all, results, input.lotSeed);
      const sorted = group.toSorted(compare);
      const runs = runsOf(sorted, compare);
      if (runs.length === 1) continue;
      return runs.flatMap((run) => {
        if (run.length === 1) {
          const only = run[0];
          if (only !== undefined) decidedBy.set(only, criterion);
          return run;
        }
        // Rule 3: a smaller tied group starts again from the first criterion.
        return resolve(run, 0);
      });
    }
    // Unreachable while `lot` closes the order; keep ids stable regardless.
    return group.toSorted();
  };

  const ranked = resolve([...entries], 0);
  return ranked.map((entryId, index) => ({
    entryId,
    rank: index + 1,
    stats: all.get(entryId) ?? EMPTY,
    decidedBy: decidedBy.get(entryId) ?? null,
  }));
}
