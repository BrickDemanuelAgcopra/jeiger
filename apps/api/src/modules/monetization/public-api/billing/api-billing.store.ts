/**
 * P91b's tables (migration `1789008300000-PublicApiBilling`): billing accounts,
 * invoices, the detector signals, the findings and the alerts sent — plus the
 * one `api_applications` column they move (`billing_status`).
 *
 * `PublicApiStore`'s conventions: plain parameterised SQL through
 * `manager.query`, explicit mappers, `bigint` read as text and converted here,
 * and every `UPDATE … RETURNING` wrapped in a CTE (P50: through `manager.query`
 * it otherwise answers `[rows, affected]`). Nothing outside
 * `modules/monetization/public-api` reads these tables.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import type {
  ApiAbuseKind,
  ApiBillingStatus,
  ApiInvoiceStatus,
  ApiUsageSignal,
  CurrencyCode,
} from '@jeiger/contracts';

import { ownerIds } from '../public-api.owner.js';
import type {
  ApiAbuseDetectionRow,
  ApiBillingAccountRow,
  ApiInvoiceRow,
  ApiOwner,
  ApiOwnerIds,
  ApiUsageMonthlyRow,
} from '../public-api.types.js';

type Raw = Record<string, unknown>;

const text = (value: unknown): string => String(value);
const textOrNull = (value: unknown): string | null => (value === null ? null : String(value));
const num = (value: unknown): number => Number(value);
const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const dateOrNull = (value: unknown): Date | null => (value === null ? null : date(value));
const day = (value: unknown): string =>
  value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
/** P100h · both owner columns; a hand-built row from before the migration has no `network_id`. */
const ownerColumns = (row: Raw): ApiOwnerIds => ({
  businessId: textOrNull(row['business_id'] ?? null),
  networkId: textOrNull(row['network_id'] ?? null),
});

function toAccount(row: Raw): ApiBillingAccountRow {
  return {
    ...ownerColumns(row),
    billingUserId: textOrNull(row['billing_user_id']),
    createdAt: date(row['created_at']),
    updatedAt: date(row['updated_at']),
  };
}

function toInvoice(row: Raw): ApiInvoiceRow {
  return {
    id: text(row['id']),
    applicationId: text(row['application_id']),
    month: text(row['month']),
    ...ownerColumns(row),
    apiPlanId: text(row['api_plan_id']),
    planPriceMinor: num(row['plan_price_minor']),
    overageCalls: num(row['overage_calls']),
    overageAmountMinor: num(row['overage_amount_minor']),
    amountMinor: num(row['amount_minor']),
    currency: text(row['currency']) as CurrencyCode,
    billingUserId: textOrNull(row['billing_user_id']),
    status: text(row['status']) as ApiInvoiceStatus,
    attempts: num(row['attempts']),
    transactionId: textOrNull(row['transaction_id']),
    lastError: textOrNull(row['last_error']),
    paidAt: dateOrNull(row['paid_at']),
    createdAt: date(row['created_at']),
    updatedAt: date(row['updated_at']),
  };
}

function toDetection(row: Raw): ApiAbuseDetectionRow {
  return {
    id: text(row['id']),
    applicationId: text(row['application_id']),
    ...ownerColumns(row),
    day: day(row['day']),
    kind: text(row['kind']) as ApiAbuseKind,
    observed: num(row['observed']),
    threshold: num(row['threshold']),
    caseId: textOrNull(row['case_id']),
    createdAt: date(row['created_at']),
  };
}

export interface NewApiInvoice {
  readonly applicationId: string;
  readonly month: string;
  readonly owner: ApiOwner;
  readonly apiPlanId: string;
  readonly planPriceMinor: number;
  readonly overageCalls: number;
  readonly overageAmountMinor: number;
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
  readonly billingUserId: string | null;
  readonly status: Extract<ApiInvoiceStatus, 'pending' | 'nothing_due'>;
}

export interface ApiSignalRow {
  readonly applicationId: string;
  readonly day: string;
  readonly signal: ApiUsageSignal;
  readonly count: number;
}

@Injectable()
export class ApiBillingStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private m(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* -------------------------------------------------------------- accounts */

  async findAccount(owner: ApiOwner): Promise<ApiBillingAccountRow | null> {
    const ids = ownerIds(owner);
    const [row] = await this.m().query<Raw[]>(
      `SELECT * FROM api_billing_accounts WHERE business_id = $1 OR network_id = $2`,
      [ids.businessId, ids.networkId],
    );
    return row === undefined ? null : toAccount(row);
  }

  /** P100h · the arbiter is the owner's own unique constraint, so the statement is chosen, never built. */
  async upsertAccount(owner: ApiOwner, billingUserId: string): Promise<ApiBillingAccountRow> {
    const [row] = await this.m().query<Raw[]>(
      owner.type === 'business'
        ? `INSERT INTO api_billing_accounts (business_id, billing_user_id) VALUES ($1, $2)
           ON CONFLICT (business_id) DO UPDATE
              SET billing_user_id = EXCLUDED.billing_user_id, updated_at = now()
           RETURNING *`
        : `INSERT INTO api_billing_accounts (network_id, billing_user_id) VALUES ($1, $2)
           ON CONFLICT (network_id) DO UPDATE
              SET billing_user_id = EXCLUDED.billing_user_id, updated_at = now()
           RETURNING *`,
      [owner.id, billingUserId],
    );
    if (row === undefined) throw new Error('the billing account upsert returned nothing');
    return toAccount(row);
  }

  /** Application ids of an owner that are `past_due`. */
  async pastDueApplicationsOf(owner: ApiOwner): Promise<string[]> {
    const ids = ownerIds(owner);
    const rows = await this.m().query<{ id: string }[]>(
      `SELECT id FROM api_applications
        WHERE (business_id = $1 OR network_id = $2) AND billing_status = 'past_due'
        ORDER BY created_at, id`,
      [ids.businessId, ids.networkId],
    );
    return rows.map((row) => row.id);
  }

  /* -------------------------------------------------------------- invoices */

  /** Closed months that have no invoice yet — the billing run's work list. */
  async closedMonthsToInvoice(limit: number): Promise<ApiUsageMonthlyRow[]> {
    const rows = await this.m().query<Raw[]>(
      `SELECT m.* FROM api_usage_monthly m
         LEFT JOIN api_invoices i ON i.application_id = m.application_id AND i.month = m.month
        WHERE m.status = 'closed' AND i.id IS NULL
        ORDER BY m.month, m.application_id
        LIMIT $1`,
      [limit],
    );
    return rows.map((row) => ({
      applicationId: text(row['application_id']),
      month: text(row['month']),
      apiPlanId: text(row['api_plan_id']),
      includedCalls: num(row['included_calls']),
      calls: num(row['calls']),
      overageCalls: num(row['overage_calls']),
      overageAmountMinor: num(row['overage_amount_minor']),
      currency: text(row['currency']) as CurrencyCode,
      feeScheduleId: textOrNull(row['fee_schedule_id']),
      status: 'closed',
      computedAt: date(row['computed_at']),
      closedAt: dateOrNull(row['closed_at']),
    }));
  }

  /** `pg_advisory_xact_lock` on the application — every invoice write for it takes this first. */
  async lockApplicationBilling(applicationId: string, manager: EntityManager): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `api-billing:${applicationId}`,
    ]);
  }

  /**
   * Raise an invoice. `ON CONFLICT DO NOTHING` on `(application_id, month)`:
   * a second run, or two runs at once, raise nothing — `null` says so.
   */
  async insertInvoice(
    invoice: NewApiInvoice,
    manager: EntityManager,
  ): Promise<ApiInvoiceRow | null> {
    const [row] = await manager.query<Raw[]>(
      `INSERT INTO api_invoices
         (application_id, month, business_id, network_id, api_plan_id, plan_price_minor,
          overage_calls, overage_amount_minor, amount_minor, currency, billing_user_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (application_id, month) DO NOTHING
       RETURNING *`,
      [
        invoice.applicationId,
        invoice.month,
        ownerIds(invoice.owner).businessId,
        ownerIds(invoice.owner).networkId,
        invoice.apiPlanId,
        invoice.planPriceMinor,
        invoice.overageCalls,
        invoice.overageAmountMinor,
        invoice.amountMinor,
        invoice.currency,
        invoice.billingUserId,
        invoice.status,
      ],
    );
    return row === undefined ? null : toInvoice(row);
  }

  async findInvoice(id: string, manager?: EntityManager): Promise<ApiInvoiceRow | null> {
    const [row] = await this.m(manager).query<Raw[]>(`SELECT * FROM api_invoices WHERE id = $1`, [
      id,
    ]);
    return row === undefined ? null : toInvoice(row);
  }

  async lockInvoice(id: string, manager: EntityManager): Promise<ApiInvoiceRow | null> {
    const [row] = await manager.query<Raw[]>(
      `SELECT * FROM api_invoices WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return row === undefined ? null : toInvoice(row);
  }

  /**
   * Claim the next attempt of a pending invoice: one conditional update, so two
   * runs that both saw it pending cannot both charge it (the loser gets `null`).
   */
  async claimAttempt(id: string, seenAttempts: number): Promise<ApiInvoiceRow | null> {
    const [row] = await this.m().query<Raw[]>(
      `WITH claimed AS (
         UPDATE api_invoices SET attempts = attempts + 1, updated_at = now()
          WHERE id = $1 AND status = 'pending' AND attempts = $2
          RETURNING *)
       SELECT * FROM claimed`,
      [id, seenAttempts],
    );
    return row === undefined ? null : toInvoice(row);
  }

  /** Claim the next attempt of a failed invoice paid by hand (the attempt counter only). */
  async claimManualAttempt(id: string, seenAttempts: number): Promise<ApiInvoiceRow | null> {
    const [row] = await this.m().query<Raw[]>(
      `WITH claimed AS (
         UPDATE api_invoices SET attempts = attempts + 1, updated_at = now()
          WHERE id = $1 AND status = 'failed' AND attempts = $2
          RETURNING *)
       SELECT * FROM claimed`,
      [id, seenAttempts],
    );
    return row === undefined ? null : toInvoice(row);
  }

  async citeTransaction(id: string, transactionId: string | null): Promise<void> {
    await this.m().query(
      `UPDATE api_invoices SET transaction_id = $2, updated_at = now() WHERE id = $1`,
      [id, transactionId],
    );
  }

  async markPaid(
    id: string,
    transactionId: string,
    at: Date,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE api_invoices
          SET status = 'paid', paid_at = $3, transaction_id = $2, last_error = NULL, updated_at = now()
        WHERE id = $1`,
      [id, transactionId, at],
    );
  }

  async markFailed(id: string, reason: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE api_invoices SET status = 'failed', last_error = $2, updated_at = now() WHERE id = $1`,
      [id, reason],
    );
  }

  async countFailed(applicationId: string, manager: EntityManager): Promise<number> {
    const [row] = await manager.query<{ n: string }[]>(
      `SELECT count(*) AS n FROM api_invoices WHERE application_id = $1 AND status = 'failed'`,
      [applicationId],
    );
    return Number(row?.n ?? 0);
  }

  async setBillingStatus(
    applicationId: string,
    status: ApiBillingStatus,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE api_applications SET billing_status = $2, updated_at = now()
        WHERE id = $1 AND billing_status <> $2`,
      [applicationId, status],
    );
  }

  /** Pending invoices a run must charge (never attempted) or reconcile (a charge in flight). */
  async pendingInvoices(limit: number): Promise<ApiInvoiceRow[]> {
    const rows = await this.m().query<Raw[]>(
      `SELECT * FROM api_invoices WHERE status = 'pending' ORDER BY created_at, id LIMIT $1`,
      [limit],
    );
    return rows.map(toInvoice);
  }

  async invoicesOf(owner: ApiOwner, limit: number): Promise<ApiInvoiceRow[]> {
    const ids = ownerIds(owner);
    const rows = await this.m().query<Raw[]>(
      `SELECT * FROM api_invoices WHERE business_id = $1 OR network_id = $2
        ORDER BY month DESC, created_at DESC LIMIT $3`,
      [ids.businessId, ids.networkId, limit],
    );
    return rows.map(toInvoice);
  }

  async adminInvoices(filter: {
    readonly status?: ApiInvoiceStatus | undefined;
    readonly businessId?: string | undefined;
    readonly networkId?: string | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ readonly items: ApiInvoiceRow[]; readonly total: number }> {
    const params = [filter.status ?? null, filter.businessId ?? null, filter.networkId ?? null];
    const where =
      `($1::text IS NULL OR status = $1) AND ($2::uuid IS NULL OR business_id = $2)` +
      ` AND ($3::uuid IS NULL OR network_id = $3)`;
    const [rows, [count]] = await Promise.all([
      this.m().query<Raw[]>(
        `SELECT * FROM api_invoices WHERE ${where}
          ORDER BY created_at DESC, id DESC LIMIT $4 OFFSET $5`,
        [...params, filter.limit, filter.offset],
      ),
      this.m().query<{ n: string }[]>(
        `SELECT count(*) AS n FROM api_invoices WHERE ${where}`,
        params,
      ),
    ]);
    return { items: rows.map(toInvoice), total: Number(count?.n ?? 0) };
  }

  /* --------------------------------------------------------------- signals */

  /** The detectors' counters, copied with `GREATEST` beside the meter (`upsertDaily`'s rule). */
  async upsertSignals(rows: readonly ApiSignalRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.m().query(
      `INSERT INTO api_usage_signals_daily (application_id, day, signal, count)
       SELECT * FROM unnest($1::uuid[], $2::date[], $3::text[], $4::bigint[])
       ON CONFLICT (application_id, day, signal)
       DO UPDATE SET count = GREATEST(api_usage_signals_daily.count, EXCLUDED.count),
                     updated_at = now()`,
      [
        rows.map((row) => row.applicationId),
        rows.map((row) => row.day),
        rows.map((row) => row.signal),
        rows.map((row) => row.count),
      ],
    );
  }

  /** Every application's signals on one UTC day, with the owner each belongs to. */
  async signalsOn(dayValue: string): Promise<
    (ApiOwnerIds & {
      readonly applicationId: string;
      readonly signal: ApiUsageSignal;
      readonly count: number;
    })[]
  > {
    const rows = await this.m().query<Raw[]>(
      `SELECT s.application_id, a.business_id, a.network_id, s.signal, s.count
         FROM api_usage_signals_daily s JOIN api_applications a ON a.id = s.application_id
        WHERE s.day = $1::date
        ORDER BY s.application_id, s.signal`,
      [dayValue],
    );
    return rows.map((row) => ({
      applicationId: text(row['application_id']),
      businessId: textOrNull(row['business_id'] ?? null),
      networkId: textOrNull(row['network_id'] ?? null),
      signal: text(row['signal']) as ApiUsageSignal,
      count: num(row['count']),
    }));
  }

  /* ------------------------------------------------------------ detections */

  /**
   * Record a finding — once per application, day and kind. `null` when it was
   * already recorded, which is what keeps a rescan from filing twice.
   */
  async recordDetection(input: {
    readonly applicationId: string;
    readonly owner: ApiOwner;
    readonly day: string;
    readonly kind: ApiAbuseKind;
    readonly observed: number;
    readonly threshold: number;
  }): Promise<ApiAbuseDetectionRow | null> {
    const [row] = await this.m().query<Raw[]>(
      `INSERT INTO api_abuse_detections
         (application_id, business_id, network_id, day, kind, observed, threshold)
       VALUES ($1, $2, $3, $4::date, $5, $6, $7)
       ON CONFLICT (application_id, day, kind) DO NOTHING
       RETURNING *`,
      [
        input.applicationId,
        ownerIds(input.owner).businessId,
        ownerIds(input.owner).networkId,
        input.day,
        input.kind,
        input.observed,
        input.threshold,
      ],
    );
    return row === undefined ? null : toDetection(row);
  }

  async citeCase(detectionId: string, caseId: string): Promise<void> {
    await this.m().query(`UPDATE api_abuse_detections SET case_id = $2 WHERE id = $1`, [
      detectionId,
      caseId,
    ]);
  }

  async detections(filter: {
    readonly applicationId?: string | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ readonly items: ApiAbuseDetectionRow[]; readonly total: number }> {
    const params = [filter.applicationId ?? null];
    const where = `($1::uuid IS NULL OR application_id = $1)`;
    const [rows, [count]] = await Promise.all([
      this.m().query<Raw[]>(
        `SELECT * FROM api_abuse_detections WHERE ${where}
          ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
        [...params, filter.limit, filter.offset],
      ),
      this.m().query<{ n: string }[]>(
        `SELECT count(*) AS n FROM api_abuse_detections WHERE ${where}`,
        params,
      ),
    ]);
    return { items: rows.map(toDetection), total: Number(count?.n ?? 0) };
  }

  /* ---------------------------------------------------------------- alerts */

  async alertsSent(applicationId: string, month: string): Promise<number[]> {
    const rows = await this.m().query<{ percent: number }[]>(
      `SELECT percent FROM api_usage_alerts WHERE application_id = $1 AND month = $2`,
      [applicationId, month],
    );
    return rows.map((row) => Number(row.percent));
  }

  /**
   * Record alert percentages; answers the ones this call inserted. Two rollups
   * racing for one month both try, and only the one whose insert landed sends.
   */
  async recordAlerts(
    applicationId: string,
    month: string,
    percents: readonly number[],
  ): Promise<number[]> {
    if (percents.length === 0) return [];
    const rows = await this.m().query<{ percent: number }[]>(
      `INSERT INTO api_usage_alerts (application_id, month, percent)
       SELECT $1, $2, unnest($3::int[])
       ON CONFLICT (application_id, month, percent) DO NOTHING
       RETURNING percent`,
      [applicationId, month, [...percents]],
    );
    return rows.map((row) => Number(row.percent));
  }

  /* ------------------------------------------------------------ data rights */

  async billingRowsOf(userId: string): Promise<{
    readonly accounts: ApiBillingAccountRow[];
    readonly invoices: ApiInvoiceRow[];
  }> {
    const [accounts, invoices] = await Promise.all([
      this.m().query<Raw[]>(`SELECT * FROM api_billing_accounts WHERE billing_user_id = $1`, [
        userId,
      ]),
      this.m().query<Raw[]>(
        `SELECT * FROM api_invoices WHERE billing_user_id = $1 ORDER BY month`,
        [userId],
      ),
    ]);
    return { accounts: accounts.map(toAccount), invoices: invoices.map(toInvoice) };
  }

  /**
   * Erasure: the person stops being anybody's billing member, and the invoices
   * that named them keep their figures with the payer detached — they are the
   * owner's records, and the ledger row that paid one is commerce's to keep.
   */
  async detachPayer(userId: string): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      const counts = await Promise.all([
        manager.query<{ n: string }[]>(
          `WITH x AS (UPDATE api_billing_accounts SET billing_user_id = NULL, updated_at = now()
                       WHERE billing_user_id = $1 RETURNING 1)
           SELECT count(*) AS n FROM x`,
          [userId],
        ),
        manager.query<{ n: string }[]>(
          `WITH x AS (UPDATE api_invoices SET billing_user_id = NULL, updated_at = now()
                       WHERE billing_user_id = $1 RETURNING 1)
           SELECT count(*) AS n FROM x`,
          [userId],
        ),
      ]);
      return counts.reduce((total, [row]) => total + Number(row?.n ?? 0), 0);
    });
  }
}
