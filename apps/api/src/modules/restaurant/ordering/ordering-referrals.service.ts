/**
 * A restaurant's Order taps and the orders reported from them, as lists
 * (TASK-339 · `MON-6`).
 *
 * Reads only, over rows `OrderingService` and a provider's statement already
 * wrote. Two audiences:
 *
 * - **the restaurant** reads its own taps and orders. An order shows what it
 *   was worth and where its claim stands (`reportedOrderStanding`), and **not
 *   the commission**: that is what the provider owes JEIGER, under JEIGER's
 *   terms with the provider, and no document gives it to the restaurant;
 * - **an administrator** reads every restaurant's, with the commission and the
 *   two stored states.
 *
 * Neither names anybody. A referral records a surface and never a person
 * (q887), so there is nothing to leave out.
 */

import { Injectable } from '@nestjs/common';
import {
  reportedOrderStanding,
  type AdminOrderingReferralList,
  type AdminReportedOrderList,
  type OrderingReferralItem,
  type OrderingReferralList,
  type ReportedOrderItem,
  type ReportedOrderList,
} from '@jeiger/contracts';

import { OrderingStore, type ListedOrderRow, type ListedReferralRow } from './ordering.store.js';

const referralItem = (row: ListedReferralRow): OrderingReferralItem => ({
  id: row.id,
  provider: row.provider,
  mode: row.mode,
  surface: row.surface,
  createdAt: row.createdAt.toISOString(),
  reported: row.reported,
});

const orderItem = (row: ListedOrderRow): ReportedOrderItem => ({
  id: row.id,
  provider: row.provider,
  providerOrderId: row.providerOrderId,
  mode: row.mode,
  surface: row.surface,
  subtotalMinor: row.subtotalMinor,
  currency: row.currency,
  standing: reportedOrderStanding(row.status, row.reconciliation),
  completedAt: row.completedAt.toISOString(),
  cancelledAt: row.cancelledAt === null ? null : row.cancelledAt.toISOString(),
});

@Injectable()
export class OrderingReferralsService {
  constructor(private readonly store: OrderingStore) {}

  async referralsOf(businessId: string, limit: number): Promise<OrderingReferralList> {
    const { items, total } = await this.store.referralPage(businessId, limit);
    return { items: items.map(referralItem), total };
  }

  async ordersOf(businessId: string, limit: number): Promise<ReportedOrderList> {
    const { items, total } = await this.store.orderPage(businessId, limit);
    return { items: items.map(orderItem), total };
  }

  async adminReferrals(
    businessId: string | null,
    limit: number,
  ): Promise<AdminOrderingReferralList> {
    const { items, total } = await this.store.referralPage(businessId, limit);
    return {
      items: items.map((row) => Object.assign(referralItem(row), { businessId: row.businessId })),
      total,
    };
  }

  async adminOrders(businessId: string | null, limit: number): Promise<AdminReportedOrderList> {
    const { items, total } = await this.store.orderPage(businessId, limit);
    return {
      items: items.map((row) =>
        Object.assign(orderItem(row), {
          businessId: row.businessId,
          referralId: row.referralId,
          commissionMinor: row.commissionMinor,
          status: row.status,
          reconciliation: row.reconciliation,
        }),
      ),
      total,
    };
  }
}
