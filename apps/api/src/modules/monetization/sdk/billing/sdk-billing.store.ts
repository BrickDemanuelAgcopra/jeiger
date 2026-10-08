/**
 * Every read and write of SDK billing's rows (TASK-107d · `MON-4`; ADR-173):
 * `sdk_invoices`, and `sdk_licences`' `billing_status` and `payer_user_id`.
 * Nothing outside `sdk/` calls it.
 *
 * Parameterised SQL; every `UPDATE … RETURNING` goes through a CTE, because
 * `manager.query` answers `[rows, affected]` for a bare one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  CurrencyCode,
  SdkBillingStatus,
  SdkInvoiceKind,
  SdkInvoiceStatus,
} from '@jeiger/contracts';

export interface SdkInvoiceRow {
  readonly id: string;
  readonly licenceId: string;
  readonly partnerId: string;
  readonly businessId: string;
  readonly month: string;
  readonly kind: SdkInvoiceKind;
  /** Calls for an invoice, the declared gross for a statement. */
  readonly base: number;
  readonly currency: CurrencyCode | null;
  readonly feeScheduleId: string | null;
  readonly amountMinor: number;
  readonly payerUserId: string | null;
  readonly declaredBy: string | null;
  readonly status: SdkInvoiceStatus;
  readonly attempts: number;
  readonly transactionId: string | null;
  readonly lastError: string | null;
  readonly paidAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type NewSdkInvoice = Pick<
  SdkInvoiceRow,
  | 'licenceId'
  | 'partnerId'
  | 'businessId'
  | 'month'
  | 'kind'
  | 'base'
  | 'currency'
  | 'feeScheduleId'
  | 'amountMinor'
  | 'payerUserId'
  | 'declaredBy'
  | 'status'
>;

/** A licence month the run may invoice: ended, and its usage final. */
export interface SdkBillableMonth {
  readonly licenceId: string;
  readonly month: string;
}

export interface SdkInvoiceFilter {
  readonly licenceId: string | null;
  readonly businessId: string | null;
  readonly kind: SdkInvoiceKind | null;
  readonly status: SdkInvoiceStatus | null;
  readonly after: string | null;
  readonly limit: number;
}

const INVOICE_COLUMNS = `id, licence_id, partner_id, business_id, month, kind, base, currency,
  fee_schedule_id, amount_minor, payer_user_id, declared_by, status, attempts, transaction_id,
  last_error, paid_at, created_at, updated_at`;

type Raw = Record<string, unknown>;

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const textOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);

function toInvoice(raw: Raw): SdkInvoiceRow {
  return {
    id: String(raw.id),
    licenceId: String(raw.licence_id),
    partnerId: String(raw.partner_id),
    businessId: String(raw.business_id),
    month: String(raw.month),
    kind: String(raw.kind) as SdkInvoiceKind,
    // `bigint` arrives as a string; a gross is bounded far below 2^53.
    base: Number(raw.base),
    currency: textOrNull(raw.currency) as CurrencyCode | null,
    feeScheduleId: textOrNull(raw.fee_schedule_id),
    amountMinor: Number(raw.amount_minor),
    payerUserId: textOrNull(raw.payer_user_id),
    declaredBy: textOrNull(raw.declared_by),
    status: String(raw.status) as SdkInvoiceStatus,
    attempts: Number(raw.attempts),
    transactionId: textOrNull(raw.transaction_id),
    lastError: textOrNull(raw.last_error),
    paidAt: raw.paid_at === null || raw.paid_at === undefined ? null : date(raw.paid_at),
    createdAt: date(raw.created_at),
    updatedAt: date(raw.updated_at),
  };
}

@Injectable()
export class SdkBillingStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private q(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /** One licence's billing, serialised: raising, failing and paying its bills. */
  async lockLicenceBilling(licenceId: string, manager: EntityManager): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `sdk-licence-billing:${licenceId}`,
    ]);
  }

  /**
   * Licence months with no invoice yet whose usage is **final**: every month
   * `sdkBillingMonths` owes is ended, and this query keeps one only when no
   * `sdk_usage_monthly` row of it is still `open`, and the rollup has closed
   * it — or there is nothing to roll up (no daily row), so it closes with no
   * calls. A month whose daily rows exist but were never rolled up waits for
   * the rollup. The span is `sdkBillingMonths`' bounds written in SQL; the pure
   * function, re-asked under the licence's lock, decides (the P106b rule).
   */
  async billableMonths(now: Date, limit: number): Promise<SdkBillableMonth[]> {
    const rows: Raw[] = await this.dataSource.query(
      `WITH spans AS (
         SELECT l.id,
                date_trunc('month', GREATEST(l.starts_on::timestamp,
                                             (l.activated_at AT TIME ZONE 'UTC')::date::timestamp)) AS first_month,
                date_trunc('month', LEAST(COALESCE(l.ends_on::timestamp, 'infinity'::timestamp),
                                          COALESCE((l.ended_at AT TIME ZONE 'UTC')::date::timestamp,
                                                   'infinity'::timestamp),
                                          date_trunc('month', $1::timestamptz AT TIME ZONE 'UTC')
                                            - interval '1 day')) AS last_month,
                LEAST(COALESCE(l.ends_on::timestamp, 'infinity'::timestamp),
                      COALESCE((l.ended_at AT TIME ZONE 'UTC')::date::timestamp, 'infinity'::timestamp))
                  AS last_day,
                GREATEST(l.starts_on::timestamp,
                         (l.activated_at AT TIME ZONE 'UTC')::date::timestamp) AS first_day
           FROM sdk_licences l
          WHERE l.activated_at IS NOT NULL),
       months AS (
         SELECT s.id AS licence_id, to_char(m, 'YYYY-MM') AS month
           FROM spans s,
                generate_series(s.first_month, s.last_month, interval '1 month') AS m
          WHERE s.last_day >= s.first_day)
       SELECT m.licence_id, m.month
         FROM months m
        WHERE NOT EXISTS (SELECT 1 FROM sdk_invoices i
                           WHERE i.licence_id = m.licence_id AND i.month = m.month
                             AND i.kind = 'licence')
          AND NOT EXISTS (SELECT 1 FROM sdk_usage_monthly u
                           WHERE u.licence_id = m.licence_id AND u.month = m.month
                             AND u.status = 'open')
          AND (EXISTS (SELECT 1 FROM sdk_usage_monthly u
                        WHERE u.licence_id = m.licence_id AND u.month = m.month)
               OR NOT EXISTS (SELECT 1 FROM sdk_usage_daily d
                               WHERE d.licence_id = m.licence_id
                                 AND d.day >= to_date(m.month || '-01', 'YYYY-MM-DD')
                                 AND d.day < to_date(m.month || '-01', 'YYYY-MM-DD')
                                             + interval '1 month'))
        ORDER BY m.month, m.licence_id
        LIMIT $2`,
      [now, limit],
    );
    return rows.map((raw) => ({ licenceId: String(raw.licence_id), month: String(raw.month) }));
  }

  /** Whether a licence month's usage is final, re-asked under the lock: no open row, and rolled up or empty. */
  async monthFinal(
    licenceId: string,
    month: string,
    manager: EntityManager,
  ): Promise<{ readonly final: boolean; readonly calls: number }> {
    const rows: Raw[] = await manager.query(
      `SELECT
         (SELECT count(*)::int FROM sdk_usage_monthly
           WHERE licence_id = $1 AND month = $2 AND status = 'open') AS open,
         (SELECT count(*)::int FROM sdk_usage_monthly
           WHERE licence_id = $1 AND month = $2) AS rolled,
         (SELECT COALESCE(sum(calls), 0)::bigint FROM sdk_usage_monthly
           WHERE licence_id = $1 AND month = $2) AS calls,
         (SELECT count(*)::int FROM sdk_usage_daily
           WHERE licence_id = $1 AND day >= to_date($2 || '-01', 'YYYY-MM-DD')
             AND day < to_date($2 || '-01', 'YYYY-MM-DD') + interval '1 month') AS days`,
      [licenceId, month],
    );
    const row = rows[0] ?? {};
    const open = Number(row.open ?? 0);
    const rolled = Number(row.rolled ?? 0);
    const days = Number(row.days ?? 0);
    return { final: open === 0 && (rolled > 0 || days === 0), calls: Number(row.calls ?? 0) };
  }

  /** `null` when the month's bill of that kind already exists (`UNIQUE (licence_id, month, kind)`). */
  async insertInvoice(manager: EntityManager, input: NewSdkInvoice): Promise<SdkInvoiceRow | null> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO sdk_invoices
         (licence_id, partner_id, business_id, month, kind, base, currency, fee_schedule_id,
          amount_minor, payer_user_id, declared_by, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (licence_id, month, kind) DO NOTHING
       RETURNING ${INVOICE_COLUMNS}`,
      [
        input.licenceId,
        input.partnerId,
        input.businessId,
        input.month,
        input.kind,
        input.base,
        input.currency,
        input.feeScheduleId,
        input.amountMinor,
        input.payerUserId,
        input.declaredBy,
        input.status,
      ],
    );
    return rows[0] === undefined ? null : toInvoice(rows[0]);
  }

  async invoice(id: string, manager?: EntityManager, lock = false): Promise<SdkInvoiceRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${INVOICE_COLUMNS} FROM sdk_invoices WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toInvoice(rows[0]);
  }

  async invoiceFor(
    licenceId: string,
    month: string,
    kind: SdkInvoiceKind,
    manager?: EntityManager,
  ): Promise<SdkInvoiceRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${INVOICE_COLUMNS} FROM sdk_invoices
        WHERE licence_id = $1 AND month = $2 AND kind = $3`,
      [licenceId, month, kind],
    );
    return rows[0] === undefined ? null : toInvoice(rows[0]);
  }

  async pendingInvoices(limit: number): Promise<SdkInvoiceRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${INVOICE_COLUMNS} FROM sdk_invoices
        WHERE status = 'pending' ORDER BY created_at, id LIMIT $1`,
      [limit],
    );
    return rows.map(toInvoice);
  }

  /** Newest first, `(created_at, id)` keyset — the cursor's own row is looked up. */
  async invoices(filter: SdkInvoiceFilter): Promise<SdkInvoiceRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${INVOICE_COLUMNS} FROM sdk_invoices i
        WHERE ($1::uuid IS NULL OR i.licence_id = $1)
          AND ($2::uuid IS NULL OR i.business_id = $2)
          AND ($3::text IS NULL OR i.kind = $3)
          AND ($4::text IS NULL OR i.status = $4)
          AND ($5::uuid IS NULL OR (i.created_at, i.id) <
               (SELECT c.created_at, c.id FROM sdk_invoices c WHERE c.id = $5))
        ORDER BY i.created_at DESC, i.id DESC
        LIMIT $6`,
      [filter.licenceId, filter.businessId, filter.kind, filter.status, filter.after, filter.limit],
    );
    return rows.map(toInvoice);
  }

  /**
   * Claim the next off-session attempt: one conditional update, so two runs
   * charge once.
   */
  async claimAttempt(id: string, seenAttempts: number): Promise<SdkInvoiceRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `WITH claimed AS (
         UPDATE sdk_invoices SET attempts = attempts + 1, updated_at = now()
          WHERE id = $1 AND attempts = $2 AND status = 'pending'
          RETURNING ${INVOICE_COLUMNS})
       SELECT * FROM claimed`,
      [id, seenAttempts],
    );
    return rows[0] === undefined ? null : toInvoice(rows[0]);
  }

  /** Claim a by-hand attempt on a failed bill; it stays `failed` until the money arrives. */
  async claimManualAttempt(id: string, seenAttempts: number): Promise<SdkInvoiceRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `WITH claimed AS (
         UPDATE sdk_invoices SET attempts = attempts + 1, updated_at = now()
          WHERE id = $1 AND attempts = $2 AND status = 'failed'
          RETURNING ${INVOICE_COLUMNS})
       SELECT * FROM claimed`,
      [id, seenAttempts],
    );
    return rows[0] === undefined ? null : toInvoice(rows[0]);
  }

  async citeTransaction(id: string, transactionId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE sdk_invoices SET transaction_id = $2, updated_at = now() WHERE id = $1`,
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
      `UPDATE sdk_invoices
          SET status = 'paid', transaction_id = $2, paid_at = $3, last_error = NULL,
              updated_at = now()
        WHERE id = $1`,
      [id, transactionId, at],
    );
  }

  async markFailed(manager: EntityManager, id: string, reason: string): Promise<void> {
    await manager.query(
      `UPDATE sdk_invoices SET status = 'failed', last_error = $2, updated_at = now()
        WHERE id = $1`,
      [id, reason],
    );
  }

  async countFailed(licenceId: string, manager: EntityManager): Promise<number> {
    const rows: Raw[] = await manager.query(
      `SELECT count(*)::int AS n FROM sdk_invoices WHERE licence_id = $1 AND status = 'failed'`,
      [licenceId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async setBillingStatus(
    manager: EntityManager,
    licenceId: string,
    status: SdkBillingStatus,
  ): Promise<void> {
    await manager.query(
      `UPDATE sdk_licences SET billing_status = $2, updated_at = now() WHERE id = $1`,
      [licenceId, status],
    );
  }

  async setPayer(licenceId: string, userId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE sdk_licences SET payer_user_id = $2, updated_at = now() WHERE id = $1`,
      [licenceId, userId],
    );
  }

  /**
   * Erasure: no licence or bill names the account as its payer or declarant
   * any more. The bills stay — they are the business's — and a licence with
   * no payer fails its next bill (`no_billing_member`) until a member takes
   * it over.
   */
  async detachPerson(
    userId: string,
  ): Promise<{ licences: number; invoices: number; declarations: number }> {
    return this.transaction(async (manager) => {
      const counted = async (sql: string): Promise<number> => {
        const rows: Raw[] = await manager.query(
          `WITH changed AS (${sql} RETURNING 1) SELECT count(*)::int AS n FROM changed`,
          [userId],
        );
        return Number(rows[0]?.n ?? 0);
      };
      const licences = await counted(
        `UPDATE sdk_licences SET payer_user_id = NULL, updated_at = now() WHERE payer_user_id = $1`,
      );
      const invoices = await counted(
        `UPDATE sdk_invoices SET payer_user_id = NULL, updated_at = now() WHERE payer_user_id = $1`,
      );
      const declarations = await counted(
        `UPDATE sdk_invoices SET declared_by = NULL, updated_at = now() WHERE declared_by = $1`,
      );
      return { licences, invoices, declarations };
    });
  }

  /** Export: the bills an account was charged for or declared. */
  async billsOf(userId: string): Promise<SdkInvoiceRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${INVOICE_COLUMNS} FROM sdk_invoices
        WHERE payer_user_id = $1 OR declared_by = $1 ORDER BY created_at`,
      [userId],
    );
    return rows.map(toInvoice);
  }
}
