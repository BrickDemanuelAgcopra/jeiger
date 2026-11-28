/**
 * Table tennis team ties — a team division's match played rubber by rubber
 * (`TRN-3`, `TRN-7`, `TRN-10`; TASK-245b, PRD §12 q1376, q1440–q1443).
 *
 * A table tennis team division names its system in its format settings
 * (`teamTie`), and each of its matches is a **tie**: an ordinary bracket or
 * pool match (`TournamentMatchService`) whose rubbers are rows of their own
 * (`tournament_tie_rubbers`, append-only). A rubber is recorded **in the
 * system's order** — only the next one is taken — and its score is read like
 * any table tennis match against the frozen ruleset (`validateTableTennisMatch`).
 * The tie's state is the pure `teamTieState` over the recorded winners: once a
 * team holds a majority (with `stopOnClinch`, ITTF §3.7.7.5, the default) the
 * remaining rubbers are **not played** and a rubber after the clinch is refused
 * (409 `tie_rubber_refused`, `rubber_after_clinch`); without it, once every
 * rubber is played.
 *
 * Every rubber is written under the match's write lock (`writeMatchCard`: the
 * division's `matchesLockKey`, then the match `FOR UPDATE`). When the rubber
 * decides the tie, the tie's result — the rubbers each team won, one `{a, b}`
 * row — is reported **in the same transaction through the normal path**, so the
 * other team confirms it, the bracket advances and a pool counts it as for any
 * match (q1376), and a dispute, ruling or correction is the match's. Staff, or a
 * player of either team, records a rubber until the tie's result is reported;
 * anybody who may see the match may read the tie. Recording asks
 * `tournaments_team_ties` in the actor's context.
 */

import { Injectable } from '@nestjs/common';
import {
  TournamentRulesetSettingsSchema,
  teamRubberStatuses,
  teamTieRubbersOf,
  teamTieState,
  validateTableTennisMatch,
  type MatchReport,
  type MatchSide,
  type TableTennisRuleset,
  type TeamTieSettings,
  type TournamentTieRubberInput,
  type TournamentTieView,
} from '@jeiger/contracts';

import { TournamentRejectedError } from './tournament.errors.js';
import { TournamentStore, type Db, type EntryRow } from './tournament.store.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import {
  TournamentMatchService,
  type MatchCardScope,
  type MatchCardWrite,
} from './tournament-match.service.js';
import { TournamentTieStore, type TieRubberRow } from './tournament-tie.store.js';

/** A tie's rules: the frozen table tennis ruleset and the division's system. */
interface TieRules {
  readonly rules: TableTennisRuleset;
  readonly tie: TeamTieSettings;
}

function tieRulesOf(scope: Pick<MatchCardScope, 'tournament' | 'division'>): TieRules {
  const parsed = TournamentRulesetSettingsSchema.safeParse(scope.tournament.rulesetSnapshot);
  const rules = parsed.success ? parsed.data : null;
  const tie = scope.division.formatSettings.teamTie;
  if (rules?.sport !== 'table_tennis' || scope.division.entryKind !== 'team' || tie === undefined) {
    throw new TournamentRejectedError('not_team_tie', 'This match is not a team tie.');
  }
  return { rules, tie };
}

/** The winners in playing order, a gap as `null` (the store's rows are in rubber order). */
export function tieResultsOf(rows: readonly Pick<TieRubberRow, 'rubber' | 'winnerSide'>[]) {
  const results: (MatchSide | null)[] = [];
  for (const row of rows) {
    while (results.length < row.rubber) results.push(null);
    results[row.rubber] = row.winnerSide;
  }
  return results;
}

/**
 * Why rubber `rubber` cannot be recorded now, or `null` (q1442): after the
 * clinch, before its turn, or already recorded.
 */
export function tieRubberProblem(
  tie: TeamTieSettings,
  results: readonly (MatchSide | null)[],
  rubber: number,
): 'rubber_after_clinch' | 'rubber_out_of_order' | 'rubber_recorded' | null {
  const rubbers = teamTieRubbersOf(tie.system).length;
  const state = teamTieState({ rubbers, results, stopOnClinch: tie.stopOnClinch });
  if (!state.ok) return 'rubber_out_of_order';
  if (state.next === null)
    return state.winner === null ? 'rubber_out_of_order' : 'rubber_after_clinch';
  if (rubber < state.next) return 'rubber_recorded';
  if (rubber > state.next) return 'rubber_out_of_order';
  return null;
}

/** The tie as the viewer sees it, from the system and the rubbers recorded so far. */
export function tieViewOf(input: {
  readonly matchId: string;
  readonly divisionId: string;
  readonly tie: TeamTieSettings;
  readonly sides: TournamentTieView['sides'];
  readonly rows: readonly TieRubberRow[];
  readonly writable: boolean;
}): TournamentTieView {
  const system = teamTieRubbersOf(input.tie.system);
  const results = tieResultsOf(input.rows);
  const state = teamTieState({
    rubbers: system.length,
    results,
    stopOnClinch: input.tie.stopOnClinch,
  });
  const statuses = teamRubberStatuses(system.length, results, state);
  const byIndex = new Map(input.rows.map((row) => [row.rubber, row]));
  const won = state.ok ? state.won : { a: 0, b: 0 };
  return {
    matchId: input.matchId,
    divisionId: input.divisionId,
    system: input.tie.system,
    stopOnClinch: input.tie.stopOnClinch,
    sides: input.sides,
    rubbers: system.map((rubber, index) => {
      const row = byIndex.get(index);
      return {
        index,
        kind: rubber.kind,
        a: rubber.a,
        b: rubber.b,
        status: statuses[index] ?? 'pending',
        outcome: row?.outcome ?? null,
        games: (row?.games ?? []).map((game) => ({ a: game.a, b: game.b })),
        winnerSide: row?.winnerSide ?? null,
        recordedAt: row?.createdAt.toISOString() ?? null,
      };
    }),
    won: { a: won.a, b: won.b },
    needed: Math.floor(system.length / 2) + 1,
    winner: state.ok ? state.winner : null,
    complete: state.ok && state.complete,
    canRecord: input.writable && state.ok && state.next !== null,
  };
}

@Injectable()
export class TournamentTieService {
  constructor(
    private readonly store: TournamentStore,
    private readonly matches: TournamentMatchService,
    private readonly ties: TournamentTieStore,
    private readonly gate: TournamentGate,
  ) {}

  /** The tie of a match, for anybody who may see the match. */
  async tie(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
  ): Promise<TournamentTieView> {
    const scope = await this.matches.readMatchCard(actor, tournamentId, matchId);
    const { tie } = tieRulesOf(scope);
    const db = this.store.pool;
    return this.view(db, scope, tie, await this.ties.rubbersOf(db, scope.match.id), scope.writable);
  }

  /** Records the next rubber; when it decides the tie, the tie's result is reported with it. */
  async record(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    input: TournamentTieRubberInput,
    now = new Date(),
  ): Promise<TournamentTieView> {
    // Read first, so a rubber after the clinch is named as such rather than as the match's
    // `transition` (its result is reported by then); the decision is taken again under the lock.
    const read = await this.matches.readMatchCard(actor, tournamentId, matchId);
    const { tie: readTie } = tieRulesOf(read);
    const before = tieRubberProblem(
      readTie,
      tieResultsOf(await this.ties.rubbersOf(this.store.pool, read.match.id)),
      input.rubber,
    );
    if (before === 'rubber_after_clinch') throw refused(before, input.rubber);
    await this.gate.assertFeatureOn(actor, 'tournaments_team_ties');
    return this.matches.writeMatchCard(
      actor,
      tournamentId,
      matchId,
      async (db, scope): Promise<MatchCardWrite<TournamentTieView>> => {
        const { rules, tie } = tieRulesOf(scope);
        const rows = await this.ties.rubbersOf(db, scope.match.id);
        const problem = tieRubberProblem(tie, tieResultsOf(rows), input.rubber);
        if (problem !== null) throw refused(problem, input.rubber);
        const report: MatchReport = {
          outcome: input.outcome,
          games: input.games,
          winner: input.winner,
        };
        const verdict = validateTableTennisMatch(rules, report);
        if (!verdict.ok) {
          throw new TournamentRejectedError(
            'invalid_score',
            'That score is not possible under this tournament’s rules.',
            {
              problem: verdict.problem,
              rubber: input.rubber,
              ...(verdict.game === undefined ? {} : { game: verdict.game }),
            },
          );
        }
        const row = await this.ties.insert(db, {
          matchId: scope.match.id,
          rubber: input.rubber,
          outcome: verdict.outcome,
          games: input.games,
          winnerSide: verdict.winner,
          actorUserId: actor.userId,
        });
        if (row === null) throw refused('rubber_recorded', input.rubber);
        await this.store.insertAudit(db, {
          tournamentId: scope.tournament.id,
          actorUserId: actor.userId,
          action: 'tie_rubber_recorded',
          detail: {
            divisionId: scope.division.id,
            matchId: scope.match.id,
            rubber: input.rubber,
            winnerSide: verdict.winner,
          },
        });
        const all = [...rows, row];
        const rubbers = teamTieRubbersOf(tie.system).length;
        const state = teamTieState({
          rubbers,
          results: tieResultsOf(all),
          stopOnClinch: tie.stopOnClinch,
        });
        // The tie is decided once nothing is left to play: a clinch, or every rubber.
        const decided = state.ok && state.complete && state.winner !== null;
        const tieReport: MatchReport | null =
          decided && state.ok
            ? {
                outcome: 'played',
                games: [{ a: state.won.a, b: state.won.b }],
                winner: state.winner,
              }
            : null;
        const value = await this.view(db, scope, tie, all, tieReport === null);
        return { value, report: tieReport };
      },
      now,
    );
  }

  private async view(
    db: Db,
    scope: MatchCardScope,
    tie: TeamTieSettings,
    rows: readonly TieRubberRow[],
    writable: boolean,
  ): Promise<TournamentTieView> {
    const entries = await this.store.entriesOfDivision(db, scope.division.id);
    const ref = (id: string | null): { id: string; displayName: string } | null => {
      if (id === null) return null;
      const entry: EntryRow | undefined = entries.find((candidate) => candidate.id === id);
      return { id, displayName: entry?.displayName ?? 'Former team' };
    };
    return tieViewOf({
      matchId: scope.match.id,
      divisionId: scope.division.id,
      tie,
      sides: { a: ref(scope.match.entryA), b: ref(scope.match.entryB) },
      rows,
      writable,
    });
  }
}

function refused(
  problem: 'rubber_after_clinch' | 'rubber_out_of_order' | 'rubber_recorded',
  rubber: number,
): TournamentRejectedError {
  const message =
    problem === 'rubber_after_clinch'
      ? 'The tie is already won; the rest of its rubbers are not played.'
      : problem === 'rubber_recorded'
        ? 'That rubber is already recorded.'
        : 'Rubbers are recorded in order; record the next one first.';
  return new TournamentRejectedError('tie_rubber_refused', message, { problem, rubber });
}
