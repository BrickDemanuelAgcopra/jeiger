/**
 * Rotating-partner divisions: generating a round and reading the standings
 * (`TRN-3`; TASK-248a, PDD §8.14 "Rotating partners", PRD §12 q1399, q1420).
 *
 * Individuals register (`singles` entries). The lock draws the division as
 * **one empty stage** holding its rounds and courts (`RotatingStageSettings`);
 * the organizer or a director then generates each round once every game of the
 * rounds before is final or void. The pure engine (`rotatingPartnerRound`)
 * reads the history rebuilt from the stored games (`rotatingHistoryOf`): who
 * sits out (sit-outs never differ by more than one), partners with the fewest
 * repeated partnerships any pairing of the round can have (exact, Edmonds'
 * blossom through `pairFewestRepeats`), then opponents with the fewest repeat
 * meetings.
 *
 * **A game of four is a match of two entries (q1420).** Each game is an
 * ordinary `tournament_matches` row whose `entry_a`/`entry_b` are each team's
 * first player (its source the player's draw seed, so `planSeats` never moves
 * it), and each team's second player is a `tournament_match_partners` row of
 * that match and side. The match machinery — report, confirm, dispute, ruling,
 * correction, offline replay — is unchanged; `sideOf` counts a partner on its
 * side, so any of the four may report and the other side confirms.
 *
 * Every generation runs under the division's matches lock (`matchesLockKey`) —
 * the lock a result takes — so a result finishing the round and a generation
 * cannot interleave, and a second press finds the round generated
 * (`rotating_round_not_ready`). No `@Requires()` on the route: the organizer
 * passes `assertMayRun` (the completion grant), the run routes' reasoning; the
 * flag `tournaments_rotating` is asked here.
 */

import { Injectable } from '@nestjs/common';
import {
  RotatingStageSettingsSchema,
  rotatingHistoryOf,
  rotatingPartnerRound,
  rotatingPointsOf,
  rotatingStandings,
  type FlagContext,
  type RotatingResult,
  type RotatingStageSettings,
  type StoredRotatingGame,
  type TournamentRotatingView,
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
  type MatchPartnerRow,
  type ScoredMatchRow,
} from './tournament-match.store.js';
import { assertTournamentDirector } from './tournament-swiss.service.js';

const RUNNING: ReadonlySet<string> = new Set(['draw_locked', 'live']);
const LEFT: ReadonlySet<EntryRow['admission']> = new Set(['withdrawn', 'disqualified']);
/** A game is four people. */
const PLAYERS_PER_GAME = 4;

const notFound = (): TournamentRejectedError =>
  new TournamentRejectedError('not_found', 'No such rotating-partner division.');

/** A stored game with the match row it lives on. */
interface StoredGame extends StoredRotatingGame {
  readonly row: ScoredMatchRow;
}

/**
 * The stage's games: each match with both entries and a partner on each side.
 * A match missing a partner (never written that way) is left out rather than
 * read as a game of two.
 */
export function rotatingGamesOf(
  rows: readonly ScoredMatchRow[],
  partners: readonly MatchPartnerRow[],
): StoredGame[] {
  return rows.flatMap((row): StoredGame[] => {
    const partnerA = partners.find((p) => p.matchId === row.id && p.side === 'a');
    const partnerB = partners.find((p) => p.matchId === row.id && p.side === 'b');
    if (
      row.entryA === null ||
      row.entryB === null ||
      partnerA === undefined ||
      partnerB === undefined
    ) {
      return [];
    }
    return [
      {
        round: row.round,
        teamA: [row.entryA, partnerA.entryId],
        teamB: [row.entryB, partnerB.entryId],
        row,
      },
    ];
  });
}

/** The individuals the engine draws from: drawn (a draw seed), in seed order. */
export function rotatingPlayersOf(entries: readonly EntryRow[]): string[] {
  return entries
    .flatMap((entry) => (entry.seed === null ? [] : [{ id: entry.id, seed: entry.seed }]))
    .toSorted((a, b) => a.seed - b.seed)
    .map((entry) => entry.id);
}

/** Every game of the generated rounds is final or void. */
function roundsSettled(rows: readonly ScoredMatchRow[]): boolean {
  return rows.every((row) => row.status === 'final' || row.status === 'void');
}

/** Final games as the standings read them: the accepted side wins, points summed over the rows. */
function resultsOf(games: readonly StoredGame[]): RotatingResult[] {
  return games.flatMap((game): RotatingResult[] =>
    game.row.status === 'final'
      ? [
          {
            game: { teamA: game.teamA, teamB: game.teamB },
            ...rotatingPointsOf(game.row.games),
            winner: game.row.winnerSide,
          },
        ]
      : [],
  );
}

interface RotatingScope {
  readonly stage: StageRow;
  readonly settings: RotatingStageSettings;
}

@Injectable()
export class TournamentRotatingService {
  constructor(
    private readonly store: TournamentStore,
    private readonly matches: TournamentMatchStore,
    private readonly gate: TournamentGate,
  ) {}

  /** The organizer or a director generates the next round (see the file's comment). */
  async generateRound(
    actor: TournamentActor,
    tournamentId: string,
    divisionId: string,
  ): Promise<TournamentRotatingView> {
    return this.store.transaction(async (db) => {
      const tournament = await this.store.tournamentById(db, tournamentId);
      if (tournament === null || tournament.status === 'draft') throw notFound();
      await assertTournamentDirector(this.store, this.gate, db, actor, tournament);
      await this.gate.assertFeatureOn(actor, 'tournaments_rotating');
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
        throw new TournamentRejectedError('rotating_round_not_ready', 'Every round is generated.', {
          rounds: settings.rounds,
        });
      }
      if (!roundsSettled(rows)) {
        throw new TournamentRejectedError(
          'rotating_round_not_ready',
          'Every game of the round before must be final first.',
          { open: rows.filter((row) => row.status !== 'final' && row.status !== 'void').length },
        );
      }
      const entries = await this.store.entriesOfDivision(db, division.id);
      const players = rotatingPlayersOf(entries.filter((entry) => entry.admission === 'confirmed'));
      if (players.length < PLAYERS_PER_GAME) {
        throw new TournamentRejectedError(
          'rotating_round_not_ready',
          'A round needs four players still playing.',
          { playing: players.length },
        );
      }
      const partners = await this.matches.partnersOf(
        db,
        rows.map((row) => row.id),
      );
      const history = rotatingHistoryOf(
        rotatingGamesOf(rows, partners),
        settings.sitOuts,
        settings.roundsPaired,
      );
      const generated = rotatingPartnerRound(players, history, settings.courts);
      const round = settings.roundsPaired + 1;
      const seedOf = new Map(
        entries.flatMap((entry) => (entry.seed === null ? [] : [[entry.id, entry.seed] as const])),
      );
      await this.store.insertMatches(
        db,
        stage.id,
        generated.games.map((game, slot) => ({
          pool: null,
          bracket: null,
          round,
          slot,
          entryA: game.teamA[0],
          entryB: game.teamB[0],
          sourceA: { kind: 'seed', seed: seedOf.get(game.teamA[0]) ?? 1 },
          sourceB: { kind: 'seed', seed: seedOf.get(game.teamB[0]) ?? 1 },
          thirdPlace: false,
        })),
      );
      await this.matches.insertPartners(
        db,
        stage.id,
        round,
        generated.games.flatMap((game, slot) => [
          { slot, side: 'a' as const, entryId: game.teamA[1] },
          { slot, side: 'b' as const, entryId: game.teamB[1] },
        ]),
      );
      const next: RotatingStageSettings = {
        ...settings,
        roundsPaired: round,
        sitOuts:
          generated.sitOut.length === 0
            ? settings.sitOuts
            : [...settings.sitOuts, { round, entryIds: [...generated.sitOut] }],
      };
      await this.matches.setStageSettings(db, stage.id, next);
      if (stage.status === 'complete') await this.matches.setStageStatus(db, stage.id, 'generated');
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'rotating_round_paired',
        detail: {
          divisionId,
          round,
          games: generated.games.length,
          sitOut: generated.sitOut.length,
          repeatedPartners: generated.repeatedPartners,
        },
      });
      return this.viewOf(db, division, next, stage.id, entries);
    });
  }

  /**
   * A rotating-partner division's rounds, games and individual standings
   * (`GET …/rotating`). Public, with the public pages' rule: a draft, or a
   * sport switched off for the visitor, is a 404.
   */
  async view(
    tournamentId: string,
    divisionId: string,
    flags: FlagContext,
  ): Promise<TournamentRotatingView> {
    const db = this.store.pool;
    const tournament = await this.store.tournamentById(db, tournamentId);
    if (tournament === null || tournament.status === 'draft') throw notFound();
    if (!(await this.gate.sportIsOn(tournament.sport, flags))) throw notFound();
    const division = await this.store.divisionById(db, tournamentId, divisionId);
    if (division === null) throw notFound();
    if (division.format !== 'rotating_partners') {
      throw new TournamentRejectedError('not_rotating', 'This division is not rotating partners.');
    }
    const stage = (await this.store.stagesOf(db, division.id)).find(
      (row) => row.kind === 'rotating_partners',
    );
    const entries = await this.store.entriesOfDivision(db, division.id);
    if (stage === undefined) {
      // Not drawn yet: the settings the division will draw with, nothing generated.
      const rotating = division.formatSettings.rotating;
      if (rotating === undefined) throw notFound();
      const settings: RotatingStageSettings = { ...rotating, roundsPaired: 0, sitOuts: [] };
      return this.viewOf(db, division, settings, null, entries);
    }
    const settings = RotatingStageSettingsSchema.parse(
      await this.matches.stageSettings(db, stage.id),
    );
    return this.viewOf(db, division, settings, stage.id, entries);
  }

  /**
   * TASK-248a (q1421): a finished division's places by entry for a circuit —
   * the individual standings once every round is generated and played, `null`
   * before.
   */
  async placesOf(db: Db, divisionId: string): Promise<ReadonlyMap<string, number> | null> {
    const stage = (await this.store.stagesOf(db, divisionId)).find(
      (row) => row.kind === 'rotating_partners',
    );
    if (stage === undefined || stage.status !== 'complete') return null;
    const rows = (await this.matches.matchesOfDivision(db, divisionId)).filter(
      (row) => row.stageId === stage.id,
    );
    const partners = await this.matches.partnersOf(
      db,
      rows.map((row) => row.id),
    );
    const entries = await this.store.entriesOfDivision(db, divisionId);
    const standings = rotatingStandings(
      rotatingPlayersOf(entries),
      resultsOf(rotatingGamesOf(rows, partners)),
    );
    return new Map(standings.map((row) => [row.id, row.rank] as const));
  }

  /* -------------------------------------------------------------- helpers */

  private async scope(
    db: Db,
    tournament: TournamentRow,
    division: DivisionRow,
  ): Promise<RotatingScope> {
    if (division.format !== 'rotating_partners') {
      throw new TournamentRejectedError('not_rotating', 'This division is not rotating partners.');
    }
    const stage = (await this.store.stagesOf(db, division.id)).find(
      (row) => row.kind === 'rotating_partners',
    );
    if (stage === undefined) {
      throw new TournamentRejectedError('transition', 'The draw is not locked yet.', {
        status: tournament.status,
      });
    }
    const settings = RotatingStageSettingsSchema.parse(
      await this.matches.stageSettings(db, stage.id),
    );
    return { stage, settings };
  }

  private async viewOf(
    db: Db,
    division: DivisionRow,
    settings: RotatingStageSettings,
    stageId: string | null,
    entries: readonly EntryRow[],
  ): Promise<TournamentRotatingView> {
    const rows =
      stageId === null
        ? []
        : (await this.matches.matchesOfDivision(db, division.id)).filter(
            (row) => row.stageId === stageId,
          );
    const partners = await this.matches.partnersOf(
      db,
      rows.map((row) => row.id),
    );
    const games = rotatingGamesOf(rows, partners);
    const names = new Map(entries.map((entry) => [entry.id, entry.displayName] as const));
    const ref = (entryId: string) => ({
      entryId,
      displayName: names.get(entryId) ?? 'Former player',
    });
    const left = new Set(entries.filter((entry) => LEFT.has(entry.admission)).map((e) => e.id));
    const players = rotatingPlayersOf(entries);
    const settled = roundsSettled(rows);
    const sitOutCount = new Map<string, number>();
    for (const row of settings.sitOuts) {
      for (const id of row.entryIds) sitOutCount.set(id, (sitOutCount.get(id) ?? 0) + 1);
    }
    const stillPlaying = players.filter((id) => !left.has(id)).length;
    const schedule = [];
    for (let round = 1; round <= settings.roundsPaired; round += 1) {
      schedule.push({
        round,
        games: games
          .filter((game) => game.round === round)
          .toSorted((x, y) => x.row.slot - y.row.slot)
          .map((game) => {
            const scored = game.row.games.length > 0;
            const points = rotatingPointsOf(game.row.games);
            return {
              matchId: game.row.id,
              slot: game.row.slot,
              teamA: [ref(game.teamA[0]), ref(game.teamA[1])] as [
                ReturnType<typeof ref>,
                ReturnType<typeof ref>,
              ],
              teamB: [ref(game.teamB[0]), ref(game.teamB[1])] as [
                ReturnType<typeof ref>,
                ReturnType<typeof ref>,
              ],
              status: game.row.status,
              winnerSide: game.row.status === 'final' ? game.row.winnerSide : null,
              pointsA: scored ? points.pointsA : null,
              pointsB: scored ? points.pointsB : null,
              courtLabel: game.row.courtLabel,
            };
          }),
        sitOut: settings.sitOuts
          .filter((row) => row.round === round)
          .flatMap((row) => row.entryIds)
          .map(ref),
      });
    }
    const standings = rotatingStandings(players, resultsOf(games));
    return {
      divisionId: division.id,
      rounds: settings.rounds,
      roundsPaired: settings.roundsPaired,
      courts: settings.courts,
      nextRoundReady:
        stageId !== null &&
        settings.roundsPaired < settings.rounds &&
        settled &&
        stillPlaying >= PLAYERS_PER_GAME,
      complete: stageId !== null && settings.roundsPaired === settings.rounds && settled,
      schedule,
      rows: standings.map((row) => ({
        entryId: row.id,
        displayName: names.get(row.id) ?? 'Former player',
        rank: row.rank,
        played: row.played,
        won: row.won,
        pointDifference: row.pointDifference,
        sitOuts: sitOutCount.get(row.id) ?? 0,
        withdrawn: left.has(row.id),
      })),
    };
  }
}
