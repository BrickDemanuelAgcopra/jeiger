/**
 * Season circuits (`TRN-3`; TASK-248, PDD §8.14 "Circuits", PRD §12 q1400,
 * q1401).
 *
 * An organizer makes a circuit (a name, a points schedule, optionally the
 * venue league it is played in) and links divisions of **their own**
 * tournaments to it as stops. The table is computed on read: each stop's
 * division is placed by its own format once it is finished, each accepted
 * player of an entry (never a coach) scores that place from the circuit's
 * schedule, and `circuitTable` adds them up.
 *
 * **Places by format (q1400).** Round robin: the pool's standings (the
 * snapshot's tie-break order, as `GET …/standings` ranks it). Swiss: the Swiss
 * standings. Single elimination: `eliminationPlaces` (1, 2, shared 3, …; a
 * third-place match splits 3 and 4). Pools → knockout: the knockout's places;
 * an entry that did not qualify scores participation. TASK-248a (q1421):
 * double elimination by `doubleEliminationPlaces` (the grand final, then the
 * losers' bracket round by round); golf and bowling by the leaderboard's
 * positions once every line has one (golf: the division's first competition;
 * bowling: the stepladder's placings over the finalists once it is bowled),
 * `aggregatePlaces`; rotating partners by its individual standings. A stop not
 * finished scores nothing and says so (`scored: false`).
 *
 * **The venue league (q1401)** is read through the restaurant module's
 * `VENUE_LEAGUE_FACTS` port — it must exist and be the organizer's own — and
 * nothing in the restaurant module changes. The port is optional: a process
 * without the restaurant module refuses a league link rather than guessing.
 *
 * **A stop played in a league week (TASK-248b, q1424, q1426).** The organizer
 * may name the week of the circuit's league a stop is played in
 * (`tournament_circuit_stops.league_week`); the week must be one the league
 * counts and one whose booking the venue accepted, with courts, read through
 * `VENUE_LEAGUE_FACTS.weekOf`. The match scheduler then holds that stop's
 * matches to the week's courts and window. Nothing is booked or written in the
 * restaurant module; a process without the port refuses to name a week.
 * Changing the circuit's league clears every stop's week (its numbers named
 * the old league's weeks).
 *
 * Creating and editing carry `@Requires('tournament.create')` on the route
 * (making something new is the premium act); reading a circuit is public and
 * the flag `tournaments_circuits` decides whether it exists for the visitor.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  TOURNAMENT_CIRCUIT_STOPS_MAX,
  TournamentRulesetSettingsSchema,
  circuitTable,
  doubleEliminationPlaces,
  eliminationPlaces,
  entriesOfMatches,
  poolResultsOf,
  rankPool,
  standingGamesFor,
  swissStandings,
  SwissStageSettingsSchema,
  tiebreakOrderOf,
  type CircuitFinish,
  type FlagContext,
  type TournamentCircuitInput,
  type TournamentCircuitLeagueWeekView,
  type TournamentCircuitStopInput,
  type TournamentCircuitStopView,
  type TournamentCircuitSummary,
  type TournamentCircuitView,
} from '@jeiger/contracts';

import {
  VENUE_LEAGUE_FACTS,
  type VenueLeagueFactsPort,
} from '../restaurant/venue-league-facts.port.js';
import { TournamentRejectedError } from './tournament.errors.js';
import { TournamentStore, type Db, type EntryRow, type TournamentRow } from './tournament.store.js';
import {
  TournamentCircuitStore,
  type CircuitRow,
  type CircuitStopRow,
} from './tournament-circuit.store.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import { TournamentMatchStore, type ScoredMatchRow } from './tournament-match.store.js';
import { TournamentRotatingService } from './tournament-rotating.service.js';
import { TournamentScorecardService } from './tournament-scorecard.service.js';
import { swissHistoryOf, swissPlayersOf } from './tournament-swiss.service.js';

const notFound = (): TournamentRejectedError =>
  new TournamentRejectedError('not_found', 'No such circuit.');

const LEFT: ReadonlySet<EntryRow['admission']> = new Set(['withdrawn', 'disqualified']);

const settled = (rows: readonly ScoredMatchRow[]): boolean =>
  rows.length > 0 && rows.every((row) => row.status === 'final' || row.status === 'void');

@Injectable()
export class TournamentCircuitService {
  constructor(
    private readonly circuits: TournamentCircuitStore,
    private readonly store: TournamentStore,
    private readonly matches: TournamentMatchStore,
    private readonly gate: TournamentGate,
    // TASK-248a (q1421): a rotating-partner stop's standings and an aggregate stop's leaderboard.
    private readonly rotating: TournamentRotatingService,
    private readonly scorecards: TournamentScorecardService,
    @Optional()
    @Inject(VENUE_LEAGUE_FACTS)
    private readonly leagues: VenueLeagueFactsPort | null = null,
  ) {}

  async create(
    actor: TournamentActor,
    input: TournamentCircuitInput,
  ): Promise<TournamentCircuitView> {
    await this.gate.assertFeatureOn(actor, 'tournaments_circuits');
    await this.assertLeague(actor, input.venueLeagueId);
    const row = await this.circuits.insertCircuit(this.circuits.pool, actor.userId, input);
    return this.viewOf(this.circuits.pool, row);
  }

  async update(
    actor: TournamentActor,
    circuitId: string,
    input: TournamentCircuitInput,
  ): Promise<TournamentCircuitView> {
    await this.gate.assertFeatureOn(actor, 'tournaments_circuits');
    const current = await this.own(this.circuits.pool, actor, circuitId);
    if (input.venueLeagueId !== current.venueLeagueId) {
      await this.assertLeague(actor, input.venueLeagueId);
    }
    const row = await this.circuits.transaction(async (db) => {
      const updated = await this.circuits.updateCircuit(db, circuitId, input);
      // TASK-248b (q1426): a stop's week numbered the old league's weeks.
      if (updated !== null && input.venueLeagueId !== current.venueLeagueId) {
        await this.circuits.clearStopWeeks(db, circuitId);
      }
      return updated;
    });
    if (row === null) throw notFound();
    return this.viewOf(this.circuits.pool, row);
  }

  /** Links one division of one of the organizer's own tournaments. */
  async addStop(
    actor: TournamentActor,
    circuitId: string,
    input: TournamentCircuitStopInput,
  ): Promise<TournamentCircuitView> {
    await this.gate.assertFeatureOn(actor, 'tournaments_circuits');
    const row = await this.circuits.transaction(async (db) => {
      const circuit = await this.own(db, actor, circuitId, true);
      const tournament = await this.store.tournamentById(db, input.tournamentId);
      if (tournament?.organizerUserId !== actor.userId) {
        throw new TournamentRejectedError(
          'invalid_circuit',
          'Link a division of your own tournament.',
          {
            problem: 'not_your_tournament',
          },
        );
      }
      if (tournament.status === 'cancelled' || tournament.status === 'archived') {
        throw new TournamentRejectedError('invalid_circuit', 'That tournament was called off.', {
          problem: 'tournament_cancelled',
        });
      }
      const division = await this.store.divisionById(db, tournament.id, input.divisionId);
      if (division === null || division.status === 'cancelled') {
        throw new TournamentRejectedError('invalid_circuit', 'No such division.', {
          problem: 'no_division',
        });
      }
      const stops = await this.circuits.stopsOf(db, circuit.id);
      if (stops.length >= TOURNAMENT_CIRCUIT_STOPS_MAX) {
        throw new TournamentRejectedError(
          'invalid_circuit',
          'This circuit has every stop it can.',
          {
            problem: 'too_many_stops',
            max: TOURNAMENT_CIRCUIT_STOPS_MAX,
          },
        );
      }
      const id = await this.circuits.insertStop(db, circuit.id, tournament.id, division.id);
      if (id === null) {
        throw new TournamentRejectedError('invalid_circuit', 'That division is a stop already.', {
          problem: 'already_linked',
        });
      }
      return circuit;
    });
    return this.viewOf(this.circuits.pool, row);
  }

  async removeStop(
    actor: TournamentActor,
    circuitId: string,
    stopId: string,
  ): Promise<TournamentCircuitView> {
    await this.gate.assertFeatureOn(actor, 'tournaments_circuits');
    const circuit = await this.own(this.circuits.pool, actor, circuitId);
    if (!(await this.circuits.deleteStop(this.circuits.pool, circuit.id, stopId))) {
      throw new TournamentRejectedError('not_found', 'No such stop.');
    }
    return this.viewOf(this.circuits.pool, circuit);
  }

  /**
   * TASK-248b (q1426): names (or, with `null`, clears) the week of the
   * circuit's venue league a stop is played in. The week must be one the
   * league counts, booked and accepted by the venue with at least one court —
   * read, never booked, through `VENUE_LEAGUE_FACTS.weekOf`.
   */
  async setStopWeek(
    actor: TournamentActor,
    circuitId: string,
    stopId: string,
    week: number | null,
  ): Promise<TournamentCircuitView> {
    await this.gate.assertFeatureOn(actor, 'tournaments_circuits');
    const circuit = await this.own(this.circuits.pool, actor, circuitId);
    const stops = await this.circuits.stopsOf(this.circuits.pool, circuit.id);
    if (!stops.some((stop) => stop.id === stopId)) {
      throw new TournamentRejectedError('not_found', 'No such stop.');
    }
    if (week !== null) await this.assertWeek(actor, circuit, week);
    if (!(await this.circuits.setStopWeek(this.circuits.pool, circuit.id, stopId, week))) {
      throw new TournamentRejectedError('not_found', 'No such stop.');
    }
    return this.viewOf(this.circuits.pool, circuit);
  }

  /**
   * TASK-248b (q1426): the week a stop names and what its booking holds (the
   * courts and the window), for the organizer; `booking: null` when no week is
   * named, or the week is not booked or cannot be read here.
   */
  async stopWeek(
    actor: TournamentActor,
    circuitId: string,
    stopId: string,
  ): Promise<TournamentCircuitLeagueWeekView> {
    await this.gate.assertFeatureOn(actor, 'tournaments_circuits');
    const circuit = await this.own(this.circuits.pool, actor, circuitId);
    const stop = (await this.circuits.stopsOf(this.circuits.pool, circuit.id)).find(
      (row) => row.id === stopId,
    );
    if (stop === undefined) throw new TournamentRejectedError('not_found', 'No such stop.');
    const fact =
      stop.leagueWeek === null || circuit.venueLeagueId === null || this.leagues === null
        ? null
        : await this.leagues.weekOf(circuit.venueLeagueId, stop.leagueWeek);
    return {
      stopId: stop.id,
      venueLeagueId: circuit.venueLeagueId,
      week: stop.leagueWeek,
      booking:
        fact === null
          ? null
          : {
              courts: [...fact.units],
              startsAt: fact.startsAt.toISOString(),
              endsAt: fact.endsAt.toISOString(),
            },
    };
  }

  /** `GET /me/tournament-circuits`: the organizer's own circuits. */
  async mine(actor: TournamentActor): Promise<TournamentCircuitSummary[]> {
    if (!(await this.gate.featureIsOn('tournaments_circuits', actor.flags))) return [];
    const rows = await this.circuits.circuitsOf(this.circuits.pool, actor.userId);
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      stops: row.stops,
      venueLeagueId: row.venueLeagueId,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  /** `GET /tournament-circuits/:id`: public while the flag is on for the visitor. */
  async view(circuitId: string, flags: FlagContext): Promise<TournamentCircuitView> {
    if (!(await this.gate.featureIsOn('tournaments_circuits', flags))) throw notFound();
    const row = await this.circuits.circuitById(this.circuits.pool, circuitId);
    if (row === null) throw notFound();
    return this.viewOf(this.circuits.pool, row);
  }

  /* -------------------------------------------------------------- helpers */

  private async own(
    db: Db,
    actor: TournamentActor,
    circuitId: string,
    forUpdate = false,
  ): Promise<CircuitRow> {
    const row = await this.circuits.circuitById(db, circuitId, { forUpdate });
    if (row?.organizerUserId !== actor.userId) throw notFound();
    return row;
  }

  private async assertLeague(actor: TournamentActor, leagueId: string | null): Promise<void> {
    if (leagueId === null) return;
    const league = this.leagues === null ? null : await this.leagues.leagueFor(leagueId);
    if (league?.organizerUserId !== actor.userId || league.status === 'cancelled') {
      throw new TournamentRejectedError(
        'venue_league_invalid',
        'Name a venue league you run that is not cancelled.',
        { venueLeagueId: leagueId },
      );
    }
  }

  /** TASK-248b (q1426): the week a stop may name, refused with what is missing. */
  private async assertWeek(
    actor: TournamentActor,
    circuit: CircuitRow,
    week: number,
  ): Promise<void> {
    const refuse = (problem: string, message: string): TournamentRejectedError =>
      new TournamentRejectedError('league_week_invalid', message, {
        problem,
        venueLeagueId: circuit.venueLeagueId,
        week,
      });
    if (circuit.venueLeagueId === null) {
      throw refuse('no_league', 'Name the circuit’s venue league before a week of it.');
    }
    if (this.leagues === null) {
      throw refuse('unavailable', 'Venue leagues cannot be read here, so no week can be named.');
    }
    const league = await this.leagues.leagueFor(circuit.venueLeagueId);
    if (league?.organizerUserId !== actor.userId || league.status === 'cancelled') {
      throw refuse('league_invalid', 'The circuit’s venue league is not one you run any more.');
    }
    if (week > league.weeks) {
      throw refuse('no_week', 'The league does not have that many weeks.');
    }
    const booked = await this.leagues.weekOf(circuit.venueLeagueId, week);
    if (booked === null) {
      throw refuse('not_booked', 'That week’s courts are not booked and accepted by the venue.');
    }
    if (booked.units.length === 0) {
      throw refuse('no_courts', 'That week’s booking holds no courts to play the stop on.');
    }
  }

  private async viewOf(db: Db, circuit: CircuitRow): Promise<TournamentCircuitView> {
    const stops = await this.circuits.stopsOf(db, circuit.id);
    const finishes = await Promise.all(stops.map(async (stop) => this.finishesOf(db, stop)));
    const table = circuitTable(
      stops.map((stop, index) => ({ stopId: stop.id, finishes: finishes[index] ?? null })),
      circuit.points,
    );
    return {
      id: circuit.id,
      name: circuit.name,
      description: circuit.description,
      points: circuit.points,
      venueLeagueId: circuit.venueLeagueId,
      stops: stops.map((stop, index) => {
        const view: TournamentCircuitStopView = {
          id: stop.id,
          tournamentId: stop.tournamentId,
          divisionId: stop.divisionId,
          tournamentTitle: stop.tournamentTitle,
          divisionName: stop.divisionName,
          format: stop.format,
          startsAt: stop.startsAt.toISOString(),
          tournamentStatus: stop.tournamentStatus,
          scored: finishes[index] !== null,
        };
        // TASK-248b (q1426): omitted while the stop names no week.
        if (stop.leagueWeek !== null) view.leagueWeek = stop.leagueWeek;
        return view;
      }),
      table: table.map((row) => ({
        rank: row.rank,
        displayName: row.displayName,
        points: row.points,
        results: row.results.map((result) => ({ ...result })),
      })),
      createdAt: circuit.createdAt.toISOString(),
    };
  }

  /** Each player's finish at one stop, or `null` while its division is not placed. */
  private async finishesOf(db: Db, stop: CircuitStopRow): Promise<CircuitFinish[] | null> {
    const tournament = await this.store.tournamentById(db, stop.tournamentId);
    if (tournament === null || tournament.rulesetSnapshot === null) return null;
    const places = await this.placesOf(db, tournament, stop);
    if (places === null) return null;
    const entries = (await this.store.entriesOfDivision(db, stop.divisionId)).filter(
      (entry) => entry.seed !== null,
    );
    const members = await this.store.membersOf(
      db,
      entries.map((entry) => entry.id),
    );
    return members.flatMap((member): CircuitFinish[] =>
      member.userId === null || member.status !== 'accepted' || member.role === 'coach'
        ? []
        : [
            {
              playerKey: member.userId,
              displayName: member.displayName,
              place: places.get(member.entryId) ?? null,
            },
          ],
    );
  }

  /** The division's finishing places by entry, or `null` while it is not finished (q1400). */
  private async placesOf(
    db: Db,
    tournament: TournamentRow,
    stop: CircuitStopRow,
  ): Promise<ReadonlyMap<string, number> | null> {
    const rows = await this.matches.matchesOfDivision(db, stop.divisionId);
    switch (stop.format) {
      case 'single_elimination':
      case 'pools_knockout': {
        if (!settled(rows)) return null;
        return eliminationPlaces(rows.filter((row) => row.stageKind === 'single_elimination'));
      }
      case 'round_robin': {
        if (!settled(rows)) return null;
        const rules = TournamentRulesetSettingsSchema.parse(tournament.rulesetSnapshot);
        const entries = await this.store.entriesOfDivision(db, stop.divisionId);
        const withdrawn = new Set(entries.filter((e) => LEFT.has(e.admission)).map((e) => e.id));
        const ranked = rankPool({
          entries: entriesOfMatches(rows),
          results: poolResultsOf(rows, standingGamesFor(rules)),
          withdrawn,
          order: tiebreakOrderOf(rules),
          lotSeed: `${stop.divisionId}:0`,
        });
        return new Map(ranked.map((standing) => [standing.entryId, standing.rank] as const));
      }
      case 'swiss': {
        const stage = (await this.store.stagesOf(db, stop.divisionId)).find(
          (row) => row.kind === 'swiss',
        );
        if (stage === undefined || stage.status !== 'complete') return null;
        const settings = SwissStageSettingsSchema.parse(
          await this.matches.stageSettings(db, stage.id),
        );
        const entries = await this.store.entriesOfDivision(db, stop.divisionId);
        const standings = swissStandings({
          players: swissPlayersOf(entries),
          history: swissHistoryOf(rows, settings),
          byeScore: settings.byeScore,
          tiebreaks: settings.tiebreaks,
        });
        return new Map(standings.map((row) => [row.id, row.rank] as const));
      }
      // TASK-248a (q1421): the losers' bracket and the grand final place a double elimination.
      case 'double_elimination':
        return doubleEliminationPlaces(rows);
      // TASK-248a (q1421): golf and bowling by the leaderboard once every line is complete.
      case 'aggregate': {
        const division = await this.store.divisionById(db, tournament.id, stop.divisionId);
        return division === null
          ? null
          : this.scorecards.aggregatePlacesOf(db, tournament, division);
      }
      // TASK-248a (q1420): individuals by their rotating-partner standings.
      case 'rotating_partners':
        return this.rotating.placesOf(db, stop.divisionId);
    }
  }
}
