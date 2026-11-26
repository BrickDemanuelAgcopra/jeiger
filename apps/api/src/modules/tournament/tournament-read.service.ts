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

import { Inject, Injectable } from '@nestjs/common';
import {
  TOURNAMENT_BROWSE_LIMIT_DEFAULT,
  TOURNAMENT_BROWSE_STATUSES,
  TOURNAMENT_SPORT_FLAGS,
  type FlagContext,
  type TournamentBrowsePage,
  type TournamentPublicEntryView,
  type TournamentRulesetSummary,
  type TournamentSport,
  type TournamentStageView,
  type TournamentStatus,
  type TournamentView,
} from '@jeiger/contracts';

import { PROFILE_NAMES, type ProfileNameLookup } from '../profile/directory/profile-names.port.js';
import { TournamentRejectedError } from './tournament.errors.js';
import { TournamentStore, type Db, type TournamentRow } from './tournament.store.js';
import { TournamentGate } from './tournament-gate.service.js';
import {
  organizerNameOf,
  organizerNamesOf,
  publicEntryView,
  rulesetSummaryView,
  stageViews,
  tournamentView,
} from './tournament-views.js';

/** TASK-244i: what a public browse narrows by (`GET /tournaments`). */
export interface TournamentBrowseQuery {
  readonly sport?: TournamentSport;
  readonly region?: string;
  /** Only tournaments whose registration is open now. */
  readonly open?: boolean;
  readonly from?: Date;
  readonly to?: Date;
  /** The previous page's `nextCursor`: the id of its last tournament. */
  readonly cursor?: string;
  readonly limit?: number;
}

/** Entries a public page lists: those holding a place, and the waitlist. */
const PUBLIC_ADMISSIONS = new Set(['confirmed', 'waitlisted', 'offered']);

@Injectable()
export class TournamentReadService {
  constructor(
    private readonly store: TournamentStore,
    private readonly gate: TournamentGate,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  /**
   * TASK-244i (q1365): published tournaments anybody may browse, soonest
   * first. Only the sports whose flags are on for the viewer are asked for; a
   * draft, a cancelled or archived tournament never appears. The page is keyed
   * on `(starts_at, id)` after the cursor's row, which is looked up — a cursor
   * naming no listed tournament (a draft's id, a switched-off sport's) starts
   * nothing and answers an empty page.
   */
  async browse(query: TournamentBrowseQuery, flags: FlagContext): Promise<TournamentBrowsePage> {
    const db = this.store.pool;
    const limit = query.limit ?? TOURNAMENT_BROWSE_LIMIT_DEFAULT;
    const asked = (Object.keys(TOURNAMENT_SPORT_FLAGS) as TournamentSport[]).filter(
      (sport) => query.sport === undefined || sport === query.sport,
    );
    const on = await Promise.all(asked.map(async (sport) => this.gate.sportIsOn(sport, flags)));
    const sports = asked.filter((_, index) => on[index] === true);
    const statuses: readonly TournamentStatus[] =
      query.open === true ? ['registration_open'] : TOURNAMENT_BROWSE_STATUSES;
    let after: { startsAt: Date; id: string } | undefined;
    if (query.cursor !== undefined) {
      const cursor = await this.store.tournamentById(db, query.cursor);
      if (
        cursor === null ||
        !sports.includes(cursor.sport) ||
        !(TOURNAMENT_BROWSE_STATUSES as readonly TournamentStatus[]).includes(cursor.status)
      ) {
        return { items: [], nextCursor: null };
      }
      after = { startsAt: cursor.startsAt, id: cursor.id };
    }
    // One more than the page, so the last page says so without a count.
    const rows = await this.store.browseTournaments(db, {
      sports,
      statuses,
      ...(query.region === undefined ? {} : { region: query.region }),
      ...(query.from === undefined ? {} : { from: query.from }),
      ...(query.to === undefined ? {} : { to: query.to }),
      ...(after === undefined ? {} : { after }),
      limit: limit + 1,
    });
    const page = rows.slice(0, limit);
    const names = await organizerNamesOf(this.names, page);
    const items = await Promise.all(
      page.map(async (row) =>
        this.viewOf(
          db,
          row,
          row.organizerUserId === null ? null : (names.get(row.organizerUserId) ?? null),
        ),
      ),
    );
    return {
      items,
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  /** TASK-244i: the published rulesets an organizer may pick, newest version first. */
  async publishedRulesets(sport?: TournamentSport): Promise<TournamentRulesetSummary[]> {
    const rows = await this.store.listRulesets(this.store.pool, {
      ...(sport === undefined ? {} : { sport }),
      status: 'published',
    });
    return rows.map(rulesetSummaryView);
  }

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

  private async viewOf(
    db: Db,
    row: TournamentRow,
    knownName?: string | null,
  ): Promise<TournamentView> {
    const [divisions, counts, organizerName] = await Promise.all([
      this.store.divisionsOf(db, row.id),
      this.store.divisionCounts(db, row.id),
      knownName === undefined ? organizerNameOf(this.names, row) : Promise.resolve(knownName),
    ]);
    return tournamentView(row, divisions, counts, organizerName);
  }
}

function notFound(): TournamentRejectedError {
  return new TournamentRejectedError('not_found', 'No such tournament.');
}
