/**
 * The only code that reads or writes `restaurant_ordering_links`,
 * `restaurant_order_referrals` and `restaurant_orders` (P98a · `RST-3`), and
 * the provider statements that reconcile them (TASK-106i:
 * `restaurant_ordering_statements`, `restaurant_ordering_statement_lines`).
 *
 * Raw, parameterised SQL (ADR-130 §7). A link is archived, never deleted, so a
 * referral that names it still reads; an order is unique per provider order,
 * and `insertOrder` answers whether **this** call wrote it — the redelivery
 * guard the service leans on.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  OrderEventStatus,
  OrderReferralSurface,
  OrderingMode,
  OrderingReconciliation,
  OrderingStatementOutcome,
  OrderingStatementVerdict,
} from '@jeiger/contracts';
import type { DataSource, EntityManager } from 'typeorm';

export interface OrderingLinkRow {
  readonly id: string;
  readonly businessId: string;
  readonly provider: string;
  readonly mode: OrderingMode;
  readonly externalRef: string;
  readonly createdAt: Date;
}

export interface OrderReferralRow {
  readonly id: string;
  readonly businessId: string;
  readonly linkId: string;
  readonly provider: string;
  readonly mode: OrderingMode;
  readonly surface: OrderReferralSurface;
  readonly createdAt: Date;
}

export interface RestaurantOrderRow {
  readonly id: string;
  readonly businessId: string;
  readonly provider: string;
  readonly providerOrderId: string;
  readonly referralId: string;
  readonly subtotalMinor: number;
  readonly currency: string;
  readonly commissionMinor: number;
  readonly transactionId: string;
  readonly status: OrderEventStatus;
  /** TASK-106i · where the claim stands with its provider. */
  readonly reconciliation: OrderingReconciliation;
}

/** TASK-339 · a referral as a list draws it: has a provider reported an order from it? */
export interface ListedReferralRow extends OrderReferralRow {
  readonly reported: boolean;
}

/** TASK-339 · a reported order with the columns only a list reads. */
export interface ListedOrderRow extends RestaurantOrderRow {
  readonly mode: OrderingMode;
  readonly surface: OrderReferralSurface;
  readonly completedAt: Date;
  readonly cancelledAt: Date | null;
}

export interface OrderingStatementRow {
  readonly id: string;
  readonly provider: string;
  readonly partnerId: string;
  readonly reference: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly createdAt: Date;
}

export interface OrderingStatementLineRow {
  readonly statementId: string;
  readonly position: number;
  readonly providerOrderId: string;
  readonly orderId: string | null;
  readonly verdict: OrderingStatementVerdict;
  readonly outcome: OrderingStatementOutcome;
  readonly commissionMinor: number;
  readonly currency: string;
  readonly note: string | null;
  /** The claim's recorded commission, when there is a claim. */
  readonly recordedCommissionMinor: number | null;
}

export interface NewRestaurantOrder {
  readonly businessId: string;
  readonly provider: string;
  readonly providerOrderId: string;
  readonly referralId: string;
  readonly mode: OrderingMode;
  readonly surface: OrderReferralSurface;
  readonly subtotalMinor: number;
  readonly currency: string;
  readonly commissionMinor: number;
  readonly feeScheduleId: string | null;
  readonly transactionId: string;
  readonly completedAt: Date;
}

interface LinkRecord {
  id: string;
  business_id: string;
  provider: string;
  mode: OrderingMode;
  external_ref: string;
  created_at: Date | string;
}

interface ReferralRecord {
  id: string;
  business_id: string;
  link_id: string;
  provider: string;
  mode: OrderingMode;
  surface: OrderReferralSurface;
  created_at: Date | string;
}

interface OrderRecord {
  id: string;
  business_id: string;
  provider: string;
  provider_order_id: string;
  referral_id: string;
  subtotal_minor: string | number;
  currency: string;
  commission_minor: string | number;
  transaction_id: string;
  status: OrderEventStatus;
  reconciliation: OrderingReconciliation;
}

const LINK_COLUMNS = 'id, business_id, provider, mode, external_ref, created_at';
const REFERRAL_COLUMNS = 'id, business_id, link_id, provider, mode, surface, created_at';
const ORDER_COLUMNS = `id, business_id, provider, provider_order_id, referral_id, subtotal_minor,
  currency, commission_minor, transaction_id, status, reconciliation`;
const STATEMENT_COLUMNS = `id, provider, partner_id, reference, period_start::text AS period_start,
  period_end::text AS period_end, created_at`;

const linkOf = (row: LinkRecord): OrderingLinkRow => ({
  id: row.id,
  businessId: row.business_id,
  provider: row.provider,
  mode: row.mode,
  externalRef: row.external_ref,
  createdAt: new Date(row.created_at),
});

const referralOf = (row: ReferralRecord): OrderReferralRow => ({
  id: row.id,
  businessId: row.business_id,
  linkId: row.link_id,
  provider: row.provider,
  mode: row.mode,
  surface: row.surface,
  createdAt: new Date(row.created_at),
});

const orderOf = (row: OrderRecord): RestaurantOrderRow => ({
  id: row.id,
  businessId: row.business_id,
  provider: row.provider,
  providerOrderId: row.provider_order_id,
  referralId: row.referral_id,
  subtotalMinor: Number(row.subtotal_minor),
  currency: row.currency,
  commissionMinor: Number(row.commission_minor),
  transactionId: row.transaction_id,
  status: row.status,
  reconciliation: row.reconciliation,
});

type ListedOrderRecord = OrderRecord & {
  mode: OrderingMode;
  surface: OrderReferralSurface;
  completed_at: Date | string;
  cancelled_at: Date | string | null;
};

function listedReferralOf(row: ReferralRecord & { reported: boolean }): ListedReferralRow {
  return Object.assign(referralOf(row), { reported: row.reported });
}

function listedOrderOf(row: ListedOrderRecord): ListedOrderRow {
  return Object.assign(orderOf(row), {
    mode: row.mode,
    surface: row.surface,
    completedAt: new Date(row.completed_at),
    cancelledAt: row.cancelled_at === null ? null : new Date(row.cancelled_at),
  });
}

type Raw = Record<string, unknown>;

const statementOf = (raw: Raw): OrderingStatementRow => ({
  id: String(raw.id),
  provider: String(raw.provider),
  partnerId: String(raw.partner_id),
  reference: String(raw.reference),
  periodStart: String(raw.period_start),
  periodEnd: String(raw.period_end),
  createdAt: raw.created_at instanceof Date ? raw.created_at : new Date(String(raw.created_at)),
});

/** PostgreSQL's unique-violation SQLSTATE. */
const UNIQUE_VIOLATION = '23505';

export const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: unknown; driverError?: { code?: unknown } }).code === UNIQUE_VIOLATION;

@Injectable()
export class OrderingStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async links(businessId: string): Promise<OrderingLinkRow[]> {
    const rows = await this.dataSource.query<LinkRecord[]>(
      `SELECT ${LINK_COLUMNS} FROM restaurant_ordering_links
        WHERE business_id = $1 AND status = 'active'
        ORDER BY mode, provider, created_at`,
      [businessId],
    );
    return rows.map(linkOf);
  }

  async findLink(businessId: string, linkId: string): Promise<OrderingLinkRow | null> {
    const rows = await this.dataSource.query<LinkRecord[]>(
      `SELECT ${LINK_COLUMNS} FROM restaurant_ordering_links
        WHERE business_id = $1 AND id = $2 AND status = 'active'`,
      [businessId, linkId],
    );
    return rows[0] === undefined ? null : linkOf(rows[0]);
  }

  /** @throws a unique violation (see {@link isUniqueViolation}) for a second active link of one provider and mode. */
  async insertLink(input: {
    businessId: string;
    provider: string;
    mode: OrderingMode;
    externalRef: string;
    actorId: string;
  }): Promise<OrderingLinkRow> {
    const rows = await this.dataSource.query<LinkRecord[]>(
      `INSERT INTO restaurant_ordering_links (business_id, provider, mode, external_ref, updated_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${LINK_COLUMNS}`,
      [input.businessId, input.provider, input.mode, input.externalRef, input.actorId],
    );
    return linkOf(rows[0] as LinkRecord);
  }

  async archiveLink(businessId: string, linkId: string, actorId: string): Promise<boolean> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH archived AS (
         UPDATE restaurant_ordering_links
            SET status = 'archived', updated_by = $3, updated_at = now()
          WHERE business_id = $1 AND id = $2 AND status = 'active'
         RETURNING id)
       SELECT id FROM archived`,
      [businessId, linkId, actorId],
    );
    return rows.length > 0;
  }

  /** Erasure (`PRIV-*`): a link is the restaurant's; who last changed it is forgotten. */
  async forgetStaff(userId: string, manager: EntityManager): Promise<number> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH forgotten AS (
         UPDATE restaurant_ordering_links SET updated_by = NULL WHERE updated_by = $1 RETURNING id)
       SELECT id FROM forgotten`,
      [userId],
    );
    return rows.length;
  }

  async insertReferral(
    link: OrderingLinkRow,
    surface: OrderReferralSurface,
  ): Promise<OrderReferralRow> {
    const rows = await this.dataSource.query<ReferralRecord[]>(
      `INSERT INTO restaurant_order_referrals (business_id, link_id, provider, mode, surface)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${REFERRAL_COLUMNS}`,
      [link.businessId, link.id, link.provider, link.mode, surface],
    );
    return referralOf(rows[0] as ReferralRecord);
  }

  async findReferral(referralId: string): Promise<OrderReferralRow | null> {
    const rows = await this.dataSource.query<ReferralRecord[]>(
      `SELECT ${REFERRAL_COLUMNS} FROM restaurant_order_referrals WHERE id = $1`,
      [referralId],
    );
    return rows[0] === undefined ? null : referralOf(rows[0]);
  }

  async findOrder(provider: string, providerOrderId: string): Promise<RestaurantOrderRow | null> {
    const rows = await this.dataSource.query<OrderRecord[]>(
      `SELECT ${ORDER_COLUMNS} FROM restaurant_orders
        WHERE provider = $1 AND provider_order_id = $2`,
      [provider, providerOrderId],
    );
    return rows[0] === undefined ? null : orderOf(rows[0]);
  }

  /** `true` when this call wrote the row; `false` when the provider order was already recorded. */
  async insertOrder(order: NewRestaurantOrder): Promise<boolean> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `INSERT INTO restaurant_orders
         (business_id, provider, provider_order_id, referral_id, mode, surface, subtotal_minor,
          currency, commission_minor, fee_schedule_id, transaction_id, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (provider, provider_order_id) DO NOTHING
       RETURNING id`,
      [
        order.businessId,
        order.provider,
        order.providerOrderId,
        order.referralId,
        order.mode,
        order.surface,
        order.subtotalMinor,
        order.currency,
        order.commissionMinor,
        order.feeScheduleId,
        order.transactionId,
        order.completedAt,
      ],
    );
    return rows.length > 0;
  }

  /** `true` when this call cancelled it; `false` when it was already cancelled or never recorded. */
  async cancelOrder(orderId: string, at: Date): Promise<boolean> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH cancelled AS (
         UPDATE restaurant_orders SET status = 'cancelled', cancelled_at = $2
          WHERE id = $1 AND status = 'completed'
         RETURNING id)
       SELECT id FROM cancelled`,
      [orderId, at],
    );
    return rows.length > 0;
  }

  /* ------------------------------------------------------- lists (TASK-339) */

  /**
   * Order taps, newest first, for one restaurant or (`null`) for every one,
   * with the count of all of them. No row names anybody: the table has no
   * column for it.
   */
  async referralPage(
    businessId: string | null,
    limit: number,
  ): Promise<{ items: ListedReferralRow[]; total: number }> {
    const [rows, counted] = await Promise.all([
      this.dataSource.query<(ReferralRecord & { reported: boolean })[]>(
        `WITH page AS (
           SELECT ${REFERRAL_COLUMNS} FROM restaurant_order_referrals
            WHERE ($1::uuid IS NULL OR business_id = $1)
            ORDER BY created_at DESC, id DESC
            LIMIT $2)
         SELECT page.*,
                EXISTS (SELECT 1 FROM restaurant_orders o
                         WHERE o.business_id = page.business_id AND o.referral_id = page.id)
                  AS reported
           FROM page
          ORDER BY page.created_at DESC, page.id DESC`,
        [businessId, limit],
      ),
      this.dataSource.query<{ total: number }[]>(
        `SELECT count(*)::int AS total FROM restaurant_order_referrals
          WHERE ($1::uuid IS NULL OR business_id = $1)`,
        [businessId],
      ),
    ]);
    return {
      items: rows.map((row) => listedReferralOf(row)),
      total: counted[0]?.total ?? 0,
    };
  }

  /** Reported orders, newest first, for one restaurant or (`null`) for every one. */
  async orderPage(
    businessId: string | null,
    limit: number,
  ): Promise<{ items: ListedOrderRow[]; total: number }> {
    const [rows, counted] = await Promise.all([
      this.dataSource.query<ListedOrderRecord[]>(
        `SELECT ${ORDER_COLUMNS}, mode, surface, completed_at, cancelled_at
           FROM restaurant_orders
          WHERE ($1::uuid IS NULL OR business_id = $1)
          ORDER BY completed_at DESC, id DESC
          LIMIT $2`,
        [businessId, limit],
      ),
      this.dataSource.query<{ total: number }[]>(
        `SELECT count(*)::int AS total FROM restaurant_orders
          WHERE ($1::uuid IS NULL OR business_id = $1)`,
        [businessId],
      ),
    ]);
    return {
      items: rows.map((row) => listedOrderOf(row)),
      total: counted[0]?.total ?? 0,
    };
  }

  /* ---------------------------------------------------- reconciliation (106i) */

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /** A provider's claim, locked for the statement deciding it. */
  async lockOrder(
    manager: EntityManager,
    provider: string,
    providerOrderId: string,
  ): Promise<RestaurantOrderRow | null> {
    const rows: OrderRecord[] = await manager.query(
      `SELECT ${ORDER_COLUMNS} FROM restaurant_orders
        WHERE provider = $1 AND provider_order_id = $2 FOR UPDATE`,
      [provider, providerOrderId],
    );
    return rows[0] === undefined ? null : orderOf(rows[0]);
  }

  /** Decide a claim. The guard trigger refuses a second decision. */
  async reconcileOrder(
    manager: EntityManager,
    orderId: string,
    reconciliation: Exclude<OrderingReconciliation, 'unreconciled'>,
    at: Date,
  ): Promise<void> {
    await manager.query(
      `UPDATE restaurant_orders SET reconciliation = $2, reconciled_at = $3
        WHERE id = $1 AND reconciliation = 'unreconciled'`,
      [orderId, reconciliation, at],
    );
  }

  /** `null` when the provider already has a statement with that reference. */
  async insertStatement(
    manager: EntityManager,
    input: {
      readonly provider: string;
      readonly partnerId: string;
      readonly reference: string;
      readonly periodStart: string;
      readonly periodEnd: string;
      readonly recordedBy: string;
    },
  ): Promise<OrderingStatementRow | null> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO restaurant_ordering_statements
         (provider, partner_id, reference, period_start, period_end, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (provider, reference) DO NOTHING
       RETURNING ${STATEMENT_COLUMNS}`,
      [
        input.provider,
        input.partnerId,
        input.reference,
        input.periodStart,
        input.periodEnd,
        input.recordedBy,
      ],
    );
    return rows[0] === undefined ? null : statementOf(rows[0]);
  }

  async insertStatementLine(
    manager: EntityManager,
    line: Omit<OrderingStatementLineRow, 'recordedCommissionMinor'>,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO restaurant_ordering_statement_lines
         (statement_id, position, provider_order_id, order_id, verdict, outcome, commission_minor,
          currency, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        line.statementId,
        line.position,
        line.providerOrderId,
        line.orderId,
        line.verdict,
        line.outcome,
        line.commissionMinor,
        line.currency,
        line.note,
      ],
    );
  }

  async statement(id: string): Promise<OrderingStatementRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${STATEMENT_COLUMNS} FROM restaurant_ordering_statements WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : statementOf(rows[0]);
  }

  /** Newest first, by its own instant; the cursor's row is looked up for the keyset. */
  async statements(filter: {
    readonly provider: string | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<OrderingStatementRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${STATEMENT_COLUMNS} FROM restaurant_ordering_statements
        WHERE ($1::text IS NULL OR provider = $1)
          AND ($2::uuid IS NULL OR (created_at, id) <
               (SELECT created_at, id FROM restaurant_ordering_statements WHERE id = $2))
        ORDER BY created_at DESC, id DESC
        LIMIT $3`,
      [filter.provider, filter.after, filter.limit],
    );
    return rows.map(statementOf);
  }

  async statementLines(statementIds: readonly string[]): Promise<OrderingStatementLineRow[]> {
    if (statementIds.length === 0) return [];
    const rows: Raw[] = await this.dataSource.query(
      `SELECT l.statement_id, l.position, l.provider_order_id, l.order_id, l.verdict, l.outcome,
              l.commission_minor, l.currency, l.note, o.commission_minor AS recorded_commission_minor
         FROM restaurant_ordering_statement_lines l
         LEFT JOIN restaurant_orders o ON o.id = l.order_id
        WHERE l.statement_id = ANY($1::uuid[])
        ORDER BY l.statement_id, l.position`,
      [statementIds],
    );
    return rows.map((raw) => ({
      statementId: String(raw.statement_id),
      position: Number(raw.position),
      providerOrderId: String(raw.provider_order_id),
      orderId: raw.order_id === null ? null : String(raw.order_id),
      verdict: raw.verdict as OrderingStatementVerdict,
      outcome: raw.outcome as OrderingStatementOutcome,
      commissionMinor: Number(raw.commission_minor),
      currency: String(raw.currency),
      note: raw.note === null ? null : String(raw.note),
      recordedCommissionMinor:
        raw.recorded_commission_minor === null ? null : Number(raw.recorded_commission_minor),
    }));
  }
}
