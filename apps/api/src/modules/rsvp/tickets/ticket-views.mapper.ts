/**
 * Rows to wire shapes — one place, because five surfaces read them and a
 * `.strict()` schema nothing parses with has already drifted (the P51 rule,
 * sighted five times since).
 *
 * Money leaves as an integer of minor units and instants as ISO strings, the
 * convention every other money view on the platform uses.
 */

import type {
  TicketOrder,
  TicketOrderLine,
  TicketPromo,
  TicketSalesRow,
  TicketTier,
  AdminTicketOrder,
} from '@jeiger/contracts';

import type {
  TicketOrderLineRow,
  TicketOrderRow,
  TicketPromoRow,
  TicketTierRow,
} from './ticket.entity.js';
import { minorUnits } from './ticket.store.js';

export function toTierView(row: TicketTierRow, sold: number): TicketTier {
  const quantity = row.quantity;
  return {
    id: row.id,
    eventId: row.eventId,
    name: row.name,
    description: row.description,
    currency: row.currency,
    priceMinor: minorUnits(row.priceMinor),
    earlyBirdPriceMinor:
      row.earlyBirdPriceMinor === null ? null : minorUnits(row.earlyBirdPriceMinor),
    earlyBirdUntil: row.earlyBirdUntil?.toISOString() ?? null,
    quantity,
    maxPerOrder: row.maxPerOrder,
    salesStartAt: row.salesStartAt?.toISOString() ?? null,
    salesEndAt: row.salesEndAt?.toISOString() ?? null,
    position: row.position,
    status: row.status,
    soldCount: sold,
    remaining: quantity === null ? null : Math.max(0, quantity - sold),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toPromoView(row: TicketPromoRow): TicketPromo {
  return {
    id: row.id,
    eventId: row.eventId,
    code: row.code,
    kind: row.kind,
    value: row.value,
    maxRedemptions: row.maxRedemptions,
    maxPerUser: row.maxPerUser,
    redeemedCount: row.redeemedCount,
    startsAt: row.startsAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    tierIds: row.tierIds,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toOrderLineView(row: TicketOrderLineRow): TicketOrderLine {
  return {
    tierId: row.tierId,
    tierName: row.tierName,
    quantity: row.quantity,
    unitPriceMinor: minorUnits(row.unitPriceMinor),
    earlyBird: row.earlyBird,
    lineMinor: minorUnits(row.lineMinor),
  };
}

export function toOrderView(
  row: TicketOrderRow,
  lines: readonly TicketOrderLineRow[],
  event: { readonly title: string | null; readonly startsAt: Date | null },
): TicketOrder {
  return {
    id: row.id,
    eventId: row.eventId,
    eventTitle: event.title,
    eventStartsAt: event.startsAt?.toISOString() ?? null,
    status: row.status,
    currency: row.currency,
    lines: lines.map(toOrderLineView),
    quantity: row.quantity,
    subtotalMinor: minorUnits(row.subtotalMinor),
    discountMinor: minorUnits(row.discountMinor),
    serviceFeeMinor: minorUnits(row.serviceFeeMinor),
    totalMinor: minorUnits(row.totalMinor),
    refundedMinor: minorUnits(row.refundedMinor),
    promoCode: row.promoCode,
    feeExempt: row.feeExempt,
    holdExpiresAt: row.holdExpiresAt?.toISOString() ?? null,
    paidAt: row.paidAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The organizer's sales line. A name, never an address. */
export function toSalesRow(row: TicketOrderRow, buyerName: string | null): TicketSalesRow {
  return {
    orderId: row.id,
    buyerName,
    status: row.status,
    quantity: row.quantity,
    subtotalMinor: minorUnits(row.subtotalMinor),
    discountMinor: minorUnits(row.discountMinor),
    refundedMinor: minorUnits(row.refundedMinor),
    promoCode: row.promoCode,
    paidAt: row.paidAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** §40's list. An account id, which an operator can look up, and no name at all. */
export function toAdminOrder(row: TicketOrderRow, eventTitle: string | null): AdminTicketOrder {
  return {
    id: row.id,
    eventId: row.eventId,
    eventTitle,
    buyerUserId: row.buyerUserId,
    status: row.status,
    currency: row.currency,
    quantity: row.quantity,
    subtotalMinor: minorUnits(row.subtotalMinor),
    discountMinor: minorUnits(row.discountMinor),
    serviceFeeMinor: minorUnits(row.serviceFeeMinor),
    totalMinor: minorUnits(row.totalMinor),
    refundedMinor: minorUnits(row.refundedMinor),
    promoCode: row.promoCode,
    transactionId: row.transactionId,
    paidAt: row.paidAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
