/**
 * Draw generation for tournaments (`TRN-3`; TASK-244a, ADR-182).
 *
 * Pure functions over seed numbers (1 = top seed): the API stores what they
 * return and never re-derives a draw from today's entrants. Three rules:
 *
 * 1. **A bye is never a match.** A seed with a bye appears directly as a
 *    source of its second-round match, so a bracket of `n` entrants has exactly
 *    `n − 1` matches (plus an optional third-place match) and a rating service
 *    is never sent an invented result (q1360).
 * 2. **Byes go to the top seeds** and seeds sit on the standard lines (1 and 2
 *    can only meet in the final, 1–4 not before the semifinals).
 * 3. **A round robin meets every pair exactly once** (the circle method); with
 *    an odd count one entrant sits out each round.
 */

import { z } from 'zod';

/**
 * TASK-245a (q1375): the brackets of a double elimination — a match's
 * `tournament_matches.bracket` and a winner/loser source's `bracket`. Absent
 * (`NULL`) everywhere else: a single-elimination bracket has one bracket, so its
 * rows and sources never name one, and the release before reads them unchanged.
 */
export const TOURNAMENT_MATCH_BRACKETS = ['winners', 'losers', 'grand_final'] as const;
export const TournamentMatchBracketSchema = z.enum(TOURNAMENT_MATCH_BRACKETS);
export type TournamentMatchBracket = z.infer<typeof TournamentMatchBracketSchema>;

export const DrawSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('seed'), seed: z.int().min(1) }).strict(),
  z
    .object({
      kind: z.literal('winner'),
      round: z.int().min(1),
      slot: z.int().min(0),
      bracket: TournamentMatchBracketSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('loser'),
      round: z.int().min(1),
      slot: z.int().min(0),
      bracket: TournamentMatchBracketSchema.optional(),
    })
    .strict(),
  z.object({ kind: z.literal('pool_place'), pool: z.int().min(0), place: z.int().min(1) }).strict(),
]);
export type DrawSource = z.infer<typeof DrawSourceSchema>;

export interface DrawMatch {
  readonly round: number;
  readonly slot: number;
  readonly a: DrawSource;
  readonly b: DrawSource;
  /** The third-place match, played between the two semifinal losers. */
  readonly thirdPlace?: true;
}

export interface RoundRobinRound {
  readonly pairs: readonly (readonly [number, number])[];
  /** The 1-based seed sitting this round out, when the count is odd. */
  readonly bye: number | null;
}

/** The smallest power of two at least `n` (and at least 2). */
export function bracketSize(n: number): number {
  let size = 2;
  while (size < n) size *= 2;
  return size;
}

/**
 * The standard seed lines of a bracket of `size` (a power of two): position k
 * holds the seed drawn there, e.g. 8 → [1, 8, 4, 5, 2, 7, 3, 6].
 */
export function seedLines(size: number): number[] {
  if (size < 2 || (size & (size - 1)) !== 0)
    throw new RangeError('size must be a power of two ≥ 2');
  let lines = [1, 2];
  while (lines.length < size) {
    const next = lines.length * 2 + 1;
    lines = lines.flatMap((seed) => [seed, next - seed]);
  }
  return lines;
}

/** Round-robin rounds for `n` entrants (seeds 1..n), every pair meeting once. */
export function roundRobinRounds(n: number): RoundRobinRound[] {
  if (!Number.isInteger(n) || n < 2) return [];
  const ring: (number | null)[] = Array.from({ length: n }, (_, i) => i + 1);
  if (n % 2 === 1) ring.push(null);
  const size = ring.length;
  const rounds: RoundRobinRound[] = [];
  for (let round = 0; round < size - 1; round += 1) {
    const pairs: [number, number][] = [];
    let bye: number | null = null;
    for (let i = 0; i < size / 2; i += 1) {
      const x = ring[i] ?? null;
      const y = ring[size - 1 - i] ?? null;
      if (x === null) bye = y;
      else if (y === null) bye = x;
      else pairs.push(x < y ? [x, y] : [y, x]);
    }
    rounds.push({ pairs, bye });
    // Keep the first position fixed and rotate the rest one step.
    const last = ring.pop() ?? null;
    ring.splice(1, 0, last);
  }
  return rounds;
}

export function roundRobinMatchCount(n: number): number {
  return n < 2 ? 0 : (n * (n - 1)) / 2;
}

/**
 * A single-elimination bracket for `n` entrants. Rounds are 1-based; a slot
 * is the match's position in its round. Byes are folded away (rule 1).
 */
export function singleEliminationBracket(
  n: number,
  options: { readonly thirdPlace?: boolean } = {},
): DrawMatch[] {
  if (!Number.isInteger(n) || n < 2) return [];
  const lines = seedLines(bracketSize(n)).map((seed) => (seed <= n ? seed : null));
  return bracketFromLines(lines, options);
}

/**
 * A single-elimination bracket from a filled draw sheet: `lines[k]` is the
 * seed on line k + 1, or `null` for a bye (TASK-245: the USTA sheet,
 * `ustaDrawSheet`, is filled by other rules than `seedLines`). A seed facing a
 * bye is carried into round 2 (rule 1); two byes never face each other.
 * Slots keep their line position, so round 1's slot is its line pair.
 */
export function bracketFromLines(
  lines: readonly (number | null)[],
  options: { readonly thirdPlace?: boolean } = {},
): DrawMatch[] {
  const size = lines.length;
  if (size < 2 || (size & (size - 1)) !== 0) {
    throw new RangeError('a draw sheet has a power-of-two number of lines ≥ 2');
  }
  const matches: DrawMatch[] = [];
  // What leaves each position of the previous round: a seed who had a bye, or a winner.
  let carried: DrawSource[] = [];
  for (let slot = 0; slot < size / 2; slot += 1) {
    const top = lines[2 * slot] ?? null;
    const bottom = lines[2 * slot + 1] ?? null;
    if (top !== null && bottom !== null) {
      matches.push({
        round: 1,
        slot,
        a: { kind: 'seed', seed: top },
        b: { kind: 'seed', seed: bottom },
      });
      carried.push({ kind: 'winner', round: 1, slot });
    } else if (top !== null || bottom !== null) {
      carried.push({ kind: 'seed', seed: top ?? bottom ?? 0 });
    } else {
      throw new RangeError('two byes face each other');
    }
  }
  let round = 2;
  while (carried.length > 1) {
    const next: DrawSource[] = [];
    for (let slot = 0; slot < carried.length / 2; slot += 1) {
      const a = carried[2 * slot];
      const b = carried[2 * slot + 1];
      if (a === undefined || b === undefined) throw new Error('unbalanced bracket');
      matches.push({ round, slot, a, b });
      next.push({ kind: 'winner', round, slot });
    }
    carried = next;
    round += 1;
  }
  const final = matches.at(-1);
  if (options.thirdPlace === true && final !== undefined) {
    // Only when both finalists come out of a semifinal that was actually played.
    if (final.a.kind === 'winner' && final.b.kind === 'winner') {
      matches.push({
        round: final.round,
        slot: 1,
        a: { kind: 'loser', round: final.a.round, slot: final.a.slot },
        b: { kind: 'loser', round: final.b.round, slot: final.b.slot },
        thirdPlace: true,
      });
    }
  }
  return matches;
}

/** Seeds 1..n dealt into `pools` pools in snake order (1→A, 2→B, …, back again). */
export function snakePools(n: number, pools: number): number[][] {
  if (!Number.isInteger(pools) || pools < 1) return [];
  const out: number[][] = Array.from({ length: pools }, () => []);
  for (let seed = 1; seed <= n; seed += 1) {
    const lap = Math.floor((seed - 1) / pools);
    const offset = (seed - 1) % pools;
    const pool = lap % 2 === 0 ? offset : pools - 1 - offset;
    out[pool]?.push(seed);
  }
  return out;
}

/**
 * The knockout seed order after pools: every pool's winner, then every
 * runner-up, and so on, each in pool order. On the standard lines that crosses
 * the pools in the first knockout round (A1–B2 and B1–A2 for two pools;
 * A1–D2, D1–A2, B1–C2, C1–B2 for four), so no first knockout match is a
 * rematch of a pool match. That holds for two, four or eight pools with two
 * qualifiers; with another pool count byes can pair one pool's qualifiers
 * early, and the director reseeds by hand before the draw locks.
 */
export function crossPoolSeeds(pools: number, qualifiersPerPool: number): DrawSource[] {
  const seeds: DrawSource[] = [];
  for (let place = 1; place <= qualifiersPerPool; place += 1) {
    for (let pool = 0; pool < pools; pool += 1) seeds.push({ kind: 'pool_place', pool, place });
  }
  return seeds;
}

export interface PoolsKnockoutDraw {
  readonly pools: number[][];
  readonly poolRounds: RoundRobinRound[][];
  readonly knockout: DrawMatch[];
}

/**
 * Pools then single elimination: snake pools, a round robin in each, and a
 * bracket whose seed sources are pool places (`crossPoolSeeds`).
 */
export function poolsToKnockout(
  n: number,
  options: {
    readonly pools: number;
    readonly qualifiersPerPool: number;
    readonly thirdPlace?: boolean;
  },
): PoolsKnockoutDraw {
  const pools = snakePools(n, options.pools);
  const smallest = Math.min(...pools.map((pool) => pool.length));
  if (options.qualifiersPerPool < 1 || options.qualifiersPerPool > smallest) {
    throw new RangeError('qualifiers per pool must be between 1 and the smallest pool');
  }
  const sources = crossPoolSeeds(options.pools, options.qualifiersPerPool);
  const bracket = singleEliminationBracket(sources.length, {
    thirdPlace: options.thirdPlace ?? false,
  });
  const swap = (source: DrawSource): DrawSource =>
    source.kind === 'seed' ? (sources[source.seed - 1] ?? source) : source;
  return {
    pools,
    poolRounds: pools.map((pool) =>
      roundRobinRounds(pool.length).map((round) => ({
        pairs: round.pairs.map(([x, y]) => [pool[x - 1] ?? 0, pool[y - 1] ?? 0] as const),
        bye: round.bye === null ? null : (pool[round.bye - 1] ?? null),
      })),
    ),
    knockout: bracket.map((match): DrawMatch =>
      Object.assign({}, match, { a: swap(match.a), b: swap(match.b) }),
    ),
  };
}

/**
 * The idealised court time a division needs before publish (`TRN-6`): a lower
 * bound, never a promised finish — stage order, rest and overruns add to it.
 */
export function workloadEstimate(input: {
  readonly matches: number;
  readonly matchMinutes: number;
  readonly courts: number;
}): { readonly courtMinutes: number; readonly lowerBoundMinutes: number } {
  const courtMinutes = Math.max(0, input.matches) * Math.max(0, input.matchMinutes);
  const courts = Math.max(1, Math.floor(input.courts));
  return { courtMinutes, lowerBoundMinutes: Math.ceil(courtMinutes / courts) };
}
