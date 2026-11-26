/**
 * A division's draw as rows, from the pure engine (`TRN-3`; TASK-244b).
 *
 * `@jeiger/contracts`' generators answer in seed numbers; this turns their answer
 * into the stages and matches the lock writes, and decides the seed order. No
 * logic of the engine is repeated here: a bye is still never a match, and every
 * pair still meets once.
 *
 * **Seeds.** A manual seed set by the organizer comes first, in its order; every
 * other confirmed entry follows in registration order (`TRN-3`, "seeding manual
 * or by a frozen rating snapshot" — the rating snapshot arrives with TASK-247).
 */

import {
  poolsToKnockout,
  roundRobinRounds,
  singleEliminationBracket,
  type DrawMatch,
  type DrawSource,
  type RoundRobinRound,
  type TournamentFormat,
  type TournamentFormatSettings,
  type TournamentStageKind,
  type TournamentStageStatus,
} from '@jeiger/contracts';

export interface PlannedMatch {
  readonly pool: number | null;
  readonly round: number;
  readonly slot: number;
  readonly sourceA: DrawSource;
  readonly sourceB: DrawSource;
  readonly thirdPlace: boolean;
}

export interface PlannedStage {
  readonly ordinal: number;
  readonly kind: TournamentStageKind;
  readonly status: TournamentStageStatus;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly matches: readonly PlannedMatch[];
}

export interface SeedCandidate {
  readonly id: string;
  readonly seed: number | null;
  readonly createdAt: Date;
}

function byRegistration(a: SeedCandidate, b: SeedCandidate): number {
  return a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
}

/** Entry ids in draw-seed order: index 0 is seed 1. */
export function seedOrder(entries: readonly SeedCandidate[]): string[] {
  const seeded = entries
    .filter((entry) => entry.seed !== null)
    .toSorted((a, b) => (a.seed ?? 0) - (b.seed ?? 0) || byRegistration(a, b));
  const unseeded = entries.filter((entry) => entry.seed === null).toSorted(byRegistration);
  return [...seeded, ...unseeded].map((entry) => entry.id);
}

/** The entry a source names when the draw is made: a seed's, or nobody yet. */
export function entryOfSource(source: DrawSource, order: readonly string[]): string | null {
  return source.kind === 'seed' ? (order[source.seed - 1] ?? null) : null;
}

const seedSource = (seed: number): DrawSource => ({ kind: 'seed', seed });

function roundRobinMatches(
  rounds: readonly RoundRobinRound[],
  pool: number | null,
): PlannedMatch[] {
  return rounds.flatMap((round, index) =>
    round.pairs.map(([a, b], slot): PlannedMatch => ({
      pool,
      round: index + 1,
      slot,
      sourceA: seedSource(a),
      sourceB: seedSource(b),
      thirdPlace: false,
    })),
  );
}

function bracketMatches(matches: readonly DrawMatch[]): PlannedMatch[] {
  return matches.map((match) => ({
    pool: null,
    round: match.round,
    slot: match.slot,
    sourceA: match.a,
    sourceB: match.b,
    thirdPlace: match.thirdPlace === true,
  }));
}

/**
 * The stages a division of `n` confirmed entries draws into. Throws the
 * engine's `RangeError` when pool settings cannot hold `n` (the caller refuses).
 */
export function planDivisionDraw(
  format: TournamentFormat,
  settings: TournamentFormatSettings,
  n: number,
): PlannedStage[] {
  switch (format) {
    case 'round_robin':
      return [
        {
          ordinal: 1,
          kind: 'round_robin',
          status: 'generated',
          settings: {},
          matches: roundRobinMatches(roundRobinRounds(n), null),
        },
      ];
    case 'single_elimination':
      return [
        {
          ordinal: 1,
          kind: 'single_elimination',
          status: 'generated',
          settings: { thirdPlace: settings.thirdPlace },
          matches: bracketMatches(singleEliminationBracket(n, { thirdPlace: settings.thirdPlace })),
        },
      ];
    case 'pools_knockout': {
      if (settings.pools === null || settings.qualifiersPerPool === null) {
        throw new RangeError('a pools division names its pools and qualifiers');
      }
      const draw = poolsToKnockout(n, {
        pools: settings.pools,
        qualifiersPerPool: settings.qualifiersPerPool,
        thirdPlace: settings.thirdPlace,
      });
      return [
        {
          ordinal: 1,
          kind: 'pools',
          status: 'generated',
          settings: { pools: draw.pools },
          matches: draw.poolRounds.flatMap((rounds, pool) => roundRobinMatches(rounds, pool)),
        },
        {
          ordinal: 2,
          kind: 'single_elimination',
          // Its entrants are pool places, known only once the pools are played.
          status: 'pending',
          settings: {
            qualifiersPerPool: settings.qualifiersPerPool,
            thirdPlace: settings.thirdPlace,
          },
          matches: bracketMatches(draw.knockout),
        },
      ];
    }
  }
}
