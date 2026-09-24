/**
 * `AUTH-6` for ticket orders (P86b · `RSVP-4`).
 *
 * **Erasure detaches; it does not delete.** A ticket order is a financial
 * record, and `settlement_charges.payer_user_id` is the precedent: the row
 * stays, `buyer_user_id` goes to NULL, and the append-only transition log's
 * `actor_id` goes with it — which is the one UPDATE that log's trigger permits.
 * An organizer's `event_ticket_payouts.organizer_user_id` and the `created_by`
 * on tiers and codes are detached the same way.
 *
 * A **separate** registration from `RsvpRegistrations`, and deliberately so:
 * `DataRightsRegistry` takes one interface with both methods, so a module that
 * erases one of its tables and forgets another is the failure this exists to
 * prevent — and the ticket tables' rule is the opposite of the RSVP tables'
 * (those are deleted). Two names, two rules, and the sweep names both.
 *
 * Registered in `api-worker.module.ts` with the rest of `RsvpModule`; a module
 * absent from that composition root is a module whose rows survive an erasure,
 * silently.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { TicketStore, minorUnits } from './ticket.store.js';

/** One order, as its buyer receives it. No card, no fee schedule, no transaction id. */
export interface TicketOrderExport {
  readonly eventId: string;
  readonly status: string;
  readonly currency: string;
  readonly quantity: number;
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly serviceFeeMinor: number;
  readonly totalMinor: number;
  readonly refundedMinor: number;
  readonly promoCode: string | null;
  readonly paidAt: string | null;
  readonly createdAt: string;
}

@Injectable()
export class TicketDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: TicketStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'ticket_orders',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const detached = await this.store.detach(userId);
    return {
      removed: {},
      retained: {
        event_ticket_orders: detached.orders,
        event_ticket_payouts: detached.payouts,
      },
    };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const rows = await this.store.ordersForBuyer(userId, 1_000);
    const orders: TicketOrderExport[] = rows.map((row) => ({
      eventId: row.eventId,
      status: row.status,
      currency: row.currency,
      quantity: row.quantity,
      subtotalMinor: minorUnits(row.subtotalMinor),
      discountMinor: minorUnits(row.discountMinor),
      serviceFeeMinor: minorUnits(row.serviceFeeMinor),
      totalMinor: minorUnits(row.totalMinor),
      refundedMinor: minorUnits(row.refundedMinor),
      promoCode: row.promoCode,
      paidAt: row.paidAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    }));
    return { ticketOrders: orders };
  }
}
