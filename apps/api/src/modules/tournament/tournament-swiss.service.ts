/**
 * Swiss divisions: pairing a round and reading the standings (`TRN-3`;
 * TASK-248, PDD §8.14 "Swiss", PRD §12 q1396–q1398).
 *
 * The lock draws a Swiss division as **one empty stage** holding its rounds,
 * bye score and tie-breaks (`SwissStageSettings`). The organizer or a director
 * then pairs each round once every match of the rounds before is final or
 * void: the pure engine (`pairSwissRound`) reads the final games and the byes
 * so far, and the round is written as ordinary matches (round = the Swiss
 * round, sources the entries' draw seeds, so `planSeats` never moves them) and
 * its bye onto the stage. Everything else — scoring, confirming, disputes,
 * courts — is the match machinery's, unchanged.
 *
 * **A pairing stands once written (q1397).** A correction to an earlier round
 * changes the scores the next pairing reads, never a round already paired —
 * the Swiss rule that a published pairing is not redone.
 *
 * Every pairing runs under the division's matches lock (`matchesLockKey`) —
 * the same lock a result takes — so a result finishing the round and a pairing
 * cannot interleave, and a second press finds the round already paired
 * (`swiss_round_not_ready`). No `@Requires()` on the route: the organizer
 * passes `assertMayRun` (the completion grant), the run routes' reasoning.
 */

import { Injectable } from '@nestjs/common';
import {
  SwissStageSettingsSchema,
  pairSwissRound,
  swissStandings,
  type FlagContext,
  type SwissGame,
  type SwissHistory,
  type SwissPlayer,
  type SwissStageSettings,
  type TournamentSwissView,
} from '@jeiger/contracts';

import { TournamentRejectedError } from './tournament.errors.js';
import {
  TournamentStore,
  type Db,
  type DivisionRow,
  type EntryRow,
  type StageRow,
  type TournamentRow,
} from './tournament.store.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import {
  TournamentMatchStore,
  matchesLockKey,
  type ScoredMatchRow,
} from './tournament-match.store.js';

const RUNNING: ReadonlySet<string> = new Set(['draw_locked', 'live']);
const LEFT: ReadonlySet<EntryRow['admission']> = new Set(['withdrawn', 'disqualified']);

const notFound = (): TournamentRejectedError =>
  new TournamentRejectedError('not_found', 'No such Swiss division.');

/** Every final game of a Swiss stage's matches, and the byes on the stage. */
export function swissHistoryOf(
  rows: readonly ScoredMatchRow[],
  settings: SwissStageSettings,
): SwissHistory {
  const games: SwissGame[] = rows.flatMap((row) =>
    row.status === 'final' && row.winnerSide !== null && row.entryA !== null && row.entryB !== null
      ? [{ a: row.entryA, b: row.entryB, winner: row.winnerSide }]
      : [],
  );
  return { games, byes: settings.byes.map((bye) => bye.entryId) };
}

/** Entries that were drawn (they hold a draw seed), as the engine reads them. */
export function swissPlayersOf(entries: readonly EntryRow[]): SwissPlayer[] {
  return entries.flatMap((entry) =>
    entry.seed === null ? [] : [{ id: entry.id, seed: entry.seed }],
  );
}

/**
 * The organizer (asked the run gate, so the completion grant applies) or a
 * director with the sport's flags on in their own context; anybody else 404.
 */
export async function assertTournamentDirector(
  store: TournamentStore,
  gate: TournamentGate,
  db: Db,
  actor: TournamentActor,
  tournament: TournamentRow,
): Promise<void> {
  if (tournament.organizerUserId === actor.userId) {
    await gate.assertMayRun(actor, tournament);
    return;
  }
  const row = (await store.staffOf(db, tournament.id)).find(
    (staff) => staff.userId === actor.userId,
  );
  if (row?.role !== 'director' || !(await gate.sportIsOn(tournament.sport, actor.flags))) {
    throw new TournamentRejectedError('not_found', 'No such tournament.');
  }
}

/** Every match of the paired rounds is final or void. */
function roundsSettled(rows: readonly ScoredMatchRow[]): boolean {
  return rows.every((row) => row.status === 'final' || row.status === 'void');
}

interface SwissScope {
  readonly stage: StageRow;
  readonly settings: SwissStageSettings;
}

@Injectable()
export class TournamentSwissService {
  constructor(
    private readonly store: TournamentStore,
    private readonly matches: TournamentMatchStore,
    private readonly gate: TournamentGate,
  ) {}

  /** The organizer or a director pairs the next round (see the file's comment). */
  async pairRound(
    actor: TournamentActor,
    tournamentId: string,
    divisionId: string,
  ): Promise<TournamentSwissView> {
    return this.store.transaction(async (db) => {
      const tournament = await this.store.tournamentById(db, tournamentId);
      if (tournament === null || tournament.status === 'draft') throw notFound();
      await assertTournamentDirector(this.store, this.gate, db, actor, tournament);
      await this.gate.assertFeatureOn(actor, 'tournaments_swiss');
      if (!RUNNING.has(tournament.status)) {
        throw new TournamentRejectedError('transition', 'The tournament is not being played.', {
          status: tournament.status,
        });
      }
      const division = await this.store.divisionById(db, tournamentId, divisionId);
      if (division === null) throw notFound();
      await this.store.advisoryLock(db, matchesLockKey(division.id));
      const { stage, settings } = await this.scope(db, tournament, division);
      const rows = (await this.matches.matchesOfDivision(db, division.id)).filter(
        (row) => row.stageId === stage.id,
      );
      if (settings.roundsPaired >= settings.rounds) {
        throw new TournamentRejectedError('swiss_round_not_ready', 'Every round is paired.', {
          rounds: settings.rounds,
        });
      }
      if (!roundsSettled(rows)) {
        throw new TournamentRejectedError(
          'swiss_round_not_ready',
          'Every match of the round before must be final first.',
          { open: rows.filter((row) => row.status !== 'final' && row.status !== 'void').length },
        );
      }
      const entries = await this.store.entriesOfDivision(db, division.id);
      const playing = swissPlayersOf(entries.filter((entry) => entry.admission === 'confirmed'));
      if (playing.length < 2) {
        throw new TournamentRejectedError(
          'swiss_round_not_ready',
          'A round needs two entries still playing.',
          { playing: playing.length },
        );
      }
      const pairing = pairSwissRound({
        players: playing,
        history: swissHistoryOf(rows, settings),
        byeScore: settings.byeScore,
      });
      const round = settings.roundsPaired + 1;
      const seedOf = new Map(playing.map((player) => [player.id, player.seed] as const));
      await this.store.insertMatches(
        db,
        stage.id,
        pairing.pairs.map(([a, b], slot) => ({
          pool: null,
          bracket: null,
          round,
          slot,
          entryA: a,
          entryB: b,
          sourceA: { kind: 'seed', seed: seedOf.get(a) ?? 1 },
          sourceB: { kind: 'seed', seed: seedOf.get(b) ?? 1 },
          thirdPlace: false,
        })),
      );
      const next: SwissStageSettings = {
        ...settings,
        roundsPaired: round,
        byes:
          pairing.bye === null
            ? settings.byes
            : [...settings.byes, { round, entryId: pairing.bye }],
      };
      await this.matches.setStageSettings(db, stage.id, next);
      if (stage.status === 'complete') await this.matches.setStageStatus(db, stage.id, 'generated');
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'swiss_round_paired',
        detail: {
          divisionId,
          round,
          pairs: pairing.pairs.length,
          bye: pairing.bye,
          rematches: pairing.rematches,
        },
      });
      return this.viewOf(db, division, next, stage.id, entries);
    });
  }

  /**
   * A Swiss division's rounds, byes and standings (`GET …/swiss`). Public, with
   * the public pages' rule: a draft, or a sport switched off for the visitor,
   * is a 404.
   */
  async view(
    tournamentId: string,
    divisionId: string,
    flags: FlagContext,
  ): Promise<TournamentSwissView> {
    const db = this.store.pool;
    const tournament = await this.store.tournamentById(db, tournamentId);
    if (tournament === null || tournament.status === 'draft') throw notFound();
    if (!(await this.gate.sportIsOn(tournament.sport, flags))) throw notFound();
    const division = await this.store.divisionById(db, tournamentId, divisionId);
    if (division === null) throw notFound();
    if (division.format !== 'swiss') {
      throw new TournamentRejectedError('not_swiss', 'This division is not Swiss.');
    }
    const stage = (await this.store.stagesOf(db, division.id)).find((row) => row.kind === 'swiss');
    const entries = await this.store.entriesOfDivision(db, division.id);
    if (stage === undefined) {
      // Not drawn yet: the settings the division will draw with, nothing paired.
      const swiss = division.formatSettings.swiss;
      if (swiss === undefined) throw notFound();
      const settings: SwissStageSettings = { ...swiss, roundsPaired: 0, byes: [] };
      return this.viewOf(db, division, settings, null, entries);
    }
    const settings = SwissStageSettingsSchema.parse(await this.matches.stageSettings(db, stage.id));
    return this.viewOf(db, division, settings, stage.id, entries);
  }

  /* -------------------------------------------------------------- helpers */

  private async scope(
    db: Db,
    tournament: TournamentRow,
    division: DivisionRow,
  ): Promise<SwissScope> {
    if (division.format !== 'swiss') {
      throw new TournamentRejectedError('not_swiss', 'This division is not Swiss.');
    }
    const stage = (await this.store.stagesOf(db, division.id)).find((row) => row.kind === 'swiss');
    if (stage === undefined) {
      throw new TournamentRejectedError('transition', 'The draw is not locked yet.', {
        status: tournament.status,
      });
    }
    const settings = SwissStageSettingsSchema.parse(await this.matches.stageSettings(db, stage.id));
    return { stage, settings };
  }

  private async viewOf(
    db: Db,
    division: DivisionRow,
    settings: SwissStageSettings,
    stageId: string | null,
    entries: readonly EntryRow[],
  ): Promise<TournamentSwissView> {
    const rows =
      stageId === null
        ? []
        : (await this.matches.matchesOfDivision(db, division.id)).filter(
            (row) => row.stageId === stageId,
          );
    const names = new Map(entries.map((entry) => [entry.id, entry.displayName] as const));
    const left = new Set(entries.filter((entry) => LEFT.has(entry.admission)).map((e) => e.id));
    const players = swissPlayersOf(entries);
    const settled = roundsSettled(rows);
    const standings = swissStandings({
      players,
      history: swissHistoryOf(rows, settings),
      byeScore: settings.byeScore,
      tiebreaks: settings.tiebreaks,
    });
    const stillPlaying = players.filter((player) => !left.has(player.id)).length;
    return {
      divisionId: division.id,
      rounds: settings.rounds,
      roundsPaired: settings.roundsPaired,
      byeScore: settings.byeScore,
      tiebreaks: [...settings.tiebreaks],
      nextRoundReady:
        stageId !== null && settings.roundsPaired < settings.rounds && settled && stillPlaying >= 2,
      complete: stageId !== null && settings.roundsPaired === settings.rounds && settled,
      byes: settings.byes.map((bye) => ({
        round: bye.round,
        entryId: bye.entryId,
        displayName: names.get(bye.entryId) ?? 'Former player',
      })),
      rows: standings.map((row) => ({
        entryId: row.id,
        displayName: names.get(row.id) ?? 'Former player',
        rank: row.rank,
        score: row.score,
        played: row.played,
        won: row.won,
        lost: row.lost,
        byes: row.byes,
        buchholz: row.buchholz,
        medianBuchholz: row.medianBuchholz,
        sonnebornBerger: row.sonnebornBerger,
        decidedBy: row.decidedBy,
        withdrawn: left.has(row.id),
      })),
    };
  }
}
