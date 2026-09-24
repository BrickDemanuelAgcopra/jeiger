/* oxlint-disable no-await-in-loop -- the label lookup asks one event at a time
   on purpose: a page carries at most fifty rows over a handful of events, and
   `EVENT_RSVPS` has no batch read to widen it to. */
/**
 * What each surface reads — `RSVP-4` (P86b; feature map §14 row 5, §28 row 4,
 * §40; ADR-104).
 *
 * | Read | Who |
 * |---|---|
 * | {@link mine} | the buyer's ticket wallet (`GET /me/tickets`) |
 * | {@link myOrder} | one order, and the only read that settles a payment on the way |
 * | {@link salesFor} | the organizer's Money page, ticket half |
 * | {@link forAdmin} | §40 RSVPs & Attendance ▸ Tickets |
 *
 * **Dues and donations are not here.** §28 row 4's Money page names four
 * things; cost-share settlements are P77's read and dues and fundraising are
 * P103's, and each owner answers its own figures. A read model that summed
 * somebody else's money would be a second place their arithmetic lived.
 *
 * **A figure nobody has measured is `null`, never `0`** (the P85d/P85e rule):
 * an event with no payout row has `payoutMinor: null`, not a zero that reads as
 * "we paid you nothing".
 *
 * A name comes from `PROFILE_NAMES`; an address never leaves this module, and
 * the admin list carries an account id rather than a name at all.
 */

import { Inject, Injectable } from '@nestjs/common';
import { COLLECTED_TICKET_ORDER_STATUSES } from '@jeiger/contracts';
import type {
  AdminTicketOrder,
  AdminTicketOrderList,
  TicketOrder,
  TicketOrderStatus,
  TicketSalesSummary,
} from '@jeiger/contracts';

import {
  EVENT_RSVPS,
  type EventRsvpFacts,
  type EventRsvpsPort,
} from '../../event/rsvps/event-rsvps.port.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { RsvpRejectedError, rsvpNotFound } from '../rsvp-errors.js';
import type { RsvpActor } from '../rsvp.types.js';
import { toAdminOrder, toOrderView, toSalesRow } from './ticket-views.mapper.js';
import { TicketOrderService } from './ticket-order.service.js';
import { TicketPayoutService } from './ticket-payout.service.js';
import { TicketStore, minorUnits } from './ticket.store.js';

/** One page of the admin list. */
export const ADMIN_TICKET_PAGE = 50;

@Injectable()
export class TicketViewsService {
  constructor(
    private readonly store: TicketStore,
    private readonly orders: TicketOrderService,
    private readonly payouts: TicketPayoutService,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  /** Every order this account has placed, newest first. */
  async mine(userId: string): Promise<TicketOrder[]> {
    const rows = await this.store.ordersForBuyer(userId);
    const lines = await this.store.linesOfMany(rows.map((row) => row.id));
    const facts = await this.factsOf(rows.map((row) => row.eventId));
    return rows.map((row) =>
      toOrderView(
        row,
        lines.filter((line) => line.orderId === row.id),
        facts.get(row.eventId) ?? { title: null, startsAt: null },
      ),
    );
  }

  /**
   * One order, and **the read that settles it**.
   *
   * The buyer's own page is the surface most likely to be looking at an order
   * the instant Stripe finishes with it, so it asks the ledger before it
   * answers — the P81a rule about a hold that lapses by being read, applied to
   * a payment that arrives by being read. It costs one query on a settled
   * order, because `settle` returns at the status guard.
   */
  async myOrder(userId: string, orderId: string, now: Date = new Date()): Promise<TicketOrder> {
    const first = await this.store.findOrder(orderId);
    if (first === null || first.buyerUserId !== userId) {
      throw new RsvpRejectedError('order_not_found', 'No such order.');
    }
    if (first.status === 'pending') await this.orders.settle(orderId, now);

    const row = (await this.store.findOrder(orderId)) ?? first;
    const lines = await this.store.linesOf(orderId);
    const facts = await this.events.factsFor(row.eventId);
    return toOrderView(row, lines, {
      title: facts?.title ?? null,
      startsAt: facts?.startsAt ?? null,
    });
  }

  /**
   * The organizer's ticket figures for one event.
   *
   * Recomputed from the orders on every read rather than kept in a counter: the
   * numbers are small, and a figure derived from rows is recomputed, never
   * incremented (the P64 rule).
   */
  async salesFor(actor: RsvpActor, eventId: string): Promise<TicketSalesSummary> {
    const facts = await this.loadManaged(actor.userId, eventId);
    const [rows, payout, blocked] = await Promise.all([
      this.store.ordersFor(eventId),
      this.store.findPayout(eventId),
      this.payouts.blockedReason(eventId),
    ]);

    const names = await this.names
      .displayNamesOf([
        ...new Set(rows.flatMap((row) => (row.buyerUserId === null ? [] : [row.buyerUserId]))),
      ])
      .catch(() => new Map<string, string>());

    let ticketsSold = 0;
    let grossMinor = 0;
    let serviceFeeMinor = 0;
    let refundedMinor = 0;
    let pendingOrders = 0;
    let disputedOrders = 0;
    for (const row of rows) {
      if (row.status === 'pending') pendingOrders += 1;
      if (row.status === 'disputed') disputedOrders += 1;
      // What went back, whatever state the order ended in.
      refundedMinor += minorUnits(row.refundedMinor);
      /*
       * `grossMinor` is what is still collected, so a refunded order simply is
       * not in it — the refund is **not** subtracted again at the end, which is
       * what would make one refund read as two.
       */
      if (!COLLECTED_TICKET_ORDER_STATUSES.includes(row.status)) continue;
      ticketsSold += row.quantity;
      grossMinor +=
        minorUnits(row.subtotalMinor) -
        minorUnits(row.discountMinor) -
        minorUnits(row.refundedMinor);
      serviceFeeMinor += minorUnits(row.serviceFeeMinor);
    }

    return {
      eventId,
      currency: facts.currency,
      ticketsSold,
      grossMinor: Math.max(0, grossMinor),
      serviceFeeMinor,
      refundedMinor,
      pendingOrders,
      disputedOrders,
      payoutStatus: payout?.status ?? 'none',
      // Null until a transfer has actually been recorded: "we have not paid you
      // yet" and "we paid you nothing" are different facts.
      payoutMinor:
        payout === null || payout.transactionId === null ? null : minorUnits(payout.amountMinor),
      payoutDueAt: payout?.payoutDueAt.toISOString() ?? null,
      paidOutAt: payout?.paidOutAt?.toISOString() ?? null,
      payoutBlockedReason: blocked,
      rows: rows.map((row) =>
        toSalesRow(row, row.buyerUserId === null ? null : (names.get(row.buyerUserId) ?? null)),
      ),
    };
  }

  /** §40's list. Read-only: every decision on these rows belongs to an owner with a lock. */
  async forAdmin(filter: {
    readonly eventId?: string;
    readonly buyerUserId?: string;
    readonly statuses?: readonly TicketOrderStatus[];
    readonly page: number;
  }): Promise<AdminTicketOrderList> {
    const { items, total } = await this.store.adminList({
      ...(filter.eventId === undefined ? {} : { eventId: filter.eventId }),
      ...(filter.buyerUserId === undefined ? {} : { buyerUserId: filter.buyerUserId }),
      ...(filter.statuses === undefined ? {} : { statuses: filter.statuses }),
      limit: ADMIN_TICKET_PAGE,
      offset: Math.max(0, filter.page - 1) * ADMIN_TICKET_PAGE,
    });
    const facts = await this.factsOf(items.map((row) => row.eventId));
    const rows: AdminTicketOrder[] = items.map((row) =>
      toAdminOrder(row, facts.get(row.eventId)?.title ?? null),
    );
    return { items: rows, total };
  }

  /*
   * ---------------------------------------------------------------- shared
   */

  /** Titles and starts, best-effort: a port that fails loses the label and keeps the row. */
  private async factsOf(
    eventIds: readonly string[],
  ): Promise<Map<string, { title: string | null; startsAt: Date | null }>> {
    const out = new Map<string, { title: string | null; startsAt: Date | null }>();
    for (const eventId of new Set(eventIds)) {
      const facts = await this.events.factsFor(eventId).catch(() => undefined);
      out.set(eventId, { title: facts?.title ?? null, startsAt: facts?.startsAt ?? null });
    }
    return out;
  }

  private async loadManaged(userId: string, eventId: string): Promise<EventRsvpFacts> {
    if ((await this.events.roleOf(userId, eventId)) !== 'editor') throw rsvpNotFound();
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined) throw rsvpNotFound();
    return facts;
  }
}
