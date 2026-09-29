/**
 * The only code that reads or writes `restaurant_ordering_links`,
 * `restaurant_order_referrals` and `restaurant_orders` (P98a · `RST-3`).
 *
 * Raw, parameterised SQL (ADR-130 §7). A link is archived, never deleted, so a
 * referral that names it still reads; an order is unique per provider order,
 * and `insertOrder` answers whether **this** call wrote it — the redelivery
 * guard the service leans on.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { OrderEventStatus, OrderReferralSurface, OrderingMode } from '@jeiger/contracts';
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
}

const LINK_COLUMNS = 'id, business_id, provider, mode, external_ref, created_at';
const REFERRAL_COLUMNS = 'id, business_id, link_id, provider, mode, surface, created_at';
const ORDER_COLUMNS = `id, business_id, provider, provider_order_id, referral_id, subtotal_minor,
  currency, commission_minor, transaction_id, status`;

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
}
