/**
 * Every SQL statement the tournament module runs (TASK-244b, PDD §8.14). Rows in,
 * rows out; every rule is a service's or `@jeiger/contracts`'.
 *
 * Methods take the `Db` they run on, so a service composes them inside one
 * transaction (`transaction(fn)`) and a read outside one runs on the pool. An
 * `UPDATE … RETURNING` is wrapped in a CTE, because TypeORM's `query` answers a
 * bare one with `[rows, count]` (P50).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AdmissionStateSchema,
  RulesetStatusSchema,
  TournamentDivisionStatusSchema,
  TournamentEntryKindSchema,
  TournamentFeePayerSchema,
  TournamentFormatSchema,
  TournamentFormatSettingsSchema,
  TournamentMatchStatusSchema,
  TournamentMemberRoleSchema,
  TournamentMemberStatusSchema,
  TournamentPaymentStateSchema,
  TournamentSportSchema,
  TournamentStaffRoleSchema,
  TournamentStageKindSchema,
  TournamentStageStatusSchema,
  TournamentStatusSchema,
  type AdmissionState,
  type DrawSource,
  type RulesetStatus,
  type TournamentAuditAction,
  type TournamentDivisionStatus,
  type TournamentEntryKind,
  type TournamentFeePayer,
  type TournamentFormat,
  type TournamentFormatSettings,
  type TournamentMatchStatus,
  type TournamentMemberRole,
  type TournamentMemberStatus,
  type TournamentPaymentState,
  type TournamentSport,
  type TournamentStaffRole,
  type TournamentStageKind,
  type TournamentStageStatus,
  type TournamentStatus,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

/** What a statement runs on: the pool's manager or a transaction's. */
export type Db = Pick<EntityManager, 'query'>;

/* ------------------------------------------------------------------- rows */

export interface RulesetRow {
  readonly id: string;
  readonly sport: TournamentSport;
  readonly key: string;
  readonly version: number;
  readonly name: string;
  readonly settings: unknown;
  readonly status: RulesetStatus;
  readonly createdBy: string | null;
  readonly publishedAt: Date | null;
  readonly createdAt: Date;
}

export interface TournamentRow {
  readonly id: string;
  readonly organizerUserId: string | null;
  readonly sport: TournamentSport;
  readonly title: string;
  readonly description: string | null;
  readonly region: string;
  readonly currency: string;
  readonly timezone: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly rulesetId: string;
  readonly rulesetSnapshot: unknown;
  readonly status: TournamentStatus;
  readonly completionGrantAt: Date | null;
  readonly feePayer: TournamentFeePayer;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface DivisionRow {
  readonly id: string;
  readonly tournamentId: string;
  readonly name: string;
  readonly entryKind: TournamentEntryKind;
  readonly teamSize: number;
  readonly format: TournamentFormat;
  readonly formatSettings: TournamentFormatSettings;
  readonly capacity: number;
  readonly entryFeeMinor: number;
  readonly status: TournamentDivisionStatus;
  readonly ordinal: number;
}

export interface EntryRow {
  readonly id: string;
  readonly divisionId: string;
  readonly captainUserId: string | null;
  readonly displayName: string;
  readonly admission: AdmissionState;
  readonly payment: TournamentPaymentState;
  readonly seed: number | null;
  readonly offerExpiresAt: Date | null;
  readonly createdAt: Date;
}

export interface MemberRow {
  readonly id: string;
  readonly entryId: string;
  readonly userId: string | null;
  readonly displayName: string;
  readonly role: TournamentMemberRole;
  readonly status: TournamentMemberStatus;
  readonly inviteExpiresAt: Date | null;
}

export interface StageRow {
  readonly id: string;
  readonly divisionId: string;
  readonly ordinal: number;
  readonly kind: TournamentStageKind;
  readonly status: TournamentStageStatus;
}

export interface MatchRow {
  readonly id: string;
  readonly stageId: string;
  readonly pool: number | null;
  readonly round: number;
  readonly slot: number;
  readonly entryA: string | null;
  readonly entryB: string | null;
  readonly sourceA: DrawSource;
  readonly sourceB: DrawSource;
  readonly thirdPlace: boolean;
  readonly status: TournamentMatchStatus;
  readonly winnerEntry: string | null;
}

export interface StaffRow {
  readonly tournamentId: string;
  readonly userId: string;
  readonly role: TournamentStaffRole;
  readonly createdAt: Date;
}

/** An entry a person is a member of, with where it is (the `AUTH-6` export, "my entries"). */
export interface MemberEntryRow {
  readonly entry: EntryRow;
  readonly tournamentId: string;
  readonly tournamentTitle: string;
  readonly tournamentStatus: TournamentStatus;
  readonly divisionName: string;
}

/* ----------------------------------------------------------------- inputs */

export interface NewRuleset {
  readonly sport: TournamentSport;
  readonly key: string;
  readonly version: number;
  readonly name: string;
  readonly settings: unknown;
  readonly createdBy: string | null;
}

export interface NewTournament {
  readonly organizerUserId: string;
  readonly sport: TournamentSport;
  readonly title: string;
  readonly description: string | null;
  readonly region: string;
  readonly currency: string;
  readonly timezone: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly rulesetId: string;
  readonly feePayer: TournamentFeePayer;
}

export type TournamentDraftPatch = Partial<
  Pick<
    NewTournament,
    | 'title'
    | 'description'
    | 'region'
    | 'currency'
    | 'timezone'
    | 'startsAt'
    | 'endsAt'
    | 'rulesetId'
    | 'feePayer'
  >
>;

export interface NewDivision {
  readonly tournamentId: string;
  readonly name: string;
  readonly entryKind: TournamentEntryKind;
  readonly teamSize: number;
  readonly format: TournamentFormat;
  readonly formatSettings: TournamentFormatSettings;
  readonly capacity: number;
  readonly entryFeeMinor: number;
}

export type DivisionPatch = Partial<Omit<NewDivision, 'tournamentId'>>;

export interface NewEntry {
  readonly divisionId: string;
  readonly captainUserId: string;
  readonly displayName: string;
  readonly admission: AdmissionState;
}

export interface NewMember {
  readonly entryId: string;
  readonly userId: string;
  readonly displayName: string;
  readonly role: TournamentMemberRole;
  readonly status: TournamentMemberStatus;
  readonly inviteExpiresAt: Date | null;
}

export interface NewStage {
  readonly divisionId: string;
  readonly ordinal: number;
  readonly kind: TournamentStageKind;
  readonly settings: unknown;
  readonly status: TournamentStageStatus;
}

export interface NewMatch {
  readonly pool: number | null;
  readonly round: number;
  readonly slot: number;
  readonly entryA: string | null;
  readonly entryB: string | null;
  readonly sourceA: DrawSource;
  readonly sourceB: DrawSource;
  readonly thirdPlace: boolean;
}

export interface NewAudit {
  readonly tournamentId: string;
  readonly actorUserId: string | null;
  readonly action: TournamentAuditAction;
  readonly entryId?: string | null;
  readonly reason?: string | null;
  readonly detail?: Readonly<Record<string, unknown>>;
}

/* ------------------------------------------------------------- raw mapping */

type Raw = Record<string, unknown>;

const str = (value: unknown): string => String(value);
const strOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);
const dateOf = (value: unknown): Date => new Date(value as string | Date);
const dateOrNull = (value: unknown): Date | null =>
  value === null || value === undefined ? null : new Date(value as string | Date);
const intOrNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

function rulesetOf(raw: Raw): RulesetRow {
  return {
    id: str(raw['id']),
    sport: TournamentSportSchema.parse(raw['sport']),
    key: str(raw['key']),
    version: Number(raw['version']),
    name: str(raw['name']),
    settings: raw['settings'],
    status: RulesetStatusSchema.parse(raw['status']),
    createdBy: strOrNull(raw['created_by']),
    publishedAt: dateOrNull(raw['published_at']),
    createdAt: dateOf(raw['created_at']),
  };
}

function tournamentOf(raw: Raw): TournamentRow {
  return {
    id: str(raw['id']),
    organizerUserId: strOrNull(raw['organizer_user_id']),
    sport: TournamentSportSchema.parse(raw['sport']),
    title: str(raw['title']),
    description: strOrNull(raw['description']),
    region: str(raw['region']),
    currency: str(raw['currency']),
    timezone: str(raw['timezone']),
    startsAt: dateOf(raw['starts_at']),
    endsAt: dateOf(raw['ends_at']),
    rulesetId: str(raw['ruleset_id']),
    rulesetSnapshot: raw['ruleset_snapshot'] ?? null,
    status: TournamentStatusSchema.parse(raw['status']),
    completionGrantAt: dateOrNull(raw['completion_grant_at']),
    feePayer: TournamentFeePayerSchema.parse(raw['fee_payer']),
    version: Number(raw['version']),
    createdAt: dateOf(raw['created_at']),
    updatedAt: dateOf(raw['updated_at']),
  };
}

/** A stored `format_settings` read leniently: an absent field is its empty value. */
function formatSettingsOf(value: unknown): TournamentFormatSettings {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Raw;
  return TournamentFormatSettingsSchema.parse({
    pools: raw['pools'] ?? null,
    qualifiersPerPool: raw['qualifiersPerPool'] ?? null,
    thirdPlace: raw['thirdPlace'] === true,
  });
}

function divisionOf(raw: Raw): DivisionRow {
  return {
    id: str(raw['id']),
    tournamentId: str(raw['tournament_id']),
    name: str(raw['name']),
    entryKind: TournamentEntryKindSchema.parse(raw['entry_kind']),
    teamSize: Number(raw['team_size']),
    format: TournamentFormatSchema.parse(raw['format']),
    formatSettings: formatSettingsOf(raw['format_settings']),
    capacity: Number(raw['capacity']),
    entryFeeMinor: Number(raw['entry_fee_minor']),
    status: TournamentDivisionStatusSchema.parse(raw['status']),
    ordinal: Number(raw['ordinal']),
  };
}

function entryOf(raw: Raw): EntryRow {
  return {
    id: str(raw['id']),
    divisionId: str(raw['division_id']),
    captainUserId: strOrNull(raw['captain_user_id']),
    displayName: str(raw['display_name']),
    admission: AdmissionStateSchema.parse(raw['admission']),
    payment: TournamentPaymentStateSchema.parse(raw['payment']),
    seed: intOrNull(raw['seed']),
    offerExpiresAt: dateOrNull(raw['offer_expires_at']),
    createdAt: dateOf(raw['created_at']),
  };
}

function memberOf(raw: Raw): MemberRow {
  return {
    id: str(raw['id']),
    entryId: str(raw['entry_id']),
    userId: strOrNull(raw['user_id']),
    displayName: str(raw['display_name']),
    role: TournamentMemberRoleSchema.parse(raw['role']),
    status: TournamentMemberStatusSchema.parse(raw['status']),
    inviteExpiresAt: dateOrNull(raw['invite_expires_at']),
  };
}

function stageOf(raw: Raw): StageRow {
  return {
    id: str(raw['id']),
    divisionId: str(raw['division_id']),
    ordinal: Number(raw['ordinal']),
    kind: TournamentStageKindSchema.parse(raw['kind']),
    status: TournamentStageStatusSchema.parse(raw['status']),
  };
}

function matchOf(raw: Raw): MatchRow {
  return {
    id: str(raw['id']),
    stageId: str(raw['stage_id']),
    pool: intOrNull(raw['pool']),
    round: Number(raw['round']),
    slot: Number(raw['slot']),
    entryA: strOrNull(raw['entry_a']),
    entryB: strOrNull(raw['entry_b']),
    sourceA: raw['source_a'] as DrawSource,
    sourceB: raw['source_b'] as DrawSource,
    thirdPlace: raw['third_place'] === true,
    status: TournamentMatchStatusSchema.parse(raw['status']),
    winnerEntry: strOrNull(raw['winner_entry']),
  };
}

function staffOf(raw: Raw): StaffRow {
  return {
    tournamentId: str(raw['tournament_id']),
    userId: str(raw['user_id']),
    role: TournamentStaffRoleSchema.parse(raw['role']),
    createdAt: dateOf(raw['created_at']),
  };
}

const RULESET_COLUMNS = `id, sport, key, version, name, settings, status, created_by, published_at,
  created_at`;
const TOURNAMENT_COLUMNS = `id, organizer_user_id, sport, title, description, region, currency,
  timezone, starts_at, ends_at, ruleset_id, ruleset_snapshot, status, completion_grant_at,
  fee_payer, version, created_at, updated_at`;
const DIVISION_COLUMNS = `id, tournament_id, name, entry_kind, team_size, format, format_settings,
  capacity, entry_fee_minor, status, ordinal`;
const ENTRY_COLUMNS = `id, division_id, captain_user_id, display_name, admission, payment, seed,
  offer_expires_at, created_at`;
const MEMBER_COLUMNS = `id, entry_id, user_id, display_name, role, status, invite_expires_at`;
const MATCH_COLUMNS = `id, stage_id, pool, round, slot, entry_a, entry_b, source_a, source_b,
  third_place, status, winner_entry`;

/** The advisory-lock key of one division's capacity (`ADMISSION_HOLDS_PLACE` sums). */
export function divisionLockKey(divisionId: string): string {
  return `tournament-division:${divisionId}`;
}

@Injectable()
export class TournamentStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** The pool's manager, for a read outside a transaction. */
  get pool(): Db {
    return this.dataSource.manager;
  }

  async transaction<T>(run: (db: Db) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(async (manager) => run(manager));
  }

  /** The `EntityManager` a transaction's `Db` is — for `AuditService.record(…, manager)`. */
  managerOf(db: Db): EntityManager {
    return db as EntityManager;
  }

  async advisoryLock(db: Db, key: string): Promise<void> {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
  }

  /* ------------------------------------------------------------ rulesets */

  async listRulesets(
    db: Db,
    filter: { readonly sport?: TournamentSport; readonly status?: RulesetStatus },
  ): Promise<RulesetRow[]> {
    const rows = (await db.query(
      `SELECT ${RULESET_COLUMNS} FROM tournament_rulesets
        WHERE ($1::text IS NULL OR sport = $1) AND ($2::text IS NULL OR status = $2)
        ORDER BY sport, key, version DESC`,
      [filter.sport ?? null, filter.status ?? null],
    )) as Raw[];
    return rows.map(rulesetOf);
  }

  async rulesetById(db: Db, id: string): Promise<RulesetRow | null> {
    const rows = (await db.query(
      `SELECT ${RULESET_COLUMNS} FROM tournament_rulesets WHERE id = $1`,
      [id],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : rulesetOf(row);
  }

  /** The newest published version for a sport, the default a new tournament takes. */
  async latestPublishedRuleset(db: Db, sport: TournamentSport): Promise<RulesetRow | null> {
    const rows = (await db.query(
      `SELECT ${RULESET_COLUMNS} FROM tournament_rulesets
        WHERE sport = $1 AND status = 'published'
        ORDER BY published_at DESC, version DESC LIMIT 1`,
      [sport],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : rulesetOf(row);
  }

  /** The next version number of a key; call under `advisoryLock('tournament-ruleset:<key>')`. */
  async nextRulesetVersion(db: Db, key: string): Promise<number> {
    const rows = (await db.query(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next FROM tournament_rulesets WHERE key = $1`,
      [key],
    )) as Raw[];
    return Number(rows[0]?.['next'] ?? 1);
  }

  async insertRuleset(db: Db, input: NewRuleset): Promise<RulesetRow> {
    const rows = (await db.query(
      `INSERT INTO tournament_rulesets (sport, key, version, name, settings, created_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       RETURNING ${RULESET_COLUMNS}`,
      [
        input.sport,
        input.key,
        input.version,
        input.name,
        JSON.stringify(input.settings),
        input.createdBy,
      ],
    )) as Raw[];
    return rulesetOf(rows[0] ?? {});
  }

  /** Edit a draft; `null` when the row is not a draft (or not there). */
  async updateRulesetDraft(
    db: Db,
    id: string,
    patch: { readonly name?: string; readonly settings?: unknown },
  ): Promise<RulesetRow | null> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_rulesets
            SET name = COALESCE($2, name),
                settings = COALESCE($3::jsonb, settings),
                updated_at = now()
          WHERE id = $1 AND status = 'draft'
          RETURNING ${RULESET_COLUMNS})
       SELECT * FROM changed`,
      [
        id,
        patch.name ?? null,
        patch.settings === undefined ? null : JSON.stringify(patch.settings),
      ],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : rulesetOf(row);
  }

  /** `draft → published` or `published → retired`; `null` when the row was not in `from`. */
  async moveRuleset(
    db: Db,
    id: string,
    from: RulesetStatus,
    to: RulesetStatus,
    now: Date,
  ): Promise<RulesetRow | null> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_rulesets
            SET status = $3::text,
                published_at = CASE WHEN $3::text = 'published' THEN $4::timestamptz
                                    ELSE published_at END,
                retired_at = CASE WHEN $3::text = 'retired' THEN $4::timestamptz ELSE retired_at END,
                updated_at = $4::timestamptz
          WHERE id = $1 AND status = $2::text
          RETURNING ${RULESET_COLUMNS})
       SELECT * FROM changed`,
      [id, from, to, now],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : rulesetOf(row);
  }

  /* --------------------------------------------------------- tournaments */

  async insertTournament(db: Db, input: NewTournament): Promise<TournamentRow> {
    const rows = (await db.query(
      `INSERT INTO tournaments (organizer_user_id, sport, title, description, region, currency,
         timezone, starts_at, ends_at, ruleset_id, fee_payer)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING ${TOURNAMENT_COLUMNS}`,
      [
        input.organizerUserId,
        input.sport,
        input.title,
        input.description,
        input.region,
        input.currency,
        input.timezone,
        input.startsAt,
        input.endsAt,
        input.rulesetId,
        input.feePayer,
      ],
    )) as Raw[];
    return tournamentOf(rows[0] ?? {});
  }

  async tournamentById(
    db: Db,
    id: string,
    options: { readonly forUpdate?: boolean; readonly forShare?: boolean } = {},
  ): Promise<TournamentRow | null> {
    // FOR SHARE: many registrations at once, none while the organizer moves the row.
    const lock =
      options.forUpdate === true ? ' FOR UPDATE' : options.forShare === true ? ' FOR SHARE' : '';
    const rows = (await db.query(
      `SELECT ${TOURNAMENT_COLUMNS} FROM tournaments WHERE id = $1${lock}`,
      [id],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : tournamentOf(row);
  }

  /** Edit a draft's fields; `null` when it is no longer a draft. */
  async updateTournamentDraft(
    db: Db,
    id: string,
    patch: TournamentDraftPatch,
  ): Promise<TournamentRow | null> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournaments
            SET title = COALESCE($2, title),
                description = CASE WHEN $3::boolean THEN $4 ELSE description END,
                region = COALESCE($5, region),
                currency = COALESCE($6, currency),
                timezone = COALESCE($7, timezone),
                starts_at = COALESCE($8, starts_at),
                ends_at = COALESCE($9, ends_at),
                ruleset_id = COALESCE($10, ruleset_id),
                fee_payer = COALESCE($11, fee_payer),
                version = version + 1,
                updated_at = now()
          WHERE id = $1 AND status = 'draft'
          RETURNING ${TOURNAMENT_COLUMNS})
       SELECT * FROM changed`,
      [
        id,
        patch.title ?? null,
        patch.description !== undefined,
        patch.description ?? null,
        patch.region ?? null,
        patch.currency ?? null,
        patch.timezone ?? null,
        patch.startsAt ?? null,
        patch.endsAt ?? null,
        patch.rulesetId ?? null,
        patch.feePayer ?? null,
      ],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : tournamentOf(row);
  }

  /**
   * Move a tournament from `from` to `to`; `null` when it had moved. Publishing
   * also writes the snapshot and the completion grant (`snapshot`).
   */
  async moveTournament(
    db: Db,
    id: string,
    from: TournamentStatus,
    to: TournamentStatus,
    snapshot?: { readonly settings: unknown; readonly rulesetId: string; readonly at: Date },
  ): Promise<TournamentRow | null> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournaments
            SET status = $3,
                ruleset_snapshot = COALESCE($4::jsonb, ruleset_snapshot),
                ruleset_id = COALESCE($5, ruleset_id),
                completion_grant_at = COALESCE($6, completion_grant_at),
                version = version + 1,
                updated_at = now()
          WHERE id = $1 AND status = $2
          RETURNING ${TOURNAMENT_COLUMNS})
       SELECT * FROM changed`,
      [
        id,
        from,
        to,
        snapshot === undefined ? null : JSON.stringify(snapshot.settings),
        snapshot?.rulesetId ?? null,
        snapshot?.at ?? null,
      ],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : tournamentOf(row);
  }

  async listTournaments(
    db: Db,
    filter: {
      readonly status?: TournamentStatus;
      readonly organizerUserId?: string;
      readonly limit: number;
      readonly offset: number;
    },
  ): Promise<{ readonly items: TournamentRow[]; readonly total: number }> {
    const where = `($1::text IS NULL OR status = $1) AND ($2::uuid IS NULL OR organizer_user_id = $2)`;
    const params = [filter.status ?? null, filter.organizerUserId ?? null];
    const rows = (await db.query(
      `SELECT ${TOURNAMENT_COLUMNS} FROM tournaments WHERE ${where}
        ORDER BY created_at DESC, id LIMIT $3 OFFSET $4`,
      [...params, filter.limit, filter.offset],
    )) as Raw[];
    const counted = (await db.query(
      `SELECT count(*)::int AS total FROM tournaments WHERE ${where}`,
      params,
    )) as Raw[];
    return { items: rows.map(tournamentOf), total: Number(counted[0]?.['total'] ?? 0) };
  }

  /** Tournaments organized by a person, any status (erasure, export). */
  async tournamentsOrganizedBy(db: Db, userId: string): Promise<TournamentRow[]> {
    const rows = (await db.query(
      `SELECT ${TOURNAMENT_COLUMNS} FROM tournaments WHERE organizer_user_id = $1
        ORDER BY created_at`,
      [userId],
    )) as Raw[];
    return rows.map(tournamentOf);
  }

  /* ----------------------------------------------------------- divisions */

  async divisionsOf(db: Db, tournamentId: string): Promise<DivisionRow[]> {
    const rows = (await db.query(
      `SELECT ${DIVISION_COLUMNS} FROM tournament_divisions WHERE tournament_id = $1
        ORDER BY ordinal`,
      [tournamentId],
    )) as Raw[];
    return rows.map(divisionOf);
  }

  async divisionById(
    db: Db,
    tournamentId: string,
    divisionId: string,
  ): Promise<DivisionRow | null> {
    const rows = (await db.query(
      `SELECT ${DIVISION_COLUMNS} FROM tournament_divisions WHERE id = $1 AND tournament_id = $2`,
      [divisionId, tournamentId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : divisionOf(row);
  }

  async insertDivision(db: Db, input: NewDivision): Promise<DivisionRow> {
    const rows = (await db.query(
      `INSERT INTO tournament_divisions (tournament_id, name, entry_kind, team_size, format,
         format_settings, capacity, entry_fee_minor, ordinal)
       SELECT $1::uuid, $2::text, $3::text, $4::int, $5::text, $6::jsonb, $7::int, $8::bigint,
              COALESCE(MAX(ordinal) + 1, 0)
         FROM tournament_divisions WHERE tournament_id = $1::uuid
       RETURNING ${DIVISION_COLUMNS}`,
      [
        input.tournamentId,
        input.name,
        input.entryKind,
        input.teamSize,
        input.format,
        JSON.stringify(input.formatSettings),
        input.capacity,
        input.entryFeeMinor,
      ],
    )) as Raw[];
    return divisionOf(rows[0] ?? {});
  }

  async updateDivision(
    db: Db,
    divisionId: string,
    patch: DivisionPatch,
  ): Promise<DivisionRow | null> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_divisions
            SET name = COALESCE($2, name),
                entry_kind = COALESCE($3, entry_kind),
                team_size = COALESCE($4, team_size),
                format = COALESCE($5, format),
                format_settings = COALESCE($6::jsonb, format_settings),
                capacity = COALESCE($7, capacity),
                entry_fee_minor = COALESCE($8, entry_fee_minor),
                updated_at = now()
          WHERE id = $1
          RETURNING ${DIVISION_COLUMNS})
       SELECT * FROM changed`,
      [
        divisionId,
        patch.name ?? null,
        patch.entryKind ?? null,
        patch.teamSize ?? null,
        patch.format ?? null,
        patch.formatSettings === undefined ? null : JSON.stringify(patch.formatSettings),
        patch.capacity ?? null,
        patch.entryFeeMinor ?? null,
      ],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : divisionOf(row);
  }

  async setDivisionStatus(
    db: Db,
    divisionId: string,
    status: TournamentDivisionStatus,
  ): Promise<void> {
    await db.query(
      `UPDATE tournament_divisions SET status = $2, updated_at = now() WHERE id = $1`,
      [divisionId, status],
    );
  }

  /** Places taken and waitlist length per division of a tournament. */
  async divisionCounts(
    db: Db,
    tournamentId: string,
  ): Promise<ReadonlyMap<string, { readonly placesTaken: number; readonly waitlisted: number }>> {
    const rows = (await db.query(
      `SELECT d.id,
              count(e.id) FILTER (
                WHERE e.admission IN ('pending_partner', 'pending_payment', 'offered', 'confirmed')
              )::int AS places_taken,
              count(e.id) FILTER (WHERE e.admission = 'waitlisted')::int AS waitlisted
         FROM tournament_divisions d
         LEFT JOIN tournament_entries e ON e.division_id = d.id
        WHERE d.tournament_id = $1
        GROUP BY d.id`,
      [tournamentId],
    )) as Raw[];
    return new Map(
      rows.map((row) => [
        str(row['id']),
        { placesTaken: Number(row['places_taken']), waitlisted: Number(row['waitlisted']) },
      ]),
    );
  }

  /* ------------------------------------------------------------- entries */

  async entriesOfDivision(db: Db, divisionId: string): Promise<EntryRow[]> {
    const rows = (await db.query(
      `SELECT ${ENTRY_COLUMNS} FROM tournament_entries WHERE division_id = $1
        ORDER BY created_at, id`,
      [divisionId],
    )) as Raw[];
    return rows.map(entryOf);
  }

  async membersOf(db: Db, entryIds: readonly string[]): Promise<MemberRow[]> {
    if (entryIds.length === 0) return [];
    const rows = (await db.query(
      `SELECT ${MEMBER_COLUMNS} FROM tournament_entry_members WHERE entry_id = ANY($1::uuid[])
        ORDER BY created_at, id`,
      [entryIds],
    )) as Raw[];
    return rows.map(memberOf);
  }

  /** One entry of a tournament (scoped, so another tournament's id is not found). */
  async entryInTournament(db: Db, tournamentId: string, entryId: string): Promise<EntryRow | null> {
    const rows = (await db.query(
      `SELECT e.id, e.division_id, e.captain_user_id, e.display_name, e.admission, e.payment,
              e.seed, e.offer_expires_at, e.created_at
         FROM tournament_entries e
         JOIN tournament_divisions d ON d.id = e.division_id
        WHERE e.id = $1 AND d.tournament_id = $2`,
      [entryId, tournamentId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : entryOf(row);
  }

  /** Whether a person is on a live entry (any admission but withdrawn/disqualified) in a division. */
  async isEnteredInDivision(db: Db, divisionId: string, userId: string): Promise<boolean> {
    const rows = (await db.query(
      `SELECT 1 FROM tournament_entry_members m
         JOIN tournament_entries e ON e.id = m.entry_id
        WHERE e.division_id = $1 AND m.user_id = $2
          AND m.status IN ('invited', 'accepted')
          AND e.admission NOT IN ('withdrawn', 'disqualified')
        LIMIT 1`,
      [divisionId, userId],
    )) as Raw[];
    return rows.length > 0;
  }

  async insertEntry(db: Db, input: NewEntry): Promise<EntryRow> {
    const rows = (await db.query(
      `INSERT INTO tournament_entries (division_id, captain_user_id, display_name, admission)
       VALUES ($1, $2, $3, $4)
       RETURNING ${ENTRY_COLUMNS}`,
      [input.divisionId, input.captainUserId, input.displayName, input.admission],
    )) as Raw[];
    return entryOf(rows[0] ?? {});
  }

  async insertMember(db: Db, input: NewMember): Promise<MemberRow> {
    const rows = (await db.query(
      `INSERT INTO tournament_entry_members (entry_id, user_id, display_name, role, status,
         invite_expires_at, responded_at)
       VALUES ($1, $2, $3, $4, $5::text, $6, CASE WHEN $5::text = 'accepted' THEN now() END)
       RETURNING ${MEMBER_COLUMNS}`,
      [
        input.entryId,
        input.userId,
        input.displayName,
        input.role,
        input.status,
        input.inviteExpiresAt,
      ],
    )) as Raw[];
    return memberOf(rows[0] ?? {});
  }

  /**
   * Move an entry's admission from one of `from` to `to`; `null` when it was in
   * none of them. `offerExpiresAt` is written with it (and cleared otherwise),
   * which is what the `offered ⇔ offer_expires_at` CHECK asks.
   */
  async moveAdmission(
    db: Db,
    entryId: string,
    from: readonly AdmissionState[],
    to: AdmissionState,
    options: { readonly offerExpiresAt?: Date | null; readonly displayName?: string } = {},
  ): Promise<EntryRow | null> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_entries
            SET admission = $3,
                offer_expires_at = $4,
                display_name = COALESCE($5, display_name),
                updated_at = now()
          WHERE id = $1 AND admission = ANY($2::text[])
          RETURNING ${ENTRY_COLUMNS})
       SELECT * FROM changed`,
      [entryId, from, to, options.offerExpiresAt ?? null, options.displayName ?? null],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : entryOf(row);
  }

  /** Answer an invitation (or lapse it); `null` when the member was not `invited`. */
  async answerMember(
    db: Db,
    memberId: string,
    to: 'accepted' | 'declined',
    now: Date,
  ): Promise<MemberRow | null> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_entry_members
            SET status = $2, responded_at = $3
          WHERE id = $1 AND status = 'invited'
          RETURNING ${MEMBER_COLUMNS})
       SELECT * FROM changed`,
      [memberId, to, now],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : memberOf(row);
  }

  async setSeed(db: Db, entryId: string, seed: number | null): Promise<void> {
    await db.query(`UPDATE tournament_entries SET seed = $2, updated_at = now() WHERE id = $1`, [
      entryId,
      seed,
    ]);
  }

  /** Every entry a person is a member of, newest first, with its tournament and division. */
  async entriesOfMember(db: Db, userId: string): Promise<MemberEntryRow[]> {
    const rows = (await db.query(
      `SELECT DISTINCT e.id, e.division_id, e.captain_user_id, e.display_name, e.admission,
              e.payment, e.seed, e.offer_expires_at, e.created_at,
              t.id AS tournament_id, t.title AS tournament_title, t.status AS tournament_status,
              d.name AS division_name
         FROM tournament_entry_members m
         JOIN tournament_entries e ON e.id = m.entry_id
         JOIN tournament_divisions d ON d.id = e.division_id
         JOIN tournaments t ON t.id = d.tournament_id
        WHERE m.user_id = $1
        ORDER BY e.created_at DESC, e.id`,
      [userId],
    )) as Raw[];
    return rows.map((row) => ({
      entry: entryOf(row),
      tournamentId: str(row['tournament_id']),
      tournamentTitle: str(row['tournament_title']),
      tournamentStatus: TournamentStatusSchema.parse(row['tournament_status']),
      divisionName: str(row['division_name']),
    }));
  }

  /* -------------------------------------------------------------- draws */

  async insertStage(db: Db, input: NewStage): Promise<StageRow> {
    const rows = (await db.query(
      `INSERT INTO tournament_stages (division_id, ordinal, kind, settings, status)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       RETURNING id, division_id, ordinal, kind, status`,
      [input.divisionId, input.ordinal, input.kind, JSON.stringify(input.settings), input.status],
    )) as Raw[];
    return stageOf(rows[0] ?? {});
  }

  async insertMatches(db: Db, stageId: string, matches: readonly NewMatch[]): Promise<void> {
    if (matches.length === 0) return;
    await db.query(
      `INSERT INTO tournament_matches (stage_id, pool, round, slot, entry_a, entry_b, source_a,
         source_b, third_place)
       SELECT $1, m.pool, m.round, m.slot, m.entry_a, m.entry_b, m.source_a, m.source_b,
              m.third_place
         FROM jsonb_to_recordset($2::jsonb) AS m(pool int, round int, slot int, entry_a uuid,
              entry_b uuid, source_a jsonb, source_b jsonb, third_place boolean)`,
      [
        stageId,
        JSON.stringify(
          matches.map((match) => ({
            pool: match.pool,
            round: match.round,
            slot: match.slot,
            entry_a: match.entryA,
            entry_b: match.entryB,
            source_a: match.sourceA,
            source_b: match.sourceB,
            third_place: match.thirdPlace,
          })),
        ),
      ],
    );
  }

  async stagesOf(db: Db, divisionId: string): Promise<StageRow[]> {
    const rows = (await db.query(
      `SELECT id, division_id, ordinal, kind, status FROM tournament_stages
        WHERE division_id = $1 ORDER BY ordinal`,
      [divisionId],
    )) as Raw[];
    return rows.map(stageOf);
  }

  async matchesOf(db: Db, stageIds: readonly string[]): Promise<MatchRow[]> {
    if (stageIds.length === 0) return [];
    const rows = (await db.query(
      `SELECT ${MATCH_COLUMNS} FROM tournament_matches WHERE stage_id = ANY($1::uuid[])
        ORDER BY stage_id, COALESCE(pool, -1), round, slot`,
      [stageIds],
    )) as Raw[];
    return rows.map(matchOf);
  }

  /* --------------------------------------------------------------- staff */

  async staffOf(db: Db, tournamentId: string): Promise<StaffRow[]> {
    const rows = (await db.query(
      `SELECT tournament_id, user_id, role, created_at FROM tournament_staff
        WHERE tournament_id = $1 ORDER BY created_at, user_id`,
      [tournamentId],
    )) as Raw[];
    return rows.map(staffOf);
  }

  async upsertStaff(
    db: Db,
    input: {
      readonly tournamentId: string;
      readonly userId: string;
      readonly role: TournamentStaffRole;
      readonly createdBy: string;
    },
  ): Promise<StaffRow> {
    const rows = (await db.query(
      `INSERT INTO tournament_staff (tournament_id, user_id, role, created_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tournament_id, user_id) DO UPDATE SET role = EXCLUDED.role
       RETURNING tournament_id, user_id, role, created_at`,
      [input.tournamentId, input.userId, input.role, input.createdBy],
    )) as Raw[];
    return staffOf(rows[0] ?? {});
  }

  async deleteStaff(db: Db, tournamentId: string, userId: string): Promise<boolean> {
    const rows = (await db.query(
      `WITH gone AS (
         DELETE FROM tournament_staff WHERE tournament_id = $1 AND user_id = $2 RETURNING 1)
       SELECT count(*)::int AS n FROM gone`,
      [tournamentId, userId],
    )) as Raw[];
    return Number(rows[0]?.['n'] ?? 0) > 0;
  }

  /* --------------------------------------------------------------- audit */

  async insertAudit(db: Db, input: NewAudit): Promise<void> {
    await db.query(
      `INSERT INTO tournament_audit (tournament_id, actor_user_id, action, entry_id, reason, detail)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        input.tournamentId,
        input.actorUserId,
        input.action,
        input.entryId ?? null,
        input.reason ?? null,
        JSON.stringify(input.detail ?? {}),
      ],
    );
  }
}
