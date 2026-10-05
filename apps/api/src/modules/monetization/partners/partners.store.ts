/**
 * Every read and write of the Certified Partner Program's five tables
 * (TASK-106a · `MON-3`). Nothing outside `partners/` calls it.
 *
 * Parameterised SQL rather than entities, the experiments store's reasoning:
 * the rows are small and jsonb-heavy, and the writes that matter are single
 * statements whose guards are the rules. Every `UPDATE … RETURNING` goes
 * through a CTE, because `manager.query` answers `[rows, affected]` for a bare
 * one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  LIVE_CERTIFICATION_STATES,
  type CertificationAuditInput,
  type CertificationBillingStatus,
  type CertificationState,
  type CertifiedCriterion,
  type CertifiedProgramState,
  type CommissionEntryCause,
  type CommissionEntryKind,
  type FairPriceEstimate,
  type ReferralFeeTerms,
  type ReferralJobState,
} from '@jeiger/contracts';

export interface ProgramRow {
  readonly id: string;
  readonly categoryId: string;
  readonly name: string;
  readonly description: string | null;
  readonly badgeLabel: string;
  readonly criteria: readonly CertifiedCriterion[];
  readonly estimates: readonly FairPriceEstimate[];
  readonly state: CertifiedProgramState;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ProgramFields {
  readonly name: string;
  readonly description: string | null;
  readonly badgeLabel: string;
  readonly criteria: readonly CertifiedCriterion[];
  readonly estimates: readonly FairPriceEstimate[];
}

export interface CertificationRow {
  readonly id: string;
  readonly programId: string;
  readonly businessId: string;
  readonly state: CertificationState;
  readonly reason: string | null;
  readonly appliedBy: string | null;
  readonly appliedAt: Date;
  readonly certifiedAt: Date | null;
  readonly decidedAt: Date | null;
  /** TASK-106b: `past_due` withholds the badge and new referrals. */
  readonly billingStatus: CertificationBillingStatus;
}

export interface AuditRow {
  readonly id: string;
  readonly certificationId: string;
  readonly results: CertificationAuditInput['results'];
  readonly note: string | null;
  readonly passed: boolean;
  readonly auditedAt: Date;
}

export interface JobRow {
  readonly id: string;
  readonly programId: string;
  readonly certificationId: string;
  readonly businessId: string;
  readonly leadId: string;
  readonly state: ReferralJobState;
  readonly region: string | null;
  readonly valueMinor: number | null;
  readonly currency: string | null;
  readonly feeTerms: ReferralFeeTerms | null;
  readonly reportedBy: string | null;
  readonly reportedAt: Date | null;
  readonly disputeReason: string | null;
  readonly disputedAt: Date | null;
  readonly resolutionNote: string | null;
  readonly wonAt: Date;
}

export interface EntryRow {
  readonly id: string;
  readonly jobId: string;
  readonly kind: CommissionEntryKind;
  readonly cause: CommissionEntryCause;
  readonly amountMinor: number;
  readonly currency: string;
  readonly feeScheduleId: string | null;
  readonly createdAt: Date;
}

const LIVE = LIVE_CERTIFICATION_STATES.map((state) => `'${state}'`).join(', ');

const PROGRAM_COLUMNS = `id, category_id, name, description, badge_label, criteria_json,
  estimates_json, state, created_at, updated_at`;
const CERTIFICATION_COLUMNS = `id, program_id, business_id, state, reason, applied_by, applied_at,
  certified_at, decided_at, billing_status`;
const JOB_COLUMNS = `id, program_id, certification_id, business_id, lead_id, state, region,
  value_minor, currency, fee_terms_json, reported_by, reported_at, dispute_reason, disputed_at,
  resolution_note, won_at`;

/** The program's `UNIQUE (category_id)`. */
export const PROGRAM_CATEGORY_CONSTRAINT = 'certified_programs_category_unique';
/** One live certification per business and program. */
export const ONE_LIVE_CERTIFICATION = 'certifications_one_live';

type Raw = Record<string, unknown>;

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const dateOrNull = (value: unknown): Date | null =>
  value === null || value === undefined ? null : date(value);
const textOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);
/** `bigint` arrives as a string; every amount here is far below 2^53. */
const intOrNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

function toProgram(raw: Raw): ProgramRow {
  return {
    id: String(raw.id),
    categoryId: String(raw.category_id),
    name: String(raw.name),
    description: textOrNull(raw.description),
    badgeLabel: String(raw.badge_label),
    criteria: raw.criteria_json as CertifiedCriterion[],
    estimates: raw.estimates_json as FairPriceEstimate[],
    state: raw.state as CertifiedProgramState,
    createdAt: date(raw.created_at),
    updatedAt: date(raw.updated_at),
  };
}

function toCertification(raw: Raw): CertificationRow {
  return {
    id: String(raw.id),
    programId: String(raw.program_id),
    businessId: String(raw.business_id),
    state: raw.state as CertificationState,
    reason: textOrNull(raw.reason),
    appliedBy: textOrNull(raw.applied_by),
    appliedAt: date(raw.applied_at),
    certifiedAt: dateOrNull(raw.certified_at),
    decidedAt: dateOrNull(raw.decided_at),
    billingStatus: raw.billing_status as CertificationBillingStatus,
  };
}

function toAudit(raw: Raw): AuditRow {
  return {
    id: String(raw.id),
    certificationId: String(raw.certification_id),
    results: raw.results_json as CertificationAuditInput['results'],
    note: textOrNull(raw.note),
    passed: Boolean(raw.passed),
    auditedAt: date(raw.audited_at),
  };
}

function toJob(raw: Raw): JobRow {
  return {
    id: String(raw.id),
    programId: String(raw.program_id),
    certificationId: String(raw.certification_id),
    businessId: String(raw.business_id),
    leadId: String(raw.lead_id),
    state: raw.state as ReferralJobState,
    region: textOrNull(raw.region),
    valueMinor: intOrNull(raw.value_minor),
    currency: textOrNull(raw.currency),
    feeTerms: (raw.fee_terms_json ?? null) as ReferralFeeTerms | null,
    reportedBy: textOrNull(raw.reported_by),
    reportedAt: dateOrNull(raw.reported_at),
    disputeReason: textOrNull(raw.dispute_reason),
    disputedAt: dateOrNull(raw.disputed_at),
    resolutionNote: textOrNull(raw.resolution_note),
    wonAt: date(raw.won_at),
  };
}

function toEntry(raw: Raw): EntryRow {
  return {
    id: String(raw.id),
    jobId: String(raw.job_id),
    kind: raw.kind as CommissionEntryKind,
    cause: raw.cause as CommissionEntryCause,
    amountMinor: Number(raw.amount_minor),
    currency: String(raw.currency),
    feeScheduleId: textOrNull(raw.fee_schedule_id),
    createdAt: date(raw.created_at),
  };
}

@Injectable()
export class PartnersStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private q(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /* ---------------------------------------------------------------- programs */

  async listPrograms(): Promise<ProgramRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${PROGRAM_COLUMNS} FROM certified_programs ORDER BY created_at DESC, id DESC`,
    );
    return rows.map(toProgram);
  }

  async programsIn(
    categoryIds: readonly string[],
    state?: CertifiedProgramState,
  ): Promise<ProgramRow[]> {
    if (categoryIds.length === 0) return [];
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${PROGRAM_COLUMNS} FROM certified_programs
        WHERE category_id = ANY($1::uuid[]) AND ($2::text IS NULL OR state = $2)
        ORDER BY name, id`,
      [categoryIds, state ?? null],
    );
    return rows.map(toProgram);
  }

  async programsByIds(ids: readonly string[]): Promise<ProgramRow[]> {
    if (ids.length === 0) return [];
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${PROGRAM_COLUMNS} FROM certified_programs WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    return rows.map(toProgram);
  }

  async program(id: string, manager?: EntityManager, lock = false): Promise<ProgramRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${PROGRAM_COLUMNS} FROM certified_programs WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toProgram(rows[0]);
  }

  async insertProgram(
    manager: EntityManager,
    input: ProgramFields & { readonly categoryId: string; readonly createdBy: string },
  ): Promise<ProgramRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO certified_programs
         (category_id, name, description, badge_label, criteria_json, estimates_json, created_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
       RETURNING ${PROGRAM_COLUMNS}`,
      [
        input.categoryId,
        input.name,
        input.description,
        input.badgeLabel,
        JSON.stringify(input.criteria),
        JSON.stringify(input.estimates),
        input.createdBy,
      ],
    );
    return toProgram(rows[0] as Raw);
  }

  async updateProgram(
    manager: EntityManager,
    id: string,
    fields: ProgramFields,
  ): Promise<ProgramRow> {
    const rows: Raw[] = await manager.query(
      `WITH updated AS (
         UPDATE certified_programs
            SET name = $2, description = $3, badge_label = $4, criteria_json = $5::jsonb,
                estimates_json = $6::jsonb, updated_at = now()
          WHERE id = $1
          RETURNING ${PROGRAM_COLUMNS})
       SELECT * FROM updated`,
      [
        id,
        fields.name,
        fields.description,
        fields.badgeLabel,
        JSON.stringify(fields.criteria),
        JSON.stringify(fields.estimates),
      ],
    );
    return toProgram(rows[0] as Raw);
  }

  async setProgramState(
    manager: EntityManager,
    id: string,
    state: CertifiedProgramState,
  ): Promise<ProgramRow> {
    const rows: Raw[] = await manager.query(
      `WITH updated AS (
         UPDATE certified_programs SET state = $2, updated_at = now() WHERE id = $1
         RETURNING ${PROGRAM_COLUMNS})
       SELECT * FROM updated`,
      [id, state],
    );
    return toProgram(rows[0] as Raw);
  }

  /* ---------------------------------------------------------- certifications */

  async certification(
    id: string,
    manager?: EntityManager,
    lock = false,
  ): Promise<CertificationRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${CERTIFICATION_COLUMNS} FROM certifications WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toCertification(rows[0]);
  }

  async certificationsOfBusiness(businessId: string): Promise<CertificationRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${CERTIFICATION_COLUMNS} FROM certifications
        WHERE business_id = $1 ORDER BY applied_at DESC, id DESC`,
      [businessId],
    );
    return rows.map(toCertification);
  }

  async listCertifications(filter: {
    readonly programId: string | null;
    readonly state: CertificationState | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<CertificationRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${CERTIFICATION_COLUMNS} FROM certifications
        WHERE ($1::uuid IS NULL OR program_id = $1)
          AND ($2::text IS NULL OR state = $2)
          AND ($3::uuid IS NULL OR id < $3)
        ORDER BY id DESC
        LIMIT $4`,
      [filter.programId, filter.state, filter.after, filter.limit],
    );
    return rows.map(toCertification);
  }

  async insertCertification(
    manager: EntityManager,
    input: { readonly programId: string; readonly businessId: string; readonly appliedBy: string },
  ): Promise<CertificationRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO certifications (program_id, business_id, applied_by)
       VALUES ($1, $2, $3) RETURNING ${CERTIFICATION_COLUMNS}`,
      [input.programId, input.businessId, input.appliedBy],
    );
    return toCertification(rows[0] as Raw);
  }

  async setCertificationState(
    manager: EntityManager,
    id: string,
    state: CertificationState,
    reason: string | null,
  ): Promise<CertificationRow> {
    const rows: Raw[] = await manager.query(
      `WITH updated AS (
         UPDATE certifications
            SET state = $2, reason = $3, decided_at = now(), updated_at = now(),
                certified_at = CASE WHEN $2 = 'certified' THEN COALESCE(certified_at, now())
                                    ELSE certified_at END
          WHERE id = $1
          RETURNING ${CERTIFICATION_COLUMNS})
       SELECT * FROM updated`,
      [id, state, reason],
    );
    return toCertification(rows[0] as Raw);
  }

  /**
   * The programs a business is `certified` in now and **current with billing**
   * — the badge and the referral question. A `past_due` member keeps its
   * certification and loses both until its failed statement is paid (TASK-106b).
   */
  async certifiedOf(businessIds: readonly string[]): Promise<CertificationRow[]> {
    if (businessIds.length === 0) return [];
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${CERTIFICATION_COLUMNS} FROM certifications
        WHERE business_id = ANY($1::uuid[]) AND state = 'certified'
          AND billing_status = 'current'`,
      [businessIds],
    );
    return rows.map(toCertification);
  }

  async liveCertification(programId: string, businessId: string): Promise<CertificationRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${CERTIFICATION_COLUMNS} FROM certifications
        WHERE program_id = $1 AND business_id = $2 AND state IN (${LIVE})`,
      [programId, businessId],
    );
    return rows[0] === undefined ? null : toCertification(rows[0]);
  }

  /* ------------------------------------------------------------------ audits */

  async auditsOf(certificationIds: readonly string[]): Promise<AuditRow[]> {
    if (certificationIds.length === 0) return [];
    const rows: Raw[] = await this.dataSource.query(
      `SELECT id, certification_id, results_json, note, passed, audited_at
         FROM certification_audits
        WHERE certification_id = ANY($1::uuid[])
        ORDER BY audited_at, id`,
      [certificationIds],
    );
    return rows.map(toAudit);
  }

  async latestAudit(manager: EntityManager, certificationId: string): Promise<AuditRow | null> {
    const rows: Raw[] = await manager.query(
      `SELECT id, certification_id, results_json, note, passed, audited_at
         FROM certification_audits WHERE certification_id = $1
        ORDER BY audited_at DESC, id DESC LIMIT 1`,
      [certificationId],
    );
    return rows[0] === undefined ? null : toAudit(rows[0]);
  }

  async insertAudit(
    manager: EntityManager,
    input: {
      readonly certificationId: string;
      readonly results: CertificationAuditInput['results'];
      readonly note: string | null;
      readonly passed: boolean;
    },
  ): Promise<AuditRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO certification_audits (certification_id, results_json, note, passed)
       VALUES ($1, $2::jsonb, $3, $4)
       RETURNING id, certification_id, results_json, note, passed, audited_at`,
      [input.certificationId, JSON.stringify(input.results), input.note, input.passed],
    );
    return toAudit(rows[0] as Raw);
  }

  /* -------------------------------------------------------------------- jobs */

  /**
   * Open a job for a won lead. `ON CONFLICT (lead_id) DO NOTHING`: a redelivered
   * event opens nothing, and `null` says so.
   */
  async openJob(input: {
    readonly programId: string;
    readonly certificationId: string;
    readonly businessId: string;
    readonly leadId: string;
    readonly region: string | null;
    readonly wonAt: Date;
  }): Promise<JobRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `INSERT INTO referral_jobs (program_id, certification_id, business_id, lead_id, region, won_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT ON CONSTRAINT referral_jobs_lead_unique DO NOTHING
       RETURNING ${JOB_COLUMNS}`,
      [
        input.programId,
        input.certificationId,
        input.businessId,
        input.leadId,
        input.region,
        input.wonAt,
      ],
    );
    return rows[0] === undefined ? null : toJob(rows[0]);
  }

  async job(id: string, manager?: EntityManager, lock = false): Promise<JobRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${JOB_COLUMNS} FROM referral_jobs WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toJob(rows[0]);
  }

  async jobs(filter: {
    readonly businessId: string | null;
    readonly state: ReferralJobState | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<JobRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${JOB_COLUMNS} FROM referral_jobs
        WHERE ($1::uuid IS NULL OR business_id = $1)
          AND ($2::text IS NULL OR state = $2)
          AND ($3::uuid IS NULL OR id < $3)
        ORDER BY id DESC
        LIMIT $4`,
      [filter.businessId, filter.state, filter.after, filter.limit],
    );
    return rows.map(toJob);
  }

  /** A report: the value, and — the first time only — the fee terms (the trigger refuses a second). */
  async reportJob(
    manager: EntityManager,
    id: string,
    input: {
      readonly valueMinor: number;
      readonly currency: string;
      readonly feeTerms: ReferralFeeTerms | null;
      readonly reportedBy: string;
      readonly firstReport: boolean;
    },
  ): Promise<JobRow> {
    const rows: Raw[] = await manager.query(
      `WITH updated AS (
         UPDATE referral_jobs
            SET state = 'reported', value_minor = $2, currency = $3,
                fee_terms_json = CASE WHEN $6 THEN $4::jsonb ELSE fee_terms_json END,
                reported_by = $5, reported_at = now(), updated_at = now()
          WHERE id = $1
          RETURNING ${JOB_COLUMNS})
       SELECT * FROM updated`,
      [
        id,
        input.valueMinor,
        input.currency,
        input.feeTerms === null ? null : JSON.stringify(input.feeTerms),
        input.reportedBy,
        input.firstReport,
      ],
    );
    return toJob(rows[0] as Raw);
  }

  async disputeJob(manager: EntityManager, id: string, reason: string): Promise<JobRow> {
    const rows: Raw[] = await manager.query(
      `WITH updated AS (
         UPDATE referral_jobs
            SET state = 'disputed', dispute_reason = $2, disputed_at = now(),
                resolution_note = NULL, updated_at = now()
          WHERE id = $1
          RETURNING ${JOB_COLUMNS})
       SELECT * FROM updated`,
      [id, reason],
    );
    return toJob(rows[0] as Raw);
  }

  async resolveJob(
    manager: EntityManager,
    id: string,
    input: { readonly valueMinor: number; readonly note: string },
  ): Promise<JobRow> {
    const rows: Raw[] = await manager.query(
      `WITH updated AS (
         UPDATE referral_jobs
            SET state = 'reported', value_minor = $2, resolution_note = $3, updated_at = now()
          WHERE id = $1
          RETURNING ${JOB_COLUMNS})
       SELECT * FROM updated`,
      [id, input.valueMinor, input.note],
    );
    return toJob(rows[0] as Raw);
  }

  /* ----------------------------------------------------------------- entries */

  async entriesOf(jobIds: readonly string[], manager?: EntityManager): Promise<EntryRow[]> {
    if (jobIds.length === 0) return [];
    const rows: Raw[] = await this.q(manager).query(
      `SELECT id, job_id, kind, cause, amount_minor, currency, fee_schedule_id, created_at
         FROM referral_commission_entries
        WHERE job_id = ANY($1::uuid[])
        ORDER BY created_at, id`,
      [jobIds],
    );
    return rows.map(toEntry);
  }

  async insertEntry(
    manager: EntityManager,
    input: {
      readonly jobId: string;
      readonly kind: CommissionEntryKind;
      readonly cause: CommissionEntryCause;
      readonly amountMinor: number;
      readonly currency: string;
      readonly feeScheduleId: string | null;
    },
  ): Promise<void> {
    await manager.query(
      `INSERT INTO referral_commission_entries
         (job_id, kind, cause, amount_minor, currency, fee_schedule_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        input.jobId,
        input.kind,
        input.cause,
        input.amountMinor,
        input.currency,
        input.feeScheduleId,
      ],
    );
  }

  /* ------------------------------------------------------------- data rights */

  /** Detach an erased account from the rows that name it as the actor. */
  async detachAccount(userId: string): Promise<{ certifications: number; jobs: number }> {
    return this.dataSource.transaction(async (manager) => {
      const certifications: Raw[] = await manager.query(
        `WITH updated AS (UPDATE certifications SET applied_by = NULL WHERE applied_by = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM updated`,
        [userId],
      );
      const jobs: Raw[] = await manager.query(
        `WITH updated AS (UPDATE referral_jobs SET reported_by = NULL WHERE reported_by = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM updated`,
        [userId],
      );
      return { certifications: Number(certifications[0]?.n ?? 0), jobs: Number(jobs[0]?.n ?? 0) };
    });
  }

  async actedBy(userId: string): Promise<{
    applications: { id: string; appliedAt: Date }[];
    reports: { id: string; reportedAt: Date | null }[];
  }> {
    const [applications, reports]: [Raw[], Raw[]] = await Promise.all([
      this.dataSource.query(
        `SELECT id, applied_at FROM certifications WHERE applied_by = $1 ORDER BY applied_at`,
        [userId],
      ),
      this.dataSource.query(
        `SELECT id, reported_at FROM referral_jobs WHERE reported_by = $1 ORDER BY id`,
        [userId],
      ),
    ]);
    return {
      applications: applications.map((row) => ({
        id: String(row.id),
        appliedAt: date(row.applied_at),
      })),
      reports: reports.map((row) => ({
        id: String(row.id),
        reportedAt: dateOrNull(row.reported_at),
      })),
    };
  }
}
