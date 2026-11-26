/**
 * What anybody may read about a tournament, and what the Super Admin reads
 * (`TRN-9`; TASK-244b).
 *
 * The public pages open with no account: a tournament once published, its
 * divisions, the entries holding or queueing for a place (names only — never an
 * account id; a doubles entry shows its partner's name only once the partner
 * accepted, because the team name is written then), and a locked draw's stages
 * and matches. A draft, or a tournament whose flags are off for the visitor, is
 * the same 404 as one that does not exist.
 */

import { Injectable } from '@nestjs/common';
import type {
  FlagContext,
  TournamentPublicEntryView,
  TournamentStageView,
  TournamentStatus,
  TournamentView,
} from '@jeiger/contracts';

import { TournamentRejectedError } from './tournament.errors.js';
import { TournamentStore, type Db, type TournamentRow } from './tournament.store.js';
import { TournamentGate } from './tournament-gate.service.js';
import { publicEntryView, stageViews, tournamentView } from './tournament-views.js';

/** Entries a public page lists: those holding a place, and the waitlist. */
const PUBLIC_ADMISSIONS = new Set(['confirmed', 'waitlisted', 'offered']);

@Injectable()
export class TournamentReadService {
  constructor(
    private readonly store: TournamentStore,
    private readonly gate: TournamentGate,
  ) {}

  async publicTournament(tournamentId: string, flags: FlagContext): Promise<TournamentView> {
    const db = this.store.pool;
    return this.viewOf(db, await this.visible(db, tournamentId, flags));
  }

  async publicEntries(
    tournamentId: string,
    divisionId: string,
    flags: FlagContext,
  ): Promise<TournamentPublicEntryView[]> {
    const db = this.store.pool;
    await this.visible(db, tournamentId, flags);
    const division = await this.store.divisionById(db, tournamentId, divisionId);
    if (division === null) throw notFound();
    return (await this.store.entriesOfDivision(db, divisionId))
      .filter((entry) => PUBLIC_ADMISSIONS.has(entry.admission))
      .map(publicEntryView);
  }

  async publicDraw(
    tournamentId: string,
    divisionId: string,
    flags: FlagContext,
  ): Promise<TournamentStageView[]> {
    const db = this.store.pool;
    await this.visible(db, tournamentId, flags);
    const division = await this.store.divisionById(db, tournamentId, divisionId);
    if (division === null) throw notFound();
    const stages = await this.store.stagesOf(db, divisionId);
    const matches = await this.store.matchesOf(
      db,
      stages.map((stage) => stage.id),
    );
    return stageViews(stages, matches);
  }

  /** §40's Events ▸ Tournaments: every tournament, any status. */
  async adminList(filter: {
    readonly status?: TournamentStatus;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ readonly items: TournamentView[]; readonly total: number }> {
    const db = this.store.pool;
    const page = await this.store.listTournaments(db, filter);
    return {
      items: await Promise.all(page.items.map(async (row) => this.viewOf(db, row))),
      total: page.total,
    };
  }

  async adminGet(tournamentId: string): Promise<TournamentView> {
    const db = this.store.pool;
    const row = await this.store.tournamentById(db, tournamentId);
    if (row === null) throw notFound();
    return this.viewOf(db, row);
  }

  private async visible(db: Db, tournamentId: string, flags: FlagContext): Promise<TournamentRow> {
    const row = await this.store.tournamentById(db, tournamentId);
    if (row === null || row.status === 'draft') throw notFound();
    if (!(await this.gate.sportIsOn(row.sport, flags))) throw notFound();
    return row;
  }

  private async viewOf(db: Db, row: TournamentRow): Promise<TournamentView> {
    const [divisions, counts] = await Promise.all([
      this.store.divisionsOf(db, row.id),
      this.store.divisionCounts(db, row.id),
    ]);
    return tournamentView(row, divisions, counts);
  }
}

function notFound(): TournamentRejectedError {
  return new TournamentRejectedError('not_found', 'No such tournament.');
}
