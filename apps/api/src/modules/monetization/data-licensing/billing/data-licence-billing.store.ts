/**
 * Every read and write of data licence invoicing's rows (TASK-106j ·
 * `MON-3`; ADR-168): `data_licence_invoices`, and `data_licences`'
 * `billing_status` and `payer_user_id`. Nothing outside `data-licensing/`
 * calls it.
 *
 * Parameterised SQL; every `UPDATE … RETURNING` goes through a CTE, because
 * `manager.query` answers `[rows, affected]` for a bare one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  CurrencyCode,
  DataLicenceBillingStatus,
  DataLicenceInvoiceStatus,
} from '@jeiger/contracts';

export interface InvoiceRow {
  readonly id: string;
  readonly licenceId: string;
  readonly businessId: string;
  readonly period: string;
  readonly currency: CurrencyCode;
  readonly priceMinor: number;
  readonly amountMinor: number;
  readonly payerUserId: string | null;
  readonly status: DataLicenceInvoiceStatus;
  readonly attempts: number;
  readonly transactionId: string | null;
  readonly lastError: string | null;
  readonly paidAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type NewInvoice = Pick<
  InvoiceRow,
  | 'licenceId'
  | 'businessId'
  | 'period'
  | 'currency'
  | 'priceMinor'
  | 'amountMinor'
  | 'payerUserId'
  | 'status'
>;

/** An agreed licence the billing run may owe an invoice for. */
export interface BillableLicence {
  readonly id: string;
  readonly endedAt: Date | null;
}

const INVOICE_COLUMNS = `id, licence_id, business_id, period, currency, price_minor, amount_minor,
  payer_user_id, status, attempts, transaction_id, last_error, paid_at, created_at, updated_at`;

type Raw = Record<string, unknown>;

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const textOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);

function toInvoice(raw: Raw): InvoiceRow {
  return {
    id: String(raw.id),
    licenceId: String(raw.licence_id),
    businessId: String(raw.business_id),
    period: String(raw.period),
    currency: String(raw.currency) as CurrencyCode,
    // `bigint` arrives as a string; a licence price is far below 2^53.
    priceMinor: Number(raw.price_minor),
    amountMinor: Number(raw.amount_minor),
    payerUserId: textOrNull(raw.payer_user_id),
    status: raw.status as DataLicenceInvoiceStatus,
    attempts: Number(raw.attempts),
    transactionId: textOrNull(raw.transaction_id),
    lastError: textOrNull(raw.last_error),
    paidAt: raw.paid_at === null || raw.paid_at === undefined ? null : date(raw.paid_at),
    createdAt: date(raw.created_at),
    updatedAt: date(raw.updated_at),
  };
}

@Injectable()
export class DataLicenceBillingStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private q(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /** One licence's billing, serialised: raising, failing and paying its invoices. */
  async lockLicenceBilling(licenceId: string, manager: EntityManager): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `data-licence-billing:${licenceId}`,
    ]);
  }

  /**
   * Agreed licences (active, expired or terminated) whose **latest owed
   * period** has no invoice yet — the period holding `now`, or the instant
   * before the licence stopped if that is earlier. The run raises every
   * missing period up to now in one transaction, so the latest being
   * invoiced means all are; this is `dataLicenceBillingPeriods`' last answer
   * written in SQL (`IYYY-"W"IW` is the ISO week, as `isoWeekOf` counts it),
   * and it keeps a licence that owes nothing from taking a batch slot (the
   * P106b rule). The pure function, re-asked under the licence's lock,
   * decides.
   */
  async billableLicences(now: Date, limit: number): Promise<BillableLicence[]> {
    const rows: Raw[] = await this.dataSource.query(
      `WITH agreed AS (
         SELECT l.id, l.delivery, l.cadence, l.ended_at, l.starts_at,
                LEAST($1::timestamptz,
                      COALESCE(l.ended_at, l.ends_at) - interval '1 millisecond') AS last_at
           FROM data_licences l
          WHERE l.status IN ('active', 'expired', 'terminated')
            AND l.starts_at <= $1)
       SELECT a.id, a.ended_at
         FROM agreed a
        WHERE a.last_at >= a.starts_at
          AND NOT EXISTS (
                SELECT 1 FROM data_licence_invoices i
                 WHERE i.licence_id = a.id
                   AND i.period = CASE
                         WHEN a.delivery = 'export' THEN 'export'
                         WHEN a.cadence = 'monthly' THEN to_char(a.last_at AT TIME ZONE 'UTC', 'YYYY-MM')
                         ELSE to_char(a.last_at AT TIME ZONE 'UTC', 'IYYY-"W"IW')
                       END)
        ORDER BY a.starts_at, a.id
        LIMIT $2`,
      [now, limit],
    );
    return rows.map((raw) => ({
      id: String(raw.id),
      endedAt: raw.ended_at === null || raw.ended_at === undefined ? null : date(raw.ended_at),
    }));
  }

  async periodsInvoiced(licenceId: string, manager?: EntityManager): Promise<Set<string>> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT period FROM data_licence_invoices WHERE licence_id = $1`,
      [licenceId],
    );
    return new Set(rows.map((raw) => String(raw.period)));
  }

  /** `null` when the period's invoice already exists (`UNIQUE (licence_id, period)`). */
  async insertInvoice(manager: EntityManager, input: NewInvoice): Promise<InvoiceRow | null> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO data_licence_invoices
         (licence_id, business_id, period, currency, price_minor, amount_minor, payer_user_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (licence_id, period) DO NOTHING
       RETURNING ${INVOICE_COLUMNS}`,
      [
        input.licenceId,
        input.businessId,
        input.period,
        input.currency,
        input.priceMinor,
        input.amountMinor,
        input.payerUserId,
        input.status,
      ],
    );
    return rows[0] === undefined ? null : toInvoice(rows[0]);
  }

  async invoice(id: string, manager?: EntityManager, lock = false): Promise<InvoiceRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${INVOICE_COLUMNS} FROM data_licence_invoices WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toInvoice(rows[0]);
  }

  async invoiceFor(licenceId: string, period: string): Promise<InvoiceRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${INVOICE_COLUMNS} FROM data_licence_invoices WHERE licence_id = $1 AND period = $2`,
      [licenceId, period],
    );
    return rows[0] === undefined ? null : toInvoice(rows[0]);
  }

  async pendingInvoices(limit: number): Promise<InvoiceRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${INVOICE_COLUMNS} FROM data_licence_invoices
        WHERE status = 'pending' ORDER BY created_at, id LIMIT $1`,
      [limit],
    );
    return rows.map(toInvoice);
  }

  /** Newest first, `(created_at, id)` keyset — the cursor's own row is looked up. */
  async invoices(filter: {
    readonly licenceId: string | null;
    readonly businessId: string | null;
    readonly status: DataLicenceInvoiceStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<InvoiceRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${INVOICE_COLUMNS} FROM data_licence_invoices i
        WHERE ($1::uuid IS NULL OR i.licence_id = $1)
          AND ($2::uuid IS NULL OR i.business_id = $2)
          AND ($3::text IS NULL OR i.status = $3)
          AND ($4::uuid IS NULL OR (i.created_at, i.id) <
               (SELECT c.created_at, c.id FROM data_licence_invoices c WHERE c.id = $4))
        ORDER BY i.created_at DESC, i.id DESC
        LIMIT $5`,
      [filter.licenceId, filter.businessId, filter.status, filter.after, filter.limit],
    );
    return rows.map(toInvoice);
  }

  /**
   * Claim the next off-session attempt: one conditional update, so two runs
   * (or a run and a release asked for at once) charge once.
   */
  async claimAttempt(id: string, seenAttempts: number): Promise<InvoiceRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `WITH claimed AS (
         UPDATE data_licence_invoices SET attempts = attempts + 1, updated_at = now()
          WHERE id = $1 AND attempts = $2 AND status = 'pending'
          RETURNING ${INVOICE_COLUMNS})
       SELECT * FROM claimed`,
      [id, seenAttempts],
    );
    return rows[0] === undefined ? null : toInvoice(rows[0]);
  }

  /** Claim a by-hand attempt on a failed invoice; it stays `failed` until the money arrives. */
  async claimManualAttempt(id: string, seenAttempts: number): Promise<InvoiceRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `WITH claimed AS (
         UPDATE data_licence_invoices
            SET attempts = attempts + 1, updated_at = now()
          WHERE id = $1 AND attempts = $2 AND status = 'failed'
          RETURNING ${INVOICE_COLUMNS})
       SELECT * FROM claimed`,
      [id, seenAttempts],
    );
    return rows[0] === undefined ? null : toInvoice(rows[0]);
  }

  async citeTransaction(id: string, transactionId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE data_licence_invoices SET transaction_id = $2, updated_at = now() WHERE id = $1`,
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
      `UPDATE data_licence_invoices
          SET status = 'paid', transaction_id = $2, paid_at = $3, last_error = NULL,
              updated_at = now()
        WHERE id = $1`,
      [id, transactionId, at],
    );
  }

  async markFailed(manager: EntityManager, id: string, reason: string): Promise<void> {
    await manager.query(
      `UPDATE data_licence_invoices SET status = 'failed', last_error = $2, updated_at = now()
        WHERE id = $1`,
      [id, reason],
    );
  }

  async countFailed(licenceId: string, manager: EntityManager): Promise<number> {
    const rows: Raw[] = await manager.query(
      `SELECT count(*)::int AS n FROM data_licence_invoices
        WHERE licence_id = $1 AND status = 'failed'`,
      [licenceId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async setBillingStatus(
    manager: EntityManager,
    licenceId: string,
    status: DataLicenceBillingStatus,
  ): Promise<void> {
    await manager.query(
      `UPDATE data_licences SET billing_status = $2, updated_at = now() WHERE id = $1`,
      [licenceId, status],
    );
  }

  async setPayer(licenceId: string, userId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE data_licences SET payer_user_id = $2, updated_at = now() WHERE id = $1`,
      [licenceId, userId],
    );
  }

  /**
   * Erasure: no licence or invoice names the account as its payer any more.
   * The invoices stay — they are the business's bill — and a licence with no
   * payer fails its next invoice (`no_billing_member`) until a member takes
   * it over.
   */
  async detachPayer(userId: string): Promise<{ licences: number; invoices: number }> {
    return this.transaction(async (manager) => {
      const counted = async (sql: string): Promise<number> => {
        const rows: Raw[] = await manager.query(
          `WITH changed AS (${sql} RETURNING 1) SELECT count(*)::int AS n FROM changed`,
          [userId],
        );
        return Number(rows[0]?.n ?? 0);
      };
      const licences = await counted(
        `UPDATE data_licences SET payer_user_id = NULL, updated_at = now() WHERE payer_user_id = $1`,
      );
      const invoices = await counted(
        `UPDATE data_licence_invoices SET payer_user_id = NULL, updated_at = now()
          WHERE payer_user_id = $1`,
      );
      return { licences, invoices };
    });
  }

  /** Export: the invoices an account was charged for. */
  async paidBy(userId: string): Promise<InvoiceRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${INVOICE_COLUMNS} FROM data_licence_invoices
        WHERE payer_user_id = $1 ORDER BY created_at`,
      [userId],
    );
    return rows.map(toInvoice);
  }
}
