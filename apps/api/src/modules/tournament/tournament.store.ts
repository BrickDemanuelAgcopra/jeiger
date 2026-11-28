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
  GrandFinalResetSchema,
  TournamentDivisionSeedingSchema,
  RotatingSettingsSchema,
  SwissSettingsSchema,
  TeamTieSettingsSchema,
  TournamentMatchBracketSchema,
  TournamentMatchStatusSchema,
  TournamentMemberRoleSchema,
  TournamentMemberStatusSchema,
  TournamentFeeRailSchema,
  TournamentPaymentRailSchema,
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
  type TournamentFeeRail,
  type TournamentFormat,
  type TournamentFormatSettings,
  type TournamentMatchBracket,
  type TournamentMatchStatus,
  type TournamentMemberRole,
  type TournamentMemberStatus,
  type TournamentPaymentRail,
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
  /** TASK-244c: how a paid entry pays; `null` for a free one. */
  readonly paymentRail: TournamentPaymentRail | null;
  /** TASK-244c: while `pending_payment`, when the held place is released. */
  readonly paymentDueAt: Date | null;
  readonly seed: number | null;
  readonly offerExpiresAt: Date | null;
  readonly createdAt: Date;
}

/** TASK-244c: one member's share of a paid entry (`tournament_entry_payments`). */
export interface PaymentRow {
  readonly id: string;
  readonly entryId: string;
  readonly tournamentId: string;
  readonly payerUserId: string | null;
  readonly rail: TournamentFeeRail;
  readonly status: TournamentPaymentState;
  readonly shareMinor: number;
  readonly feeMinor: number;
  readonly feePayer: TournamentFeePayer;
  readonly feeScheduleId: string | null;
  readonly amountMinor: number;
  readonly currency: string;
  readonly attempts: number;
  readonly transactionId: string | null;
  readonly reference: string | null;
  readonly verifiedBy: string | null;
  readonly paidAt: Date | null;
  readonly closedAt: Date | null;
  readonly refundMinor: number;
  readonly feeRefundedMinor: number;
  readonly refundTransactionId: string | null;
  readonly payoutTransactionId: string | null;
  readonly paidOutAt: Date | null;
  /** TASK-244h (q1362): who paid it by card — the member, or the captain for a partner. */
  readonly paidByUserId: string | null;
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
  /** A double elimination's bracket (TASK-245a, q1375); `null` for every other stage. */
  readonly bracket: TournamentMatchBracket | null;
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
  /** TASK-244c: `pending` for a paid division (the machine has no way out of `not_required`). */
  readonly payment?: TournamentPaymentState;
  readonly paymentRail?: TournamentPaymentRail | null;
  readonly paymentDueAt?: Date | null;
}

/** TASK-244c: a share's terms, frozen when it opens. */
export interface NewPayment {
  readonly entryId: string;
  readonly tournamentId: string;
  readonly payerUserId: string;
  readonly rail: TournamentFeeRail;
  readonly shareMinor: number;
  readonly feeMinor: number;
  readonly feePayer: TournamentFeePayer;
  readonly feeScheduleId: string | null;
  readonly amountMinor: number;
  readonly currency: string;
}

/** TASK-244c: what a share's move writes beside its status (absent fields are kept). */
export interface PaymentPatch {
  readonly transactionId?: string;
  readonly paidAt?: Date;
  readonly reference?: string;
  readonly verifiedBy?: string;
  readonly closedAt?: Date;
  readonly refundMinor?: number;
  readonly feeRefundedMinor?: number;
  readonly refundTransactionId?: string;
  /** TASK-244h: the account whose card paid the share. */
  readonly paidBy?: string;
}

export interface NewMember {
  readonly entryId: string;
  /** `null` for a partner invited by email until somebody claims it (TASK-244i). */
  readonly userId: string | null;
  readonly displayName: string;
  readonly role: TournamentMemberRole;
  readonly status: TournamentMemberStatus;
  readonly inviteExpiresAt: Date | null;
  /** TASK-244i: the SHA-256 (hex) of the emailed invitation's token; never the token. */
  readonly inviteTokenHash?: string;
  /** TASK-244i: the invitee's address, sealed by `CONTACT_VAULT` (`tournament_entry_members.email`). */
  readonly inviteEmail?: { readonly envelope: Buffer; readonly index: string };
}

/** TASK-244i: what a public browse asks for (`GET /tournaments`). */
export interface TournamentBrowseFilter {
  /** The sports whose flags are on for the viewer; empty answers nothing. */
  readonly sports: readonly TournamentSport[];
  readonly statuses: readonly TournamentStatus[];
  readonly region?: string;
  readonly from?: Date;
  readonly to?: Date;
  /** The row the page continues after: `(starts_at, id)` strictly greater. */
  readonly after?: { readonly startsAt: Date; readonly id: string };
  readonly limit: number;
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
  readonly bracket: TournamentMatchBracket | null;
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

/**
 * A stored `format_settings` read leniently: an absent field is its empty value,
 * and TASK-245a's optional fields stay absent unless stored (so the wire omits them).
 */
function formatSettingsOf(value: unknown): TournamentFormatSettings {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Raw;
  const reset = GrandFinalResetSchema.safeParse(raw['grandFinalReset']);
  const seeding = TournamentDivisionSeedingSchema.safeParse(raw['seeding']);
  // TASK-248a: Swiss and rotating-partner settings were written but never read back, so a
  // division drawn from the stored row had none (q1422).
  const swiss = SwissSettingsSchema.safeParse(raw['swiss']);
  const rotating = RotatingSettingsSchema.safeParse(raw['rotating']);
  // TASK-245b (q1440): a table tennis team division's tie system.
  const teamTie = TeamTieSettingsSchema.safeParse(raw['teamTie']);
  return TournamentFormatSettingsSchema.parse({
    pools: raw['pools'] ?? null,
    qualifiersPerPool: raw['qualifiersPerPool'] ?? null,
    thirdPlace: raw['thirdPlace'] === true,
    ...(reset.success ? { grandFinalReset: reset.data } : {}),
    ...(seeding.success ? { seeding: seeding.data } : {}),
    ...(swiss.success ? { swiss: swiss.data } : {}),
    ...(rotating.success ? { rotating: rotating.data } : {}),
    ...(teamTie.success ? { teamTie: teamTie.data } : {}),
  });
}

/** A match's bracket column: `NULL` outside a double elimination. */
export function bracketOf(value: unknown): TournamentMatchBracket | null {
  return value === null || value === undefined ? null : TournamentMatchBracketSchema.parse(value);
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
    paymentRail:
      raw['payment_rail'] === null || raw['payment_rail'] === undefined
        ? null
        : TournamentPaymentRailSchema.parse(raw['payment_rail']),
    paymentDueAt: dateOrNull(raw['payment_due_at']),
    seed: intOrNull(raw['seed']),
    offerExpiresAt: dateOrNull(raw['offer_expires_at']),
    createdAt: dateOf(raw['created_at']),
  };
}

function paymentOf(raw: Raw): PaymentRow {
  return {
    id: str(raw['id']),
    entryId: str(raw['entry_id']),
    tournamentId: str(raw['tournament_id']),
    payerUserId: strOrNull(raw['payer_user_id']),
    rail: TournamentFeeRailSchema.parse(raw['rail']),
    status: TournamentPaymentStateSchema.parse(raw['status']),
    shareMinor: Number(raw['share_minor']),
    feeMinor: Number(raw['fee_minor']),
    feePayer: TournamentFeePayerSchema.parse(raw['fee_payer']),
    feeScheduleId: strOrNull(raw['fee_schedule_id']),
    amountMinor: Number(raw['amount_minor']),
    currency: str(raw['currency']),
    attempts: Number(raw['attempts']),
    transactionId: strOrNull(raw['transaction_id']),
    reference: strOrNull(raw['reference']),
    verifiedBy: strOrNull(raw['verified_by']),
    paidAt: dateOrNull(raw['paid_at']),
    closedAt: dateOrNull(raw['closed_at']),
    refundMinor: Number(raw['refund_minor']),
    feeRefundedMinor: Number(raw['fee_refunded_minor']),
    refundTransactionId: strOrNull(raw['refund_transaction_id']),
    payoutTransactionId: strOrNull(raw['payout_transaction_id']),
    paidOutAt: dateOrNull(raw['paid_out_at']),
    paidByUserId: strOrNull(raw['paid_by_user_id']),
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
    bracket: bracketOf(raw['bracket']),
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
const ENTRY_COLUMNS = `id, division_id, captain_user_id, display_name, admission, payment,
  payment_rail, payment_due_at, seed, offer_expires_at, created_at`;
/** Every `tournament_entry_payments` column a `PaymentRow` reads, prefixed `p.`. */
const PAYMENT_COLUMNS = `p.id, p.entry_id, p.tournament_id, p.payer_user_id, p.rail, p.status,
  p.share_minor, p.fee_minor, p.fee_payer, p.fee_schedule_id, p.amount_minor, p.currency,
  p.attempts, p.transaction_id, p.reference, p.verified_by, p.paid_at, p.closed_at, p.refund_minor,
  p.fee_refunded_minor, p.refund_transaction_id, p.payout_transaction_id, p.paid_out_at,
  p.paid_by_user_id, p.created_at`;
const MEMBER_COLUMNS = `id, entry_id, user_id, display_name, role, status, invite_expires_at`;
const MATCH_COLUMNS = `id, stage_id, pool, bracket, round, slot, entry_a, entry_b, source_a,
  source_b, third_place, status, winner_entry`;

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

  /**
   * TASK-244i (q1365): one page of published tournaments, soonest first, keyed
   * on `(starts_at, id)` after the cursor row the service looked up.
   */
  async browseTournaments(db: Db, filter: TournamentBrowseFilter): Promise<TournamentRow[]> {
    if (filter.sports.length === 0) return [];
    const rows = (await db.query(
      `SELECT ${TOURNAMENT_COLUMNS} FROM tournaments
        WHERE sport = ANY($1::text[]) AND status = ANY($2::text[])
          AND ($3::text IS NULL OR region = $3)
          AND ($4::timestamptz IS NULL OR starts_at >= $4)
          AND ($5::timestamptz IS NULL OR starts_at < $5)
          AND ($6::timestamptz IS NULL OR (starts_at, id) > ($6::timestamptz, $7::uuid))
        ORDER BY starts_at, id
        LIMIT $8`,
      [
        filter.sports,
        filter.statuses,
        filter.region ?? null,
        filter.from ?? null,
        filter.to ?? null,
        filter.after?.startsAt ?? null,
        filter.after?.id ?? null,
        filter.limit,
      ],
    )) as Raw[];
    return rows.map(tournamentOf);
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

  /** TASK-244i: remove a draft's division (a draft has no entries). */
  async deleteDivision(db: Db, divisionId: string): Promise<boolean> {
    const rows = (await db.query(
      `WITH gone AS (DELETE FROM tournament_divisions WHERE id = $1 RETURNING 1)
       SELECT count(*)::int AS n FROM gone`,
      [divisionId],
    )) as Raw[];
    return Number(rows[0]?.['n'] ?? 0) > 0;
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
              e.payment_rail, e.payment_due_at, e.seed, e.offer_expires_at, e.created_at
         FROM tournament_entries e
         JOIN tournament_divisions d ON d.id = e.division_id
        WHERE e.id = $1 AND d.tournament_id = $2`,
      [entryId, tournamentId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : entryOf(row);
  }

  /** TASK-244c: one entry by id, whatever its tournament (the money paths start from a share). */
  async entryById(db: Db, entryId: string): Promise<EntryRow | null> {
    const rows = (await db.query(`SELECT ${ENTRY_COLUMNS} FROM tournament_entries WHERE id = $1`, [
      entryId,
    ])) as Raw[];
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
          AND m.role <> 'coach'
          AND e.admission NOT IN ('withdrawn', 'disqualified')
        LIMIT 1`,
      [divisionId, userId],
    )) as Raw[];
    return rows.length > 0;
  }

  async insertEntry(db: Db, input: NewEntry): Promise<EntryRow> {
    const rows = (await db.query(
      `INSERT INTO tournament_entries (division_id, captain_user_id, display_name, admission,
         payment, payment_rail, payment_due_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${ENTRY_COLUMNS}`,
      [
        input.divisionId,
        input.captainUserId,
        input.displayName,
        input.admission,
        input.payment ?? 'not_required',
        input.paymentRail ?? null,
        input.paymentDueAt ?? null,
      ],
    )) as Raw[];
    return entryOf(rows[0] ?? {});
  }

  async insertMember(db: Db, input: NewMember): Promise<MemberRow> {
    const rows = (await db.query(
      `INSERT INTO tournament_entry_members (entry_id, user_id, display_name, role, status,
         invite_expires_at, responded_at, invite_token_hash, invite_email_encrypted,
         invite_email_index)
       VALUES ($1, $2, $3, $4, $5::text, $6, CASE WHEN $5::text = 'accepted' THEN now() END,
               $7, $8, $9)
       RETURNING ${MEMBER_COLUMNS}`,
      [
        input.entryId,
        input.userId,
        input.displayName,
        input.role,
        input.status,
        input.inviteExpiresAt,
        input.inviteTokenHash ?? null,
        input.inviteEmail?.envelope ?? null,
        input.inviteEmail?.index ?? null,
      ],
    )) as Raw[];
    return memberOf(rows[0] ?? {});
  }

  /**
   * Move an entry's admission from one of `from` to `to`; `null` when it was in
   * none of them. `offerExpiresAt` and `paymentDueAt` are written with it (and
   * cleared otherwise), which is what the `offered ⇔ offer_expires_at` and
   * `pending_payment ⇔ payment_due_at` CHECKs ask.
   */
  async moveAdmission(
    db: Db,
    entryId: string,
    from: readonly AdmissionState[],
    to: AdmissionState,
    options: {
      readonly offerExpiresAt?: Date | null;
      readonly paymentDueAt?: Date | null;
      readonly displayName?: string;
    } = {},
  ): Promise<EntryRow | null> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_entries
            SET admission = $3,
                offer_expires_at = $4,
                display_name = COALESCE($5, display_name),
                payment_due_at = $6,
                updated_at = now()
          WHERE id = $1 AND admission = ANY($2::text[])
          RETURNING ${ENTRY_COLUMNS})
       SELECT * FROM changed`,
      [
        entryId,
        from,
        to,
        options.offerExpiresAt ?? null,
        options.displayName ?? null,
        options.paymentDueAt ?? null,
      ],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : entryOf(row);
  }

  /**
   * Answer an invitation (or lapse it); `null` when the member was not `invited`.
   * An emailed invitation's token and sealed address go with the answer
   * (TASK-244i): they are held only while the invitation stands.
   */
  /**
   * TASK-246 (q1383): takes a player or coach off a roster. Never the captain
   * (the entry's own account), so a statement aimed at one deletes nothing.
   */
  async deleteRosterMember(db: Db, entryId: string, userId: string): Promise<boolean> {
    const rows = (await db.query(
      `WITH gone AS (
         DELETE FROM tournament_entry_members
          WHERE entry_id = $1 AND user_id = $2 AND role IN ('player', 'coach')
          RETURNING id)
       SELECT id FROM gone`,
      [entryId, userId],
    )) as Raw[];
    return rows.length > 0;
  }

  async answerMember(
    db: Db,
    memberId: string,
    to: 'accepted' | 'declined',
    now: Date,
  ): Promise<MemberRow | null> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_entry_members
            SET status = $2, responded_at = $3, invite_token_hash = NULL,
                invite_email_encrypted = NULL, invite_email_index = NULL
          WHERE id = $1 AND status = 'invited'
          RETURNING ${MEMBER_COLUMNS})
       SELECT * FROM changed`,
      [memberId, to, now],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : memberOf(row);
  }

  /**
   * TASK-244i: the open emailed invitation a token's hash names in a
   * tournament, locked; `null` when there is none (never issued, already
   * claimed or answered — a token works once).
   */
  async memberByInviteToken(
    db: Db,
    tournamentId: string,
    tokenHash: string,
  ): Promise<MemberRow | null> {
    const rows = (await db.query(
      `SELECT m.id, m.entry_id, m.user_id, m.display_name, m.role, m.status, m.invite_expires_at
         FROM tournament_entry_members m
         JOIN tournament_entries e ON e.id = m.entry_id
         JOIN tournament_divisions d ON d.id = e.division_id
        WHERE m.invite_token_hash = $1 AND d.tournament_id = $2 AND m.user_id IS NULL
        FOR UPDATE OF m`,
      [tokenHash, tournamentId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : memberOf(row);
  }

  /**
   * TASK-244i: bind an emailed invitation to the account that claimed it. The
   * token and the sealed address are forgotten in the same statement, so the
   * link never works twice; `null` when somebody else claimed it first.
   */
  async claimMember(
    db: Db,
    memberId: string,
    userId: string,
    displayName: string,
  ): Promise<MemberRow | null> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_entry_members
            SET user_id = $2, display_name = $3, invite_token_hash = NULL,
                invite_email_encrypted = NULL, invite_email_index = NULL
          WHERE id = $1 AND user_id IS NULL AND status = 'invited'
          RETURNING ${MEMBER_COLUMNS})
       SELECT * FROM changed`,
      [memberId, userId, displayName],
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
              e.payment, e.payment_rail, e.payment_due_at, e.seed, e.offer_expires_at,
              e.created_at,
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

  /** TASK-244c: an entry's aggregate payment state, from one of `from`; `null` when it was not. */
  async moveEntryPayment(
    db: Db,
    entryId: string,
    from: readonly TournamentPaymentState[],
    to: TournamentPaymentState,
  ): Promise<EntryRow | null> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_entries SET payment = $3, updated_at = now()
          WHERE id = $1 AND payment = ANY($2::text[])
          RETURNING ${ENTRY_COLUMNS})
       SELECT * FROM changed`,
      [entryId, from, to],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : entryOf(row);
  }

  /**
   * TASK-244h (q1362): push a `pending_payment` entry's deadline out to
   * `until`, never in — a later, shorter answer leaves the longer hold.
   */
  async extendPaymentDue(db: Db, entryId: string, until: Date): Promise<void> {
    await db.query(
      `UPDATE tournament_entries
          SET payment_due_at = GREATEST(payment_due_at, $2), updated_at = now()
        WHERE id = $1 AND admission = 'pending_payment'`,
      [entryId, until],
    );
  }

  /* ------------------------------------------------- payments (TASK-244c) */

  async insertPayment(db: Db, input: NewPayment): Promise<PaymentRow> {
    const rows = (await db.query(
      `INSERT INTO tournament_entry_payments AS p (entry_id, tournament_id, payer_user_id, rail,
         share_minor, fee_minor, fee_payer, fee_schedule_id, amount_minor, currency)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING ${PAYMENT_COLUMNS}`,
      [
        input.entryId,
        input.tournamentId,
        input.payerUserId,
        input.rail,
        input.shareMinor,
        input.feeMinor,
        input.feePayer,
        input.feeScheduleId,
        input.amountMinor,
        input.currency,
      ],
    )) as Raw[];
    return paymentOf(rows[0] ?? {});
  }

  async paymentsOf(db: Db, entryIds: readonly string[]): Promise<PaymentRow[]> {
    if (entryIds.length === 0) return [];
    const rows = (await db.query(
      `SELECT ${PAYMENT_COLUMNS} FROM tournament_entry_payments p
        WHERE p.entry_id = ANY($1::uuid[])
        ORDER BY p.created_at, p.id`,
      [entryIds],
    )) as Raw[];
    return rows.map(paymentOf);
  }

  async paymentById(
    db: Db,
    id: string,
    options: { readonly forUpdate?: boolean } = {},
  ): Promise<PaymentRow | null> {
    const lock = options.forUpdate === true ? ' FOR UPDATE' : '';
    const rows = (await db.query(
      `SELECT ${PAYMENT_COLUMNS} FROM tournament_entry_payments p WHERE p.id = $1${lock}`,
      [id],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : paymentOf(row);
  }

  /**
   * Move a share from one of `from` to `to`, writing `patch` beside it; `null`
   * when it was in none of them (a racing second answer moves nothing).
   */
  async movePayment(
    db: Db,
    id: string,
    from: readonly TournamentPaymentState[],
    to: TournamentPaymentState,
    patch: PaymentPatch = {},
  ): Promise<PaymentRow | null> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_entry_payments AS p
            SET status = $3,
                transaction_id = COALESCE($4, p.transaction_id),
                paid_at = COALESCE($5, p.paid_at),
                reference = COALESCE($6, p.reference),
                verified_by = COALESCE($7, p.verified_by),
                closed_at = COALESCE($8, p.closed_at),
                refund_minor = COALESCE($9, p.refund_minor),
                fee_refunded_minor = COALESCE($10, p.fee_refunded_minor),
                refund_transaction_id = COALESCE($11, p.refund_transaction_id),
                paid_by_user_id = COALESCE($12, p.paid_by_user_id),
                updated_at = now()
          WHERE p.id = $1 AND p.status = ANY($2::text[])
          RETURNING ${PAYMENT_COLUMNS})
       SELECT * FROM changed`,
      [
        id,
        from,
        to,
        patch.transactionId ?? null,
        patch.paidAt ?? null,
        patch.reference ?? null,
        patch.verifiedBy ?? null,
        patch.closedAt ?? null,
        patch.refundMinor ?? null,
        patch.feeRefundedMinor ?? null,
        patch.refundTransactionId ?? null,
        patch.paidBy ?? null,
      ],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : paymentOf(row);
  }

  /**
   * A card attempt opened: remember its charge (every attempt, so a late
   * success on an earlier one still finds the share), cite it and count it
   * (the next attempt's key).
   */
  async startPaymentAttempt(db: Db, id: string, transactionId: string): Promise<void> {
    await db.query(
      `INSERT INTO tournament_entry_payment_attempts (transaction_id, payment_id)
       VALUES ($1, $2) ON CONFLICT (transaction_id) DO NOTHING`,
      [transactionId, id],
    );
    await db.query(
      `UPDATE tournament_entry_payments
          SET transaction_id = $2, attempts = attempts + 1, updated_at = now()
        WHERE id = $1 AND status = 'pending'`,
      [id, transactionId],
    );
  }

  /** The share a card charge was raised for, by any of its attempts. */
  async paymentIdOfCharge(db: Db, transactionId: string): Promise<string | null> {
    const rows = (await db.query(
      `SELECT payment_id FROM tournament_entry_payment_attempts WHERE transaction_id = $1`,
      [transactionId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : str(row['payment_id']);
  }

  /** Close a share whose decision kept it as it is (a 0 % refund); `closed_at` once. */
  async closePayment(db: Db, id: string, at: Date): Promise<void> {
    await db.query(
      `UPDATE tournament_entry_payments SET closed_at = $2, updated_at = now()
        WHERE id = $1 AND closed_at IS NULL`,
      [id, at],
    );
  }

  /** The payout's ledger row is cited before the transfer, so a retry reuses it. */
  async citePayout(db: Db, id: string, payoutTransactionId: string): Promise<void> {
    await db.query(
      `UPDATE tournament_entry_payments SET payout_transaction_id = $2, updated_at = now()
        WHERE id = $1 AND payout_transaction_id IS NULL`,
      [id, payoutTransactionId],
    );
  }

  /** The organizer was paid for a share (or it owed nothing): stamped once. */
  async markPaidOut(db: Db, id: string, at: Date): Promise<void> {
    await db.query(
      `UPDATE tournament_entry_payments SET paid_out_at = $2, updated_at = now()
        WHERE id = $1 AND paid_out_at IS NULL`,
      [id, at],
    );
  }

  /** Card shares with a charge cited and not yet paid, opened since `since` (lost webhooks). */
  async openCardPayments(db: Db, since: Date, limit: number): Promise<PaymentRow[]> {
    const rows = (await db.query(
      `SELECT ${PAYMENT_COLUMNS} FROM tournament_entry_payments p
        WHERE p.rail = 'card' AND p.status IN ('pending', 'failed')
          AND p.transaction_id IS NOT NULL AND p.created_at >= $1
        ORDER BY p.created_at LIMIT $2`,
      [since, limit],
    )) as Raw[];
    return rows.map(paymentOf);
  }

  /** Divisions holding a `pending_payment` entry past its deadline (the sweep touches them). */
  async divisionsWithLapsedHolds(
    db: Db,
    now: Date,
    limit: number,
  ): Promise<{ readonly tournamentId: string; readonly divisionId: string }[]> {
    const rows = (await db.query(
      `SELECT DISTINCT d.tournament_id, d.id
         FROM tournament_entries e JOIN tournament_divisions d ON d.id = e.division_id
        WHERE e.admission = 'pending_payment' AND e.payment_due_at <= $1
        LIMIT $2`,
      [now, limit],
    )) as Raw[];
    return rows.map((row) => ({
      tournamentId: str(row['tournament_id']),
      divisionId: str(row['id']),
    }));
  }

  /**
   * Shares nobody has decided although their entry no longer stands or their
   * tournament was cancelled — an erasure, or a crash between a withdrawal and
   * its decision. The sweep decides them.
   */
  async undecidedPayments(db: Db, limit: number): Promise<PaymentRow[]> {
    const rows = (await db.query(
      `SELECT ${PAYMENT_COLUMNS}
         FROM tournament_entry_payments p
         JOIN tournament_entries e ON e.id = p.entry_id
         JOIN tournaments t ON t.id = p.tournament_id
        WHERE p.closed_at IS NULL AND p.status IN ('pending', 'paid')
          AND (e.admission IN ('withdrawn', 'disqualified') OR t.status = 'cancelled')
        ORDER BY p.created_at LIMIT $1`,
      [limit],
    )) as Raw[];
    return rows.map(paymentOf);
  }

  /** Card refunds decided and not yet made (a failed one stays here until it goes through). */
  async refundsDue(db: Db, limit: number): Promise<PaymentRow[]> {
    const rows = (await db.query(
      `SELECT ${PAYMENT_COLUMNS} FROM tournament_entry_payments p
        WHERE p.status = 'refund_pending' AND p.rail = 'card' AND p.transaction_id IS NOT NULL
        ORDER BY p.updated_at LIMIT $1`,
      [limit],
    )) as Raw[];
    return rows.map(paymentOf);
  }

  /**
   * Card shares the organizer is owed for: the tournament has ended, the share
   * was paid (and is decided, or its entry confirmed), and no payout went out.
   */
  async payablePayments(db: Db, now: Date, limit: number): Promise<PaymentRow[]> {
    const rows = (await db.query(
      `SELECT ${PAYMENT_COLUMNS}
         FROM tournament_entry_payments p
         JOIN tournament_entries e ON e.id = p.entry_id
         JOIN tournaments t ON t.id = p.tournament_id
        WHERE p.rail = 'card' AND p.status IN ('paid', 'refunded') AND p.paid_out_at IS NULL
          AND p.transaction_id IS NOT NULL AND t.ends_at <= $1
          AND (p.closed_at IS NOT NULL OR e.admission = 'confirmed')
        ORDER BY p.created_at LIMIT $2`,
      [now, limit],
    )) as Raw[];
    return rows.map(paymentOf);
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
      `INSERT INTO tournament_matches (stage_id, pool, bracket, round, slot, entry_a, entry_b,
         source_a, source_b, third_place)
       SELECT $1, m.pool, m.bracket, m.round, m.slot, m.entry_a, m.entry_b, m.source_a,
              m.source_b, m.third_place
         FROM jsonb_to_recordset($2::jsonb) AS m(pool int, bracket text, round int, slot int,
              entry_a uuid, entry_b uuid, source_a jsonb, source_b jsonb, third_place boolean)`,
      [
        stageId,
        JSON.stringify(
          matches.map((match) => ({
            pool: match.pool,
            bracket: match.bracket,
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
