/**
 * An in-memory `TournamentMatchStore` over a `FakeTournamentStore`'s matches,
 * stages and divisions (TASK-244d). A match's scoring columns live beside the
 * base row here; every write has the SQL's conditional semantics (a status or
 * version that moved answers `null`). The SQL itself is the integration suite's.
 */

import { randomUUID } from 'node:crypto';

import type {
  GameScore,
  MatchOutcome,
  MatchSide,
  TournamentCourtGroups,
  TournamentMatchStatus,
  TournamentStageStatus,
} from '@jeiger/contracts';

import type { Db, MatchRow } from '../../../src/modules/tournament/tournament.store.js';
import type {
  MatchPartnerRow,
  MatchPatch,
  NewResult,
  ResultRow,
  ScoredMatchRow,
  TournamentMatchStore,
} from '../../../src/modules/tournament/tournament-match.store.js';
import type { FakeTournamentStore } from './fake-tournament-store.js';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface Extra {
  winnerSide: MatchSide | null;
  outcome: MatchOutcome | null;
  games: readonly GameScore[];
  reportedBySide: MatchSide | null;
  confirmDueAt: Date | null;
  rulingRequiredAt: Date | null;
  courtLabel: string | null;
  scheduledAt: Date | null;
  workEntryId: string | null;
  scheduleVersion: number;
  version: number;
}

const DB: Db = { query: async () => [] } as unknown as Db;

export class FakeMatchStore {
  readonly results: ResultRow[] = [];
  private readonly extras = new Map<string, Extra>();
  private tick = Date.parse('2026-11-20T00:00:00.000Z');

  constructor(private readonly base: FakeTournamentStore) {}

  get pool(): Db {
    return DB;
  }

  asStore(): TournamentMatchStore {
    return this as unknown as TournamentMatchStore;
  }

  private extraOf(id: string): Extra {
    let extra = this.extras.get(id);
    if (extra === undefined) {
      extra = {
        winnerSide: null,
        outcome: null,
        games: [],
        reportedBySide: null,
        confirmDueAt: null,
        rulingRequiredAt: null,
        courtLabel: null,
        scheduledAt: null,
        workEntryId: null,
        scheduleVersion: 0,
        version: 0,
      };
      this.extras.set(id, extra);
    }
    return extra;
  }

  private scored(row: MatchRow): ScoredMatchRow | null {
    const stage = this.base.stages.get(row.stageId);
    if (stage === undefined) return null;
    const division = this.base.divisions.get(stage.divisionId);
    if (division === undefined) return null;
    return {
      ...row,
      tournamentId: division.tournamentId,
      divisionId: division.id,
      stageKind: stage.kind,
      stageOrdinal: stage.ordinal,
      ...this.extraOf(row.id),
      games: [...this.extraOf(row.id).games],
    };
  }

  private all(): ScoredMatchRow[] {
    return this.base.matches
      .flatMap((row) => {
        const scored = this.scored(row);
        return scored === null ? [] : [scored];
      })
      .toSorted((x, y) => {
        const dx = this.base.divisions.get(x.divisionId)?.ordinal ?? 0;
        const dy = this.base.divisions.get(y.divisionId)?.ordinal ?? 0;
        return (
          dx - dy ||
          x.stageOrdinal - y.stageOrdinal ||
          (x.pool ?? -1) - (y.pool ?? -1) ||
          x.round - y.round ||
          x.slot - y.slot
        );
      });
  }

  async matchesOfTournament(_db: Db, tournamentId: string): Promise<ScoredMatchRow[]> {
    return this.all().filter((row) => row.tournamentId === tournamentId);
  }

  async matchesOfDivision(_db: Db, divisionId: string): Promise<ScoredMatchRow[]> {
    return this.all().filter((row) => row.divisionId === divisionId);
  }

  async matchById(_db: Db, tournamentId: string, matchId: string): Promise<ScoredMatchRow | null> {
    return (
      this.all().find((row) => row.id === matchId && row.tournamentId === tournamentId) ?? null
    );
  }

  async updateMatch(
    _db: Db,
    matchId: string,
    expected: { readonly from: readonly TournamentMatchStatus[]; readonly version: number },
    patch: MatchPatch,
  ): Promise<ScoredMatchRow | null> {
    const row = this.base.matches.find((match) => match.id === matchId) as
      Mutable<MatchRow> | undefined;
    if (row === undefined) return null;
    const extra = this.extraOf(matchId);
    if (!expected.from.includes(row.status) || extra.version !== expected.version) return null;
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.entryA !== undefined) row.entryA = patch.entryA;
    if (patch.entryB !== undefined) row.entryB = patch.entryB;
    if (patch.winnerEntry !== undefined) row.winnerEntry = patch.winnerEntry;
    if (patch.winnerSide !== undefined) extra.winnerSide = patch.winnerSide;
    if (patch.outcome !== undefined) extra.outcome = patch.outcome;
    if (patch.games !== undefined) extra.games = [...patch.games];
    if (patch.reportedBySide !== undefined) extra.reportedBySide = patch.reportedBySide;
    if (patch.confirmDueAt !== undefined) extra.confirmDueAt = patch.confirmDueAt;
    if (patch.rulingRequiredAt !== undefined) extra.rulingRequiredAt = patch.rulingRequiredAt;
    if (patch.courtLabel !== undefined) extra.courtLabel = patch.courtLabel;
    if (patch.scheduledAt !== undefined) extra.scheduledAt = patch.scheduledAt;
    if (patch.workEntryId !== undefined) extra.workEntryId = patch.workEntryId;
    if (patch.bumpSchedule === true) extra.scheduleVersion += 1;
    if (extra.confirmDueAt !== null && row.status !== 'awaiting_confirmation') {
      // The migration's `tournament_matches_confirm_due_check`.
      throw new Error('confirm_due_at is set only while awaiting confirmation');
    }
    extra.version += 1;
    return this.scored(row);
  }

  async insertResult(_db: Db, input: NewResult): Promise<ResultRow> {
    this.tick += 1000;
    const row: ResultRow = {
      id: randomUUID(),
      matchId: input.matchId,
      kind: input.kind,
      games: [...input.games],
      outcome: input.outcome,
      winnerSide: input.winnerSide,
      reason: input.reason,
      actorUserId: input.actorUserId,
      createdAt: new Date(this.tick),
    };
    this.results.push(row);
    return row;
  }

  async resultsOf(_db: Db, matchIds: readonly string[]): Promise<ResultRow[]> {
    const wanted = new Set(matchIds);
    return this.results.filter((row) => wanted.has(row.matchId));
  }

  async overdueConfirmations(
    _db: Db,
    now: Date,
    limit: number,
  ): Promise<{ readonly tournamentId: string; readonly matchId: string }[]> {
    return this.all()
      .filter(
        (row) =>
          row.status === 'awaiting_confirmation' &&
          row.confirmDueAt !== null &&
          row.confirmDueAt.getTime() <= now.getTime(),
      )
      .slice(0, limit)
      .map((row) => ({ tournamentId: row.tournamentId, matchId: row.id }));
  }

  /** TASK-246: each tournament's shared-floor groups. */
  readonly courtGroups = new Map<string, TournamentCourtGroups>();

  async courtGroupsOf(_db: Db, tournamentId: string): Promise<TournamentCourtGroups> {
    return this.courtGroups.get(tournamentId) ?? [];
  }

  async setCourtGroups(
    _db: Db,
    tournamentId: string,
    groups: TournamentCourtGroups,
  ): Promise<void> {
    this.courtGroups.set(tournamentId, groups);
  }

  async setStageStatus(_db: Db, stageId: string, status: TournamentStageStatus): Promise<void> {
    const stage = this.base.stages.get(stageId);
    if (stage !== undefined) this.base.stages.set(stageId, { ...stage, status });
  }

  /** TASK-248: a stage's settings, as the jsonb column round-trips them. */
  async stageSettings(_db: Db, stageId: string): Promise<unknown> {
    return structuredClone(this.base.stageSettings.get(stageId) ?? null);
  }

  async setStageSettings(_db: Db, stageId: string, settings: unknown): Promise<void> {
    this.base.stageSettings.set(stageId, structuredClone(settings));
  }

  /** TASK-248a: a rotating-partner game's second players, by match and side. */
  readonly partners: MatchPartnerRow[] = [];

  async partnersOf(_db: Db, matchIds: readonly string[]): Promise<MatchPartnerRow[]> {
    const wanted = new Set(matchIds);
    return this.partners.filter((row) => wanted.has(row.matchId));
  }

  async insertPartners(
    _db: Db,
    stageId: string,
    round: number,
    partners: readonly {
      readonly slot: number;
      readonly side: MatchSide;
      readonly entryId: string;
    }[],
  ): Promise<void> {
    for (const partner of partners) {
      const match = this.base.matches.find(
        (row) => row.stageId === stageId && row.round === round && row.slot === partner.slot,
      );
      if (match !== undefined) {
        this.partners.push({ matchId: match.id, side: partner.side, entryId: partner.entryId });
      }
    }
  }
}
