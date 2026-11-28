/**
 * A tournament's results as a rating body's import file (`TRN-12`; TASK-248d,
 * PRD §12 q1451, q1452): DUPR's match-import CSV for pickleball, USATT's
 * Results Template rows for table tennis. Files a director hands on by hand —
 * nothing is sent to DUPR or USATT (that waits for partner access, q1360).
 *
 * Only the organizer or a director of a published tournament downloads one
 * (anybody else: 404), with `tournament_rating_exports` and the sport's flags on
 * for them. The rows are the pure builders' (`duprMatchesCsv`,
 * `usattResultsCsv`): final, played results only, each match once in match-id
 * order, never a bye, a forfeit, a walkover or a retirement.
 */

import { Injectable } from '@nestjs/common';
import {
  duprMatchesCsv,
  duprScoreType,
  usattResultsCsv,
  type ExportFile,
  type ExportMatch,
  type ExportPlayer,
} from '@jeiger/contracts';

import { TournamentStore, type TournamentRow } from './tournament.store.js';
import { TournamentRejectedError } from './tournament.errors.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import { TournamentMatchStore } from './tournament-match.store.js';

export const TOURNAMENT_EXPORT_FORMATS = ['dupr', 'usatt'] as const;
export type TournamentExportFormat = (typeof TOURNAMENT_EXPORT_FORMATS)[number];

/** Which sport each format is for. */
const SPORT_OF: Readonly<Record<TournamentExportFormat, string>> = {
  dupr: 'pickleball',
  usatt: 'table_tennis',
};

/** `yyyy-MM-dd` of an instant in an IANA zone. */
export function localDateOf(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

const notFound = (): TournamentRejectedError =>
  new TournamentRejectedError('not_found', 'No such tournament.');

@Injectable()
export class TournamentExportService {
  constructor(
    private readonly store: TournamentStore,
    private readonly matches: TournamentMatchStore,
    private readonly gate: TournamentGate,
  ) {}

  /** The file, named from the tournament's id. */
  async export(
    actor: TournamentActor,
    tournamentId: string,
    format: TournamentExportFormat,
  ): Promise<ExportFile & { readonly filename: string }> {
    const db = this.store.pool;
    const tournament = await this.store.tournamentById(db, tournamentId);
    if (tournament === null || tournament.status === 'draft') throw notFound();
    await this.assertDirector(actor, tournament);
    await this.gate.assertFeatureOn(actor, 'tournament_rating_exports');
    if (tournament.sport !== SPORT_OF[format]) {
      throw new TournamentRejectedError(
        'export_unavailable',
        format === 'dupr'
          ? 'A DUPR file is for pickleball tournaments.'
          : 'A USATT results file is for table tennis tournaments.',
        { format, sport: tournament.sport },
      );
    }
    const rows = await this.exportMatches(tournament);
    const file =
      format === 'dupr'
        ? duprMatchesCsv(rows, duprScoreType(scoringOf(tournament.rulesetSnapshot)))
        : usattResultsCsv(rows);
    return { ...file, filename: `tournament-${tournament.id}-${format}.csv` };
  }

  /** Every match of the tournament as both builders read it. */
  async exportMatches(tournament: TournamentRow): Promise<ExportMatch[]> {
    const db = this.store.pool;
    const [matches, divisions] = await Promise.all([
      this.matches.matchesOfTournament(db, tournament.id),
      this.store.divisionsOf(db, tournament.id),
    ]);
    const ids = matches.map((match) => match.id);
    const [partners, log] = await Promise.all([
      this.matches.partnersOf(db, ids),
      this.matches.resultsOf(db, ids),
    ]);
    const entryIds = [
      ...new Set(
        [
          ...matches.flatMap((match) => [match.entryA, match.entryB]),
          ...partners.map((partner) => partner.entryId),
        ].filter((id): id is string => id !== null),
      ),
    ];
    const members = await this.store.membersOf(db, entryIds);
    const playersOf = (entryId: string | null): ExportPlayer[] =>
      entryId === null
        ? []
        : members
            .filter(
              (member) =>
                member.entryId === entryId &&
                member.status === 'accepted' &&
                (member.role === 'captain' || member.role === 'partner'),
            )
            // The captain first, as the entry is named.
            .toSorted((x, y) => Number(x.role !== 'captain') - Number(y.role !== 'captain'))
            // JEIGER stores no governing body's ID, so none is filled (q1451).
            .map((member) => ({ name: member.displayName, federationId: null }));
    return matches.map((match) => {
      const division = divisions.find((candidate) => candidate.id === match.divisionId);
      const recorded = log
        .filter((row) => row.matchId === match.id)
        .reduce<Date | null>(
          (latest, row) => (latest === null || row.createdAt > latest ? row.createdAt : latest),
          null,
        );
      const extra = (side: 'a' | 'b'): ExportPlayer[] =>
        partners
          .filter((partner) => partner.matchId === match.id && partner.side === side)
          .flatMap((partner) => playersOf(partner.entryId));
      return {
        matchId: match.id,
        date: localDateOf(
          recorded ?? match.scheduledAt ?? tournament.startsAt,
          tournament.timezone,
        ),
        tournamentTitle: tournament.title,
        divisionName: division?.name ?? '',
        entryKind: division?.entryKind ?? 'singles',
        status: match.status,
        rulingRequired: match.rulingRequiredAt !== null,
        outcome: match.outcome,
        winnerSide: match.winnerSide,
        games: match.games,
        sideA: [...playersOf(match.entryA), ...extra('a')],
        sideB: [...playersOf(match.entryB), ...extra('b')],
      };
    });
  }

  /** The organizer, or a director the organizer named; anybody else is a 404. */
  private async assertDirector(actor: TournamentActor, tournament: TournamentRow): Promise<void> {
    if (tournament.organizerUserId === actor.userId) {
      await this.gate.assertMayRun(actor, tournament);
    } else {
      const staff = await this.store.staffOf(this.store.pool, tournament.id);
      if (!staff.some((row) => row.userId === actor.userId && row.role === 'director')) {
        throw notFound();
      }
    }
    if (!(await this.gate.sportIsOn(tournament.sport, actor.flags))) throw notFound();
  }
}

/** A pickleball snapshot's `scoring`; side-out unless the snapshot says rally. */
function scoringOf(snapshot: unknown): 'side_out' | 'rally' {
  return typeof snapshot === 'object' &&
    snapshot !== null &&
    (snapshot as { scoring?: unknown }).scoring === 'rally'
    ? 'rally'
    : 'side_out';
}
