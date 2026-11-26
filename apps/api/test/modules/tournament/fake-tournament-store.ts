/**
 * An in-memory `TournamentStore` for the tournament unit suites (TASK-244b).
 *
 * Every method the services call, with the same conditional semantics the SQL
 * has (a move from a state the row is not in answers `null`). `transaction`
 * runs one callback at a time, which is what the division's advisory lock
 * guarantees for the rows a test races; `locks` records every key asked for, so
 * a test can also assert the lock was taken. The SQL itself is the integration
 * suite's (`tournaments.integration.test.ts`).
 */

import { randomUUID } from 'node:crypto';

import {
  ADMISSION_HOLDS_PLACE,
  type AdmissionState,
  type RulesetStatus,
  type TournamentDivisionStatus,
  type TournamentSport,
  type TournamentStaffRole,
  type TournamentStatus,
} from '@jeiger/contracts';

import type {
  Db,
  DivisionPatch,
  DivisionRow,
  EntryRow,
  MatchRow,
  MemberEntryRow,
  MemberRow,
  NewAudit,
  NewDivision,
  NewEntry,
  NewMatch,
  NewMember,
  NewRuleset,
  NewStage,
  NewTournament,
  RulesetRow,
  StaffRow,
  StageRow,
  TournamentDraftPatch,
  TournamentRow,
  TournamentStore,
} from '../../../src/modules/tournament/tournament.store.js';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const DB: Db = { query: async () => [] } as unknown as Db;

/** A shallow copy, so a caller never holds the fake's own row. */
function copyOf<T extends object>(row: T): T {
  return { ...row };
}

export class FakeTournamentStore {
  readonly rulesets = new Map<string, Mutable<RulesetRow>>();
  readonly tournaments = new Map<string, Mutable<TournamentRow>>();
  readonly divisions = new Map<string, Mutable<DivisionRow>>();
  readonly entries = new Map<string, Mutable<EntryRow>>();
  readonly members = new Map<string, Mutable<MemberRow>>();
  readonly stages = new Map<string, StageRow>();
  readonly matches: MatchRow[] = [];
  readonly staff: StaffRow[] = [];
  readonly audit: NewAudit[] = [];
  readonly locks: string[] = [];
  /** A monotonically increasing clock for `createdAt`, so registration order is defined. */
  private tick = Date.parse('2026-11-01T00:00:00.000Z');
  private queue: Promise<unknown> = Promise.resolve();

  get pool(): Db {
    return DB;
  }

  /** The typed view of this fake the services take. */
  asStore(): TournamentStore {
    return this as unknown as TournamentStore;
  }

  private nextInstant(): Date {
    this.tick += 1000;
    return new Date(this.tick);
  }

  async transaction<T>(run: (db: Db) => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => run(DB));
    this.queue = result.catch(() => undefined);
    return result;
  }

  managerOf(db: Db): Db {
    return db;
  }

  async advisoryLock(_db: Db, key: string): Promise<void> {
    this.locks.push(key);
    // Yield, so racing callers would interleave here if `transaction` did not serialise them.
    await Promise.resolve();
  }

  /* ------------------------------------------------------------ rulesets */

  seedRuleset(row: Omit<RulesetRow, 'id' | 'createdAt'> & { readonly id?: string }): RulesetRow {
    const stored = { ...row, id: row.id ?? randomUUID(), createdAt: this.nextInstant() };
    this.rulesets.set(stored.id, stored);
    return stored;
  }

  async listRulesets(
    _db: Db,
    filter: { readonly sport?: TournamentSport; readonly status?: RulesetStatus },
  ): Promise<RulesetRow[]> {
    return [...this.rulesets.values()].filter(
      (row) =>
        (filter.sport === undefined || row.sport === filter.sport) &&
        (filter.status === undefined || row.status === filter.status),
    );
  }

  async rulesetById(_db: Db, id: string): Promise<RulesetRow | null> {
    return this.rulesets.get(id) ?? null;
  }

  async latestPublishedRuleset(_db: Db, sport: TournamentSport): Promise<RulesetRow | null> {
    const published = [...this.rulesets.values()]
      .filter((row) => row.sport === sport && row.status === 'published')
      .toSorted((a, b) => b.version - a.version);
    return published[0] ?? null;
  }

  async nextRulesetVersion(_db: Db, key: string): Promise<number> {
    const versions = [...this.rulesets.values()]
      .filter((row) => row.key === key)
      .map((row) => row.version);
    return versions.length === 0 ? 1 : Math.max(...versions) + 1;
  }

  async insertRuleset(_db: Db, input: NewRuleset): Promise<RulesetRow> {
    return this.seedRuleset({ ...input, status: 'draft', publishedAt: null });
  }

  async updateRulesetDraft(
    _db: Db,
    id: string,
    patch: { readonly name?: string; readonly settings?: unknown },
  ): Promise<RulesetRow | null> {
    const row = this.rulesets.get(id);
    if (row === undefined || row.status !== 'draft') return null;
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.settings !== undefined) row.settings = patch.settings;
    return { ...row };
  }

  async moveRuleset(
    _db: Db,
    id: string,
    from: RulesetStatus,
    to: RulesetStatus,
    now: Date,
  ): Promise<RulesetRow | null> {
    const row = this.rulesets.get(id);
    if (row === undefined || row.status !== from) return null;
    row.status = to;
    if (to === 'published') row.publishedAt = now;
    return { ...row };
  }

  /* --------------------------------------------------------- tournaments */

  async insertTournament(_db: Db, input: NewTournament): Promise<TournamentRow> {
    const at = this.nextInstant();
    const row: Mutable<TournamentRow> = {
      ...input,
      id: randomUUID(),
      rulesetSnapshot: null,
      status: 'draft',
      completionGrantAt: null,
      version: 0,
      createdAt: at,
      updatedAt: at,
    };
    this.tournaments.set(row.id, row);
    return { ...row };
  }

  async tournamentById(_db: Db, id: string): Promise<TournamentRow | null> {
    const row = this.tournaments.get(id);
    return row === undefined ? null : { ...row };
  }

  async updateTournamentDraft(
    _db: Db,
    id: string,
    patch: TournamentDraftPatch,
  ): Promise<TournamentRow | null> {
    const row = this.tournaments.get(id);
    if (row === undefined || row.status !== 'draft') return null;
    Object.assign(row, patch);
    row.version += 1;
    return { ...row };
  }

  async moveTournament(
    _db: Db,
    id: string,
    from: TournamentStatus,
    to: TournamentStatus,
    snapshot?: { readonly settings: unknown; readonly rulesetId: string; readonly at: Date },
  ): Promise<TournamentRow | null> {
    const row = this.tournaments.get(id);
    if (row === undefined || row.status !== from) return null;
    row.status = to;
    if (snapshot !== undefined) {
      row.rulesetSnapshot = snapshot.settings;
      row.rulesetId = snapshot.rulesetId;
      row.completionGrantAt = snapshot.at;
    }
    row.version += 1;
    return { ...row };
  }

  async listTournaments(
    _db: Db,
    filter: {
      readonly status?: TournamentStatus;
      readonly organizerUserId?: string;
      readonly limit: number;
      readonly offset: number;
    },
  ): Promise<{ readonly items: TournamentRow[]; readonly total: number }> {
    const all = [...this.tournaments.values()].filter(
      (row) =>
        (filter.status === undefined || row.status === filter.status) &&
        (filter.organizerUserId === undefined || row.organizerUserId === filter.organizerUserId),
    );
    return {
      items: all.slice(filter.offset, filter.offset + filter.limit).map(copyOf),
      total: all.length,
    };
  }

  async tournamentsOrganizedBy(_db: Db, userId: string): Promise<TournamentRow[]> {
    return [...this.tournaments.values()].filter((row) => row.organizerUserId === userId);
  }

  /* ----------------------------------------------------------- divisions */

  async divisionsOf(_db: Db, tournamentId: string): Promise<DivisionRow[]> {
    return [...this.divisions.values()]
      .filter((row) => row.tournamentId === tournamentId)
      .toSorted((a, b) => a.ordinal - b.ordinal)
      .map(copyOf);
  }

  async divisionById(
    _db: Db,
    tournamentId: string,
    divisionId: string,
  ): Promise<DivisionRow | null> {
    const row = this.divisions.get(divisionId);
    return row === undefined || row.tournamentId !== tournamentId ? null : { ...row };
  }

  async insertDivision(_db: Db, input: NewDivision): Promise<DivisionRow> {
    const ordinal = (await this.divisionsOf(DB, input.tournamentId)).length;
    const row: Mutable<DivisionRow> = { ...input, id: randomUUID(), status: 'active', ordinal };
    this.divisions.set(row.id, row);
    return { ...row };
  }

  async updateDivision(
    _db: Db,
    divisionId: string,
    patch: DivisionPatch,
  ): Promise<DivisionRow | null> {
    const row = this.divisions.get(divisionId);
    if (row === undefined) return null;
    Object.assign(row, patch);
    return { ...row };
  }

  async setDivisionStatus(
    _db: Db,
    divisionId: string,
    status: TournamentDivisionStatus,
  ): Promise<void> {
    const row = this.divisions.get(divisionId);
    if (row !== undefined) row.status = status;
  }

  async divisionCounts(
    _db: Db,
    tournamentId: string,
  ): Promise<ReadonlyMap<string, { readonly placesTaken: number; readonly waitlisted: number }>> {
    const counts = new Map<string, { placesTaken: number; waitlisted: number }>();
    for (const division of await this.divisionsOf(DB, tournamentId)) {
      const entries = [...this.entries.values()].filter(
        (entry) => entry.divisionId === division.id,
      );
      counts.set(division.id, {
        placesTaken: entries.filter((entry) => ADMISSION_HOLDS_PLACE.has(entry.admission)).length,
        waitlisted: entries.filter((entry) => entry.admission === 'waitlisted').length,
      });
    }
    return counts;
  }

  /* ------------------------------------------------------------- entries */

  async entriesOfDivision(_db: Db, divisionId: string): Promise<EntryRow[]> {
    return [...this.entries.values()]
      .filter((entry) => entry.divisionId === divisionId)
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map(copyOf);
  }

  async membersOf(_db: Db, entryIds: readonly string[]): Promise<MemberRow[]> {
    const wanted = new Set(entryIds);
    return [...this.members.values()].filter((member) => wanted.has(member.entryId)).map(copyOf);
  }

  async entryInTournament(
    _db: Db,
    tournamentId: string,
    entryId: string,
  ): Promise<EntryRow | null> {
    const entry = this.entries.get(entryId);
    if (entry === undefined) return null;
    const division = this.divisions.get(entry.divisionId);
    return division?.tournamentId === tournamentId ? { ...entry } : null;
  }

  async isEnteredInDivision(_db: Db, divisionId: string, userId: string): Promise<boolean> {
    return [...this.members.values()].some((member) => {
      const entry = this.entries.get(member.entryId);
      return (
        entry !== undefined &&
        entry.divisionId === divisionId &&
        member.userId === userId &&
        (member.status === 'invited' || member.status === 'accepted') &&
        entry.admission !== 'withdrawn' &&
        entry.admission !== 'disqualified'
      );
    });
  }

  async insertEntry(_db: Db, input: NewEntry): Promise<EntryRow> {
    const row: Mutable<EntryRow> = {
      ...input,
      id: randomUUID(),
      payment: 'not_required',
      seed: null,
      offerExpiresAt: null,
      createdAt: this.nextInstant(),
    };
    this.entries.set(row.id, row);
    return { ...row };
  }

  async insertMember(_db: Db, input: NewMember): Promise<MemberRow> {
    const row: Mutable<MemberRow> = { ...input, id: randomUUID() };
    this.members.set(row.id, row);
    return { ...row };
  }

  async moveAdmission(
    _db: Db,
    entryId: string,
    from: readonly AdmissionState[],
    to: AdmissionState,
    options: { readonly offerExpiresAt?: Date | null; readonly displayName?: string } = {},
  ): Promise<EntryRow | null> {
    const row = this.entries.get(entryId);
    if (row === undefined || !from.includes(row.admission)) return null;
    row.admission = to;
    row.offerExpiresAt = options.offerExpiresAt ?? null;
    if (options.displayName !== undefined) row.displayName = options.displayName;
    return { ...row };
  }

  async answerMember(
    _db: Db,
    memberId: string,
    to: 'accepted' | 'declined',
  ): Promise<MemberRow | null> {
    const row = this.members.get(memberId);
    if (row === undefined || row.status !== 'invited') return null;
    row.status = to;
    return { ...row };
  }

  async setSeed(_db: Db, entryId: string, seed: number | null): Promise<void> {
    const row = this.entries.get(entryId);
    if (row !== undefined) row.seed = seed;
  }

  async entriesOfMember(_db: Db, userId: string): Promise<MemberEntryRow[]> {
    const ids = new Set(
      [...this.members.values()].filter((member) => member.userId === userId).map((m) => m.entryId),
    );
    return [...ids].flatMap((id) => {
      const entry = this.entries.get(id);
      const division = entry === undefined ? undefined : this.divisions.get(entry.divisionId);
      const tournament =
        division === undefined ? undefined : this.tournaments.get(division.tournamentId);
      if (entry === undefined || division === undefined || tournament === undefined) return [];
      return [
        {
          entry: { ...entry },
          tournamentId: tournament.id,
          tournamentTitle: tournament.title,
          tournamentStatus: tournament.status,
          divisionName: division.name,
        },
      ];
    });
  }

  /* -------------------------------------------------------------- draws */

  async insertStage(_db: Db, input: NewStage): Promise<StageRow> {
    const row: StageRow = {
      id: randomUUID(),
      divisionId: input.divisionId,
      ordinal: input.ordinal,
      kind: input.kind,
      status: input.status,
    };
    this.stages.set(row.id, row);
    return row;
  }

  async insertMatches(_db: Db, stageId: string, matches: readonly NewMatch[]): Promise<void> {
    for (const match of matches) {
      this.matches.push({
        ...match,
        id: randomUUID(),
        stageId,
        status: 'unassigned',
        winnerEntry: null,
      });
    }
  }

  async stagesOf(_db: Db, divisionId: string): Promise<StageRow[]> {
    return [...this.stages.values()]
      .filter((stage) => stage.divisionId === divisionId)
      .toSorted((a, b) => a.ordinal - b.ordinal);
  }

  async matchesOf(_db: Db, stageIds: readonly string[]): Promise<MatchRow[]> {
    const wanted = new Set(stageIds);
    return this.matches.filter((match) => wanted.has(match.stageId));
  }

  /* --------------------------------------------------------------- staff */

  async staffOf(_db: Db, tournamentId: string): Promise<StaffRow[]> {
    return this.staff.filter((row) => row.tournamentId === tournamentId);
  }

  async upsertStaff(
    _db: Db,
    input: {
      readonly tournamentId: string;
      readonly userId: string;
      readonly role: TournamentStaffRole;
    },
  ): Promise<StaffRow> {
    const index = this.staff.findIndex(
      (row) => row.tournamentId === input.tournamentId && row.userId === input.userId,
    );
    const row: StaffRow = {
      tournamentId: input.tournamentId,
      userId: input.userId,
      role: input.role,
      createdAt: this.nextInstant(),
    };
    if (index === -1) this.staff.push(row);
    else this.staff[index] = row;
    return row;
  }

  async deleteStaff(_db: Db, tournamentId: string, userId: string): Promise<boolean> {
    const index = this.staff.findIndex(
      (row) => row.tournamentId === tournamentId && row.userId === userId,
    );
    if (index === -1) return false;
    this.staff.splice(index, 1);
    return true;
  }

  async insertAudit(_db: Db, input: NewAudit): Promise<void> {
    this.audit.push(input);
  }
}
