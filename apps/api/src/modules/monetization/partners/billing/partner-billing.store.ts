/**
 * Every read and write of partner billing's tables (TASK-106b · `MON-3`;
 * ADR-163): `partner_billing_accounts`, `partner_membership_months`,
 * `partner_statements`, `partner_statement_lines`, and `certifications.billing_status`.
 * Nothing outside `partners/` calls it.
 *
 * Parameterised SQL, `PartnersStore`'s reasoning; every `UPDATE … RETURNING`
 * goes through a CTE, because `manager.query` answers `[rows, affected]` for a
 * bare one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  CertificationBillingStatus,
  CommissionEntryCause,
  CommissionEntryKind,
  CurrencyCode,
  PartnerStatementStatus,
} from '@jeiger/contracts';

export interface StatementRow {
  readonly id: string;
  readonly certificationId: string;
  readonly programId: string;
  readonly businessId: string;
  readonly month: string;
  readonly currency: CurrencyCode;
  readonly membershipMinor: number;
  readonly membershipFeeScheduleId: string | null;
  readonly commissionMinor: number;
  readonly creditBroughtMinor: number;
  readonly amountMinor: number;
  readonly creditCarriedMinor: number;
  readonly billingUserId: string | null;
  readonly status: PartnerStatementStatus;
  readonly attempts: number;
  readonly transactionId: string | null;
  readonly lastError: string | null;
  readonly paidAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type NewStatement = Omit<
  StatementRow,
  'id' | 'attempts' | 'transactionId' | 'lastError' | 'paidAt' | 'createdAt' | 'updatedAt'
>;

/** A commission entry not yet on any statement. */
export interface UnbilledEntry {
  readonly id: string;
  readonly jobId: string;
  readonly kind: CommissionEntryKind;
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
}

export interface StatementLineRow {
  readonly statementId: string;
  readonly jobId: string;
  readonly kind: CommissionEntryKind;
  readonly cause: CommissionEntryCause;
  readonly amountMinor: number;
  readonly createdAt: Date;
}

const STATEMENT_COLUMNS = `id, certification_id, program_id, business_id, month, currency,
  membership_minor, membership_fee_schedule_id, commission_minor, credit_brought_minor,
  amount_minor, credit_carried_minor, billing_user_id, status, attempts, transaction_id,
  last_error, paid_at, created_at, updated_at`;

type Raw = Record<string, unknown>;

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const textOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);

function toStatement(raw: Raw): StatementRow {
  return {
    id: String(raw.id),
    certificationId: String(raw.certification_id),
    programId: String(raw.program_id),
    businessId: String(raw.business_id),
    month: String(raw.month),
    currency: String(raw.currency) as CurrencyCode,
    membershipMinor: Number(raw.membership_minor),
    membershipFeeScheduleId: textOrNull(raw.membership_fee_schedule_id),
    commissionMinor: Number(raw.commission_minor),
    creditBroughtMinor: Number(raw.credit_brought_minor),
    amountMinor: Number(raw.amount_minor),
    creditCarriedMinor: Number(raw.credit_carried_minor),
    billingUserId: textOrNull(raw.billing_user_id),
    status: raw.status as PartnerStatementStatus,
    attempts: Number(raw.attempts),
    transactionId: textOrNull(raw.transaction_id),
    lastError: textOrNull(raw.last_error),
    paidAt: raw.paid_at === null || raw.paid_at === undefined ? null : date(raw.paid_at),
    createdAt: date(raw.created_at),
    updatedAt: date(raw.updated_at),
  };
}

@Injectable()
export class PartnerBillingStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private q(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /**
   * Every change to a certification's statements or its `billing_status` takes
   * this first, so a raise, a payment and a decline cannot race each other into
   * the wrong standing.
   */
  async lockCertificationBilling(certificationId: string, manager: EntityManager): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `partner-billing:${certificationId}`,
    ]);
  }

  /* ---------------------------------------------------------------- accounts */

  async billingUserOf(businessId: string): Promise<string | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT billing_user_id FROM partner_billing_accounts WHERE business_id = $1`,
      [businessId],
    );
    return textOrNull(rows[0]?.billing_user_id);
  }

  async upsertAccount(businessId: string, userId: string): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO partner_billing_accounts (business_id, billing_user_id)
       VALUES ($1, $2)
       ON CONFLICT (business_id) DO UPDATE
         SET billing_user_id = EXCLUDED.billing_user_id, updated_at = now()`,
      [businessId, userId],
    );
  }

  async pastDueCertificationsOf(businessId: string): Promise<string[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT id FROM certifications
        WHERE business_id = $1 AND billing_status = 'past_due'
        ORDER BY id`,
      [businessId],
    );
    return rows.map((row) => String(row.id));
  }

  /* ------------------------------------------------------------- the billing run */

  /**
   * The certifications with something to bill in `month`: a certified one whose
   * membership for the month has not been decided, or any one holding a
   * commission entry recorded before the month began that no statement carries
   * and whose currency has no statement yet this month.
   */
  async certificationsToBill(month: string, monthStart: Date, limit: number): Promise<string[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT c.id FROM certifications c
        WHERE (c.state = 'certified'
               AND NOT EXISTS (SELECT 1 FROM partner_membership_months m
                                WHERE m.certification_id = c.id AND m.month = $1))
           OR EXISTS (SELECT 1 FROM referral_commission_entries e
                        JOIN referral_jobs j ON j.id = e.job_id
                       WHERE j.certification_id = c.id
                         AND e.created_at < $2
                         AND NOT EXISTS (SELECT 1 FROM partner_statement_lines l
                                          WHERE l.entry_id = e.id)
                         AND NOT EXISTS (SELECT 1 FROM partner_statements s
                                          WHERE s.certification_id = c.id AND s.month = $1
                                            AND s.currency = e.currency))
        ORDER BY c.id
        LIMIT $3`,
      [month, monthStart, limit],
    );
    return rows.map((row) => String(row.id));
  }

  async membershipDecided(
    certificationId: string,
    month: string,
    manager: EntityManager,
  ): Promise<boolean> {
    const rows: Raw[] = await manager.query(
      `SELECT 1 FROM partner_membership_months WHERE certification_id = $1 AND month = $2`,
      [certificationId, month],
    );
    return rows.length > 0;
  }

  async recordMembership(
    manager: EntityManager,
    input: {
      readonly certificationId: string;
      readonly month: string;
      readonly membershipMinor: number;
      readonly statementId: string | null;
    },
  ): Promise<void> {
    await manager.query(
      `INSERT INTO partner_membership_months (certification_id, month, membership_minor, statement_id)
       VALUES ($1, $2, $3, $4)`,
      [input.certificationId, input.month, input.membershipMinor, input.statementId],
    );
  }

  /** The certification's commission entries no statement carries, recorded before `before`. */
  async unbilledEntries(
    certificationId: string,
    before: Date,
    manager: EntityManager,
  ): Promise<UnbilledEntry[]> {
    const rows: Raw[] = await manager.query(
      `SELECT e.id, e.job_id, e.kind, e.amount_minor, e.currency
         FROM referral_commission_entries e
         JOIN referral_jobs j ON j.id = e.job_id
        WHERE j.certification_id = $1
          AND e.created_at < $2
          AND NOT EXISTS (SELECT 1 FROM partner_statement_lines l WHERE l.entry_id = e.id)
        ORDER BY e.created_at, e.id`,
      [certificationId, before],
    );
    return rows.map((row) => ({
      id: String(row.id),
      jobId: String(row.job_id),
      kind: row.kind as CommissionEntryKind,
      amountMinor: Number(row.amount_minor),
      currency: String(row.currency) as CurrencyCode,
    }));
  }

  async statementExists(
    certificationId: string,
    month: string,
    currency: string,
    manager: EntityManager,
  ): Promise<boolean> {
    const rows: Raw[] = await manager.query(
      `SELECT 1 FROM partner_statements
        WHERE certification_id = $1 AND month = $2 AND currency = $3`,
      [certificationId, month, currency],
    );
    return rows.length > 0;
  }

  /** The credit the certification's latest earlier statement in `currency` carried forward. */
  async creditCarriedInto(
    certificationId: string,
    month: string,
    currency: string,
    manager: EntityManager,
  ): Promise<number> {
    const rows: Raw[] = await manager.query(
      `SELECT credit_carried_minor FROM partner_statements
        WHERE certification_id = $1 AND currency = $3 AND month < $2
        ORDER BY month DESC LIMIT 1`,
      [certificationId, month, currency],
    );
    return rows[0] === undefined ? 0 : Number(rows[0].credit_carried_minor);
  }

  async insertStatement(manager: EntityManager, input: NewStatement): Promise<StatementRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO partner_statements
         (certification_id, program_id, business_id, month, currency, membership_minor,
          membership_fee_schedule_id, commission_minor, credit_brought_minor, amount_minor,
          credit_carried_minor, billing_user_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING ${STATEMENT_COLUMNS}`,
      [
        input.certificationId,
        input.programId,
        input.businessId,
        input.month,
        input.currency,
        input.membershipMinor,
        input.membershipFeeScheduleId,
        input.commissionMinor,
        input.creditBroughtMinor,
        input.amountMinor,
        input.creditCarriedMinor,
        input.billingUserId,
        input.status,
      ],
    );
    return toStatement(rows[0] as Raw);
  }

  async insertLines(
    manager: EntityManager,
    statementId: string,
    entryIds: readonly string[],
  ): Promise<void> {
    if (entryIds.length === 0) return;
    await manager.query(
      `INSERT INTO partner_statement_lines (statement_id, entry_id)
       SELECT $1, entry FROM unnest($2::uuid[]) AS entry`,
      [statementId, entryIds],
    );
  }

  /* -------------------------------------------------------------- statements */

  async statement(id: string, manager?: EntityManager, lock = false): Promise<StatementRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${STATEMENT_COLUMNS} FROM partner_statements WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toStatement(rows[0]);
  }

  /** Pending statements, oldest first — the ones to charge and the ones to reconcile. */
  async pendingStatements(limit: number): Promise<StatementRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${STATEMENT_COLUMNS} FROM partner_statements
        WHERE status = 'pending'
        ORDER BY created_at, id
        LIMIT $1`,
      [limit],
    );
    return rows.map(toStatement);
  }

  async statements(filter: {
    readonly businessId: string | null;
    readonly status: PartnerStatementStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<StatementRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${STATEMENT_COLUMNS} FROM partner_statements
        WHERE ($1::uuid IS NULL OR business_id = $1)
          AND ($2::text IS NULL OR status = $2)
          AND ($3::uuid IS NULL OR id < $3)
        ORDER BY id DESC
        LIMIT $4`,
      [filter.businessId, filter.status, filter.after, filter.limit],
    );
    return rows.map(toStatement);
  }

  async linesOf(statementIds: readonly string[]): Promise<StatementLineRow[]> {
    if (statementIds.length === 0) return [];
    const rows: Raw[] = await this.dataSource.query(
      `SELECT l.statement_id, e.job_id, e.kind, e.cause, e.amount_minor, e.created_at
         FROM partner_statement_lines l
         JOIN referral_commission_entries e ON e.id = l.entry_id
        WHERE l.statement_id = ANY($1::uuid[])
        ORDER BY e.created_at, e.id`,
      [statementIds],
    );
    return rows.map((row) => ({
      statementId: String(row.statement_id),
      jobId: String(row.job_id),
      kind: row.kind as CommissionEntryKind,
      cause: row.cause as CommissionEntryCause,
      amountMinor: Number(row.amount_minor),
      createdAt: date(row.created_at),
    }));
  }

  /** Claim the next automatic attempt of a pending statement. `null` when another run did. */
  async claimAttempt(id: string, seenAttempts: number): Promise<StatementRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `WITH claimed AS (
         UPDATE partner_statements SET attempts = attempts + 1, updated_at = now()
          WHERE id = $1 AND status = 'pending' AND attempts = $2
          RETURNING ${STATEMENT_COLUMNS})
       SELECT * FROM claimed`,
      [id, seenAttempts],
    );
    return rows[0] === undefined ? null : toStatement(rows[0]);
  }

  /** Claim the next attempt of a failed statement paid by hand. */
  async claimManualAttempt(id: string, seenAttempts: number): Promise<StatementRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `WITH claimed AS (
         UPDATE partner_statements SET attempts = attempts + 1, updated_at = now()
          WHERE id = $1 AND status = 'failed' AND attempts = $2
          RETURNING ${STATEMENT_COLUMNS})
       SELECT * FROM claimed`,
      [id, seenAttempts],
    );
    return rows[0] === undefined ? null : toStatement(rows[0]);
  }

  async citeTransaction(id: string, transactionId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE partner_statements SET transaction_id = $2, updated_at = now() WHERE id = $1`,
      [id, transactionId],
    );
  }

  async markPaid(
    manager: EntityManager,
    id: string,
    transactionId: string,
    at: Date,
  ): Promise<void> {
    await manager.query(
      `UPDATE partner_statements
          SET status = 'paid', transaction_id = $2, paid_at = $3, last_error = NULL,
              updated_at = now()
        WHERE id = $1`,
      [id, transactionId, at],
    );
  }

  async markFailed(manager: EntityManager, id: string, reason: string): Promise<void> {
    await manager.query(
      `UPDATE partner_statements SET status = 'failed', last_error = $2, updated_at = now()
        WHERE id = $1`,
      [id, reason],
    );
  }

  async countFailed(certificationId: string, manager: EntityManager): Promise<number> {
    const rows: Raw[] = await manager.query(
      `SELECT count(*)::int AS n FROM partner_statements
        WHERE certification_id = $1 AND status = 'failed'`,
      [certificationId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async setBillingStatus(
    manager: EntityManager,
    certificationId: string,
    status: CertificationBillingStatus,
  ): Promise<void> {
    await manager.query(
      `UPDATE certifications SET billing_status = $2, updated_at = now() WHERE id = $1`,
      [certificationId, status],
    );
  }

  /* ------------------------------------------------------------- data rights */

  /** Detach an erased account from the rows that name it as the payer. */
  async detachAccount(userId: string): Promise<{ accounts: number; statements: number }> {
    return this.dataSource.transaction(async (manager) => {
      const accounts: Raw[] = await manager.query(
        `WITH updated AS (
           UPDATE partner_billing_accounts SET billing_user_id = NULL, updated_at = now()
            WHERE billing_user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM updated`,
        [userId],
      );
      const statements: Raw[] = await manager.query(
        `WITH updated AS (
           UPDATE partner_statements SET billing_user_id = NULL, updated_at = now()
            WHERE billing_user_id = $1 RETURNING 1)
         SELECT count(*)::int AS n FROM updated`,
        [userId],
      );
      return {
        accounts: Number(accounts[0]?.n ?? 0),
        statements: Number(statements[0]?.n ?? 0),
      };
    });
  }

  async paidBy(userId: string): Promise<{
    accounts: { businessId: string }[];
    statements: { id: string; month: string }[];
  }> {
    const [accounts, statements]: [Raw[], Raw[]] = await Promise.all([
      this.dataSource.query(
        `SELECT business_id FROM partner_billing_accounts WHERE billing_user_id = $1`,
        [userId],
      ),
      this.dataSource.query(
        `SELECT id, month FROM partner_statements WHERE billing_user_id = $1 ORDER BY month, id`,
        [userId],
      ),
    ]);
    return {
      accounts: accounts.map((row) => ({ businessId: String(row.business_id) })),
      statements: statements.map((row) => ({ id: String(row.id), month: String(row.month) })),
    };
  }
}
