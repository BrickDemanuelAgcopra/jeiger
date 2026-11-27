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
 *
 * **TASK-245a.** A `double_elimination` division is one stage of
 * `doubleEliminationBracket`'s matches, each with its bracket (q1375); a
 * single-elimination division with `seeding: usta` is drawn on the USTA sheet
 * (`ustaDrawSheet`), its organizer-set seeds counted against `ustaMaxSeeds` and
 * the lot's seed stored in the stage's settings, so the sheet can be drawn
 * again from what is stored (q1374).
 *
 * **TASK-248.** A `swiss` division draws one empty stage holding its rounds,
 * bye score and tie-breaks (`SwissStageSettings`); its rounds are paired later,
 * one at a time (q1396).
 */

import {
  doubleEliminationBracket,
  grandFinalResetOf,
  poolsToKnockout,
  roundRobinRounds,
  seedingOf,
  singleEliminationBracket,
  ustaDrawSheet,
  ustaMaxSeeds,
  type DrawMatch,
  type DrawSource,
  type EliminationMatch,
  type RoundRobinRound,
  type RotatingStageSettings,
  type SwissStageSettings,
  type TournamentFormat,
  type TournamentFormatSettings,
  type TournamentMatchBracket,
  type TournamentStageKind,
  type TournamentStageStatus,
} from '@jeiger/contracts';

export interface PlannedMatch {
  readonly pool: number | null;
  /** A double elimination's bracket (q1375); `null` for every other stage. */
  readonly bracket: TournamentMatchBracket | null;
  readonly round: number;
  readonly slot: number;
  readonly sourceA: DrawSource;
  readonly sourceB: DrawSource;
  readonly thirdPlace: boolean;
}

/**
 * What the draw needs beyond the format: how many entries the organizer seeded
 * (the USTA sheet seeds exactly those) and the seed of the lot.
 */
export interface DrawOptions {
  readonly seeded: number;
  readonly lotSeed: string;
}

/** Why a USTA draw cannot seed `seeded` of `n` entries, or `null` when it can (q1374). */
export function ustaSeedProblem(n: number, seeded: number): { readonly max: number } | null {
  const max = ustaMaxSeeds(n);
  const powerOfTwo = seeded === 0 || (seeded & (seeded - 1)) === 0;
  return seeded > max || !powerOfTwo ? { max } : null;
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
      bracket: null,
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
    bracket: null,
    round: match.round,
    slot: match.slot,
    sourceA: match.a,
    sourceB: match.b,
    thirdPlace: match.thirdPlace === true,
  }));
}

function eliminationMatches(matches: readonly EliminationMatch[]): PlannedMatch[] {
  return matches.map((match) => ({
    pool: null,
    bracket: match.bracket,
    round: match.round,
    slot: match.slot,
    sourceA: match.a,
    sourceB: match.b,
    thirdPlace: false,
  }));
}

/** A single-elimination stage: the seed lines, or the USTA sheet (q1374). */
function singleEliminationStage(
  settings: TournamentFormatSettings,
  n: number,
  options: DrawOptions,
): PlannedStage {
  if (seedingOf(settings) === 'usta') {
    if (ustaSeedProblem(n, options.seeded) !== null) {
      throw new RangeError('a USTA draw seeds a power of two within ustaMaxSeeds');
    }
    const sheet = ustaDrawSheet(n, {
      seeds: options.seeded,
      lotSeed: options.lotSeed,
      thirdPlace: settings.thirdPlace,
    });
    return {
      ordinal: 1,
      kind: 'single_elimination',
      status: 'generated',
      settings: {
        thirdPlace: settings.thirdPlace,
        seeding: 'usta',
        seeds: options.seeded,
        lotSeed: options.lotSeed,
        lines: sheet.lines,
      },
      matches: bracketMatches(sheet.matches),
    };
  }
  return {
    ordinal: 1,
    kind: 'single_elimination',
    status: 'generated',
    settings: { thirdPlace: settings.thirdPlace },
    matches: bracketMatches(singleEliminationBracket(n, { thirdPlace: settings.thirdPlace })),
  };
}

/**
 * The stages a division of `n` confirmed entries draws into. Throws the
 * engine's `RangeError` when pool settings cannot hold `n`, or a USTA draw
 * cannot seed `options.seeded` (the caller refuses).
 */
export function planDivisionDraw(
  format: TournamentFormat,
  settings: TournamentFormatSettings,
  n: number,
  options: DrawOptions = { seeded: 0, lotSeed: '' },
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
      return [singleEliminationStage(settings, n, options)];
    case 'double_elimination': {
      const reset = grandFinalResetOf(settings);
      return [
        {
          ordinal: 1,
          kind: 'double_elimination',
          status: 'generated',
          settings: { grandFinalReset: reset },
          matches: eliminationMatches(doubleEliminationBracket(n, { reset })),
        },
      ];
    }
    // TASK-247 (q1388): golf and bowling draw no matches — the entries' cards feed a
    // leaderboard (`TournamentScorecardService`), so the lock writes no stage.
    case 'aggregate':
      return [];
    // TASK-248 (q1396): a Swiss stage is written empty — the organizer pairs each round once the
    // one before is final (`TournamentSwissService.pairRound`), from the scores as they stand.
    case 'swiss': {
      if (settings.swiss === undefined) throw new RangeError('a Swiss division names its rounds');
      const stage: SwissStageSettings = {
        rounds: settings.swiss.rounds,
        byeScore: settings.swiss.byeScore,
        tiebreaks: [...settings.swiss.tiebreaks],
        roundsPaired: 0,
        byes: [],
      };
      return [{ ordinal: 1, kind: 'swiss', status: 'generated', settings: stage, matches: [] }];
    }
    // TASK-248a (q1420): a rotating-partner stage is written empty too — the organizer generates
    // each round once the one before is final (`TournamentRotatingService.generateRound`).
    case 'rotating_partners': {
      if (settings.rotating === undefined) {
        throw new RangeError('a rotating-partner division names its rounds');
      }
      const stage: RotatingStageSettings = {
        rounds: settings.rotating.rounds,
        courts: settings.rotating.courts,
        roundsPaired: 0,
        sitOuts: [],
      };
      return [
        {
          ordinal: 1,
          kind: 'rotating_partners',
          status: 'generated',
          settings: stage,
          matches: [],
        },
      ];
    }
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
