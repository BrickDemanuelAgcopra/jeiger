/**
 * Golf match play — the card of a knockout match (`TRN-10`; TASK-247b, PRD §12
 * q1408–q1410).
 *
 * A golf division drawn as `single_elimination` under a ruleset with
 * `matchPlay` plays ordinary bracket matches (`TournamentMatchService`): drawn,
 * scheduled, called, reported, confirmed and advanced like any sport's. What
 * golf adds is the **card**: each side's players (one in singles, two in
 * four-ball), their Handicap Index **as entered** (q1356), and gross strokes per
 * hole. The strokes each receives are the ruleset's Appendix C allowance of the
 * **difference** from the lowest Course Handicap (`matchPlayStrokes`), and the
 * match's state is the pure `golfMatchDecision` — holes up ("3&2", "1 up"), then
 * the halved-match rule (extra holes, or the better seed).
 *
 * The card is written under the match's write lock (`writeMatchCard`), from the
 * version read (`scorecard_stale` on a lost race). When the card decides the
 * match, the result — the holes each side won, one `{a, b}` row — is reported
 * in the same transaction through the normal path, so the other side confirms
 * it as any result (q1410). Staff, or a player of either side, may write it
 * until a result is reported; anybody who may see the match may read it.
 */

import { Injectable } from '@nestjs/common';
import {
  GOLF_HANDICAP_INDEX_MIN,
  TournamentRulesetSettingsSchema,
  golfCoursePar,
  golfMatchAllowanceOf,
  golfMatchCompetitionOf,
  golfMatchDecision,
  matchPlayStrokes,
  type GolfCourse,
  type GolfMatchCardPlayerInput,
  type GolfMatchDecision,
  type GolfMatchPlay,
  type GolfMatchPlayCompetition,
  type GolfRuleset,
  type MatchReport,
  type TournamentGolfMatchCardInput,
  type TournamentGolfMatchCardView,
} from '@jeiger/contracts';

import { TournamentRejectedError } from './tournament.errors.js';
import { TournamentStore, type Db, type EntryRow } from './tournament.store.js';
import type { TournamentActor } from './tournament-gate.service.js';
import { TournamentGolfMatchStore, type GolfMatchCardRow } from './tournament-golf-match.store.js';
import {
  TournamentMatchService,
  type MatchCardScope,
  type MatchCardWrite,
} from './tournament-match.service.js';
import { TournamentScorecardStore } from './tournament-scorecard.store.js';

/** A golf knockout's rules: the snapshot, its match play, and the competition this division plays. */
interface MatchPlayRules {
  readonly rules: GolfRuleset;
  readonly play: GolfMatchPlay;
  readonly competition: GolfMatchPlayCompetition;
  readonly allowance: number;
}

function matchPlayRulesOf(scope: MatchCardScope): MatchPlayRules {
  const parsed = TournamentRulesetSettingsSchema.safeParse(scope.tournament.rulesetSnapshot);
  const rules = parsed.success ? parsed.data : null;
  if (
    rules?.sport !== 'golf' ||
    rules.matchPlay === undefined ||
    scope.division.format !== 'single_elimination'
  ) {
    throw new TournamentRejectedError(
      'not_match_play',
      'This match is not a golf match-play match.',
    );
  }
  const competition = golfMatchCompetitionOf(scope.division.entryKind);
  return {
    rules,
    play: rules.matchPlay,
    competition,
    allowance: golfMatchAllowanceOf(rules.matchPlay, competition),
  };
}

/** The side whose entry was drawn with the better (lower) seed; side a when neither or both tie. */
export function betterSeedSide(seedA: number | null, seedB: number | null): 'a' | 'b' {
  if (seedB !== null && (seedA === null || seedB < seedA)) return 'b';
  return 'a';
}

/** Why a card cannot be stored under these rules and this course, or `null`. */
export function golfMatchCardProblem(
  rules: Pick<GolfRuleset, 'maxHandicapIndex'> & { readonly matchPlay: GolfMatchPlay },
  competition: GolfMatchPlayCompetition,
  course: Pick<GolfCourse, 'holes'>,
  card: Pick<TournamentGolfMatchCardInput, 'a' | 'b'>,
): string | null {
  const players = competition === 'four_ball' ? 2 : 1;
  if (card.a.length !== players || card.b.length !== players) return 'players_mismatch';
  const all = [...card.a, ...card.b];
  const length = all[0]?.holes.length ?? 0;
  const most = course.holes.length * (rules.matchPlay.halvedMatch === 'extra_holes' ? 2 : 1);
  if (all.some((player) => player.holes.length !== length) || length > most) {
    return 'holes_mismatch';
  }
  for (const player of all) {
    const index = player.handicapIndex;
    if (Math.abs(index * 10 - Math.round(index * 10)) > 1e-9) return 'index_tenths';
    if (index > rules.maxHandicapIndex) return 'index_over_max';
    if (index < GOLF_HANDICAP_INDEX_MIN) return 'index_below_min';
  }
  return null;
}

/** The strokes each player receives and the match's state, from the card as stored. */
export function golfMatchCardState(
  course: GolfCourse,
  play: GolfMatchPlay,
  allowance: number,
  a: readonly GolfMatchCardPlayerInput[],
  b: readonly GolfMatchCardPlayerInput[],
  betterSeed: 'a' | 'b',
): {
  readonly strokesA: number[];
  readonly strokesB: number[];
  readonly decision: GolfMatchDecision;
} {
  const strokes = matchPlayStrokes(
    [...a, ...b].map((player) => player.handicapIndex),
    course,
    allowance,
  );
  const strokesA = strokes.slice(0, a.length);
  const strokesB = strokes.slice(a.length);
  const decision = golfMatchDecision(
    course,
    a.map((player, index) => ({ holes: player.holes, strokes: strokesA[index] ?? 0 })),
    b.map((player, index) => ({ holes: player.holes, strokes: strokesB[index] ?? 0 })),
    play.halvedMatch,
    betterSeed,
  );
  return { strokesA, strokesB, decision };
}

/** One side's players on the wire, with the strokes each receives. */
function playersView(
  side: readonly GolfMatchCardPlayerInput[],
  strokes: readonly number[] | undefined,
): TournamentGolfMatchCardView['sides']['a']['players'] {
  return side.map((player, index) => ({
    handicapIndex: player.handicapIndex,
    source: player.source,
    date: player.date,
    strokes: strokes?.[index] ?? 0,
    holes: [...player.holes],
  }));
}

@Injectable()
export class TournamentGolfMatchService {
  constructor(
    private readonly store: TournamentStore,
    private readonly matches: TournamentMatchService,
    private readonly cards: TournamentScorecardStore,
    private readonly golf: TournamentGolfMatchStore,
  ) {}

  /** The card of a match, for staff and both sides. */
  async card(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
  ): Promise<TournamentGolfMatchCardView> {
    const scope = await this.matches.readMatchCard(actor, tournamentId, matchId);
    const rules = matchPlayRulesOf(scope);
    const db = this.store.pool;
    const [course, row] = await Promise.all([
      this.cards.courseOf(db, scope.division.id),
      this.golf.cardOf(db, scope.match.id),
    ]);
    return this.view(db, scope, rules, course, row, scope.writable);
  }

  /** Records the card; when it decides the match, the result is reported with it. */
  async record(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    input: TournamentGolfMatchCardInput,
  ): Promise<TournamentGolfMatchCardView> {
    return this.matches.writeMatchCard(
      actor,
      tournamentId,
      matchId,
      async (db, scope): Promise<MatchCardWrite<TournamentGolfMatchCardView>> => {
        const rules = matchPlayRulesOf(scope);
        const course = await this.cards.courseOf(db, scope.division.id);
        if (course === null) {
          throw new TournamentRejectedError('course_required', 'Set the division’s course first.');
        }
        const problem = golfMatchCardProblem(
          { maxHandicapIndex: rules.rules.maxHandicapIndex, matchPlay: rules.play },
          rules.competition,
          course,
          input,
        );
        if (problem !== null) {
          throw new TournamentRejectedError('invalid_scorecard', 'This card breaks the rules.', {
            problem,
          });
        }
        const row = await this.golf.write(db, {
          matchId: scope.match.id,
          tournamentId: scope.tournament.id,
          divisionId: scope.division.id,
          a: input.a,
          b: input.b,
          version: input.version,
          recordedBy: actor.userId,
        });
        if (row === null) {
          throw new TournamentRejectedError(
            'scorecard_stale',
            'This card changed since you read it; read it again.',
            { matchId },
          );
        }
        await this.store.insertAudit(db, {
          tournamentId: scope.tournament.id,
          actorUserId: actor.userId,
          action: 'golf_match_card_recorded',
          detail: { divisionId: scope.division.id, matchId, version: row.version },
        });
        const seeds = await this.seedsOf(db, scope);
        const { decision } = golfMatchCardState(
          course,
          rules.play,
          rules.allowance,
          row.a,
          row.b,
          betterSeedSide(seeds.a, seeds.b),
        );
        const report: MatchReport | null =
          decision.winner === null
            ? null
            : {
                outcome: 'played',
                games: [{ a: decision.holesWon.a, b: decision.holesWon.b }],
                winner: decision.winner,
              };
        const value = await this.view(db, scope, rules, course, row, report === null);
        return { value, report };
      },
    );
  }

  private async seedsOf(
    db: Db,
    scope: MatchCardScope,
  ): Promise<{ readonly a: number | null; readonly b: number | null }> {
    const entries = await this.store.entriesOfDivision(db, scope.division.id);
    const seedOf = (id: string | null): number | null =>
      id === null ? null : (entries.find((entry) => entry.id === id)?.seed ?? null);
    return { a: seedOf(scope.match.entryA), b: seedOf(scope.match.entryB) };
  }

  private async view(
    db: Db,
    scope: MatchCardScope,
    rules: MatchPlayRules,
    course: GolfCourse | null,
    row: GolfMatchCardRow | null,
    canRecord: boolean,
  ): Promise<TournamentGolfMatchCardView> {
    const entries = await this.store.entriesOfDivision(db, scope.division.id);
    const ref = (id: string | null): { id: string; displayName: string } | null => {
      if (id === null) return null;
      const entry: EntryRow | undefined = entries.find((candidate) => candidate.id === id);
      return { id, displayName: entry?.displayName ?? 'Former player' };
    };
    const seeds = await this.seedsOf(db, scope);
    const a = row?.a ?? [];
    const b = row?.b ?? [];
    const state =
      course === null || row === null
        ? null
        : golfMatchCardState(
            course,
            rules.play,
            rules.allowance,
            a,
            b,
            betterSeedSide(seeds.a, seeds.b),
          );
    const decision = state?.decision ?? null;
    return {
      matchId: scope.match.id,
      divisionId: scope.division.id,
      competition: rules.competition,
      allowancePercent: rules.allowance,
      halvedMatch: rules.play.halvedMatch,
      course:
        course === null
          ? null
          : {
              name: course.name,
              tee: course.tee,
              courseRating: course.courseRating,
              slopeRating: course.slopeRating,
              par: golfCoursePar(course),
              holes: course.holes.map((hole) => ({ par: hole.par, strokeIndex: hole.strokeIndex })),
            },
      sides: {
        a: { entry: ref(scope.match.entryA), players: playersView(a, state?.strokesA) },
        b: { entry: ref(scope.match.entryB), players: playersView(b, state?.strokesB) },
      },
      holes: [...(decision?.round.holes ?? [])],
      up: decision?.round.up ?? 0,
      thru: decision?.round.thru ?? 0,
      extraHoles: decision?.extraHoles ?? 0,
      holesWon: decision?.holesWon ?? { a: 0, b: 0 },
      winner: decision?.winner ?? null,
      result: decision?.round.result ?? null,
      decidedBy: decision?.decidedBy ?? null,
      version: row?.version ?? 0,
      recordedAt: row?.recordedAt?.toISOString() ?? null,
      canRecord,
    };
  }
}
