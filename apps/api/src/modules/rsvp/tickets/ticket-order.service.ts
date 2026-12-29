/* oxlint-disable no-await-in-loop -- a sweep settles one order at a time on
   purpose: each takes the event's advisory lock, and running a batch in
   parallel would make them queue behind each other with the connections held
   rather than released between. */
/**
 * What happens to an order after the card screen — `RSVP-4` (P86b; ADR-104).
 *
 * ## Lock → re-read → ask the table → write → commit → act
 *
 * The rule P76 and P77 are built on, and every method here follows it: the
 * event's advisory lock (because a settled order writes an `rsvps` row and that
 * moves a headcount), then the order `FOR UPDATE`, then
 * `canTransitionTicketOrder`, then the write **and** its append-only transition
 * row in the same manager, then commit — and only then the notification, the
 * domain event and anything else that needs a connection (the P60 rule).
 *
 * ## Settling is idempotent, and it is a read of the ledger
 *
 * {@link settle} asks `LEDGER.findById` what happened to the charge and applies
 * it. The status guard under the row lock is the idempotency: a redelivered
 * `ticket.payment.updated`, the `ticket-order-settle` job and the buyer's own
 * read of their order all call it, and the second one through does nothing.
 *
 * That is why the announcement from `commerce` is allowed to be best-effort: it
 * makes the common case instant, and the job makes it certain.
 *
 * ## A place somebody paid for is a place they have
 *
 * The capacity check is at **checkout**, where the hold is taken. When a
 * payment settles, the places are given whatever the headcount now says — an
 * order whose hold lapsed while Stripe was deciding takes the event one over
 * rather than leaving somebody who paid without a seat. It is logged, because
 * an organizer should be able to find out. (PRD §12 q650.)
 *
 * ## The party is recomputed, never incremented
 *
 * `rsvps.guests` is set to *every* settled ticket this buyer holds on the event
 * minus one, on every transition — so a second order, a refund and a
 * redelivered event all converge (the P64 rule). `rsvp.max_guests_per_rsvp` does
 * not apply: it bounds plus-ones an organizer allows, not a party somebody paid
 * for (PRD §12 q647).
 */

import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import {
  canTransitionTicketOrder,
  ticketPartySize,
  type TicketOrderStatus,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import { LEDGER, type LedgerPort } from '../../commerce/ledger/ledger.port.js';
import {
  TICKET_BILLING,
  TicketBillingRejectedError,
  type TicketBillingPort,
} from '../../commerce/tickets/ticket-billing.port.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import {
  PAYEE_RECOVERIES,
  type PayeeRecoveriesPort,
} from '../../commerce/recoveries/payee-recoveries.port.js';
import { RsvpNotifier } from '../notifications/rsvp-notifier.service.js';
import { RsvpRejectedError } from '../rsvp-errors.js';
import { RsvpEvents, type TicketOrderChange } from '../rsvp.events.js';
import { RsvpStore } from '../rsvp.store.js';
import { MeetupGuestService } from '../meetup/meetup-guest.service.js';
import type { TicketOrderRow } from './ticket.entity.js';
import { TicketStore, minorUnits } from './ticket.store.js';
import { TicketTimers } from './ticket-timers.service.js';

/** What a committed transition left to do once the transaction has ended. */
interface Settled {
  readonly order: TicketOrderRow;
  readonly to: TicketOrderStatus;
  readonly change: TicketOrderChange;
  readonly actorId: string | null;
  readonly refundedMinor?: number;
}

/** Who refunds an order: a host or an administrator by hand, or (TASK-264) the platform. */
export type TicketRefundActor = {
  readonly type: 'organizer' | 'admin' | 'user' | 'system';
  readonly id: string;
};

@Injectable()
export class TicketOrderService implements OnModuleInit {
  private readonly logger = new Logger(TicketOrderService.name);

  constructor(
    private readonly store: TicketStore,
    private readonly rsvps: RsvpStore,
    private readonly timers: TicketTimers,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    private readonly config: ConfigStore,
    private readonly notifier: RsvpNotifier,
    private readonly rsvpEvents: RsvpEvents,
    @Inject(TICKET_BILLING) private readonly billing: TicketBillingPort,
    // TASK-258c: a paid Meetup's buyer lands on its guest list. Optional so a
    // hand-built order service (the unit suites) keeps the `rsvps` path.
    @Optional() private readonly meetupGuests?: MeetupGuestService,
    // TASK-340. Optional and last, so a hand-built service recovers nothing and needs no stub.
    @Optional() @Inject(PAYEE_RECOVERIES) private readonly recoveries?: PayeeRecoveriesPort,
  ) {}

  onModuleInit(): void {
    // TASK-264 (q1486): a guest who leaves a paid Meetup gets their money back.
    this.meetupGuests?.onPaidPlaceLeft(async (eventId, userId) => {
      await this.refundBuyer(eventId, userId, { type: 'user', id: userId }, 'left the guest list');
    });
  }

  /**
   * TASK-264 (q1486): refund every paid order one buyer holds on one event —
   * a Meetup guest who answered Can't go or whom the hosts declined. Returns
   * how many were refunded; an order another writer moved first is skipped.
   */
  async refundBuyer(
    eventId: string,
    userId: string,
    actor: TicketRefundActor,
    reason: string,
    now: Date = new Date(),
  ): Promise<number> {
    const orders = await this.store.paidOrdersFor(eventId, userId);
    let refunded = 0;
    for (const order of orders) {
      // oxlint-disable-next-line no-await-in-loop -- one Stripe refund at a time, in order
      await this.refundOrder(order, actor, reason, now);
      refunded += 1;
    }
    return refunded;
  }

  /** TASK-264 (q1486): a cancelled Meetup refunds every paid order on it. */
  async refundEvent(eventId: string, actorId: string, now: Date = new Date()): Promise<number> {
    const orders = await this.store.paidOrdersFor(eventId);
    let refunded = 0;
    const failures: string[] = [];
    for (const order of orders) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one Stripe refund at a time, in order
        await this.refundOrder(order, { type: 'system', id: actorId }, 'event cancelled', now);
        refunded += 1;
      } catch (error) {
        failures.push(`${order.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (failures.length > 0) {
      throw new Error(
        `could not refund ${failures.length} order(s) of ${eventId}: ${failures.join('; ')}`,
      );
    }
    return refunded;
  }

  /**
   * Bring an order into line with what the ledger says about its charge.
   *
   * The one entry point for a payment outcome, whichever door it came through.
   * Returns whether anything moved, so a caller can log a redelivery.
   */
  async settle(orderId: string, now: Date = new Date()): Promise<boolean> {
    const order = await this.store.findOrder(orderId);
    if (order === null || order.status !== 'pending') return false;
    if (order.transactionId === null) return false;

    const charge = await this.ledger.findById(order.transactionId).catch(() => null);
    if (charge === null) return false;

    if (charge.status === 'succeeded') return this.markPaid(orderId, now);
    if (charge.status === 'failed' || charge.status === 'cancelled') {
      return this.close(
        orderId,
        'cancelled',
        'cancelled',
        'system',
        null,
        `payment_${charge.status}`,
        now,
      );
    }
    // `pending` or `requires_action`: still in flight. The hold's own lapse is
    // what closes it if the buyer never finishes.
    return false;
  }

  /** The money arrived. Give the places, count the code, open the payout. */
  async markPaid(orderId: string, now: Date = new Date()): Promise<boolean> {
    const settled = await this.store.transaction(async (manager) => {
      const peek = await this.store.findOrder(orderId, manager);
      if (peek === null) return null;
      await this.rsvps.lockEvent(peek.eventId, manager);

      const order = await this.store.findOrderForUpdate(manager, orderId);
      if (order === null || !canTransitionTicketOrder(order.status, 'paid')) return null;

      await this.store.transitionOrder(
        manager,
        order,
        'paid',
        'provider',
        null,
        'payment_succeeded',
        {
          paidAt: now,
          holdExpiresAt: null,
        },
      );
      await this.syncRsvp(manager, order, now);
      if (order.promoCodeId !== null) await this.store.recountPromo(order.promoCodeId, manager);
      await this.openPayout(manager, order, now);
      return { order, to: 'paid' as const, change: 'paid' as const, actorId: null };
    });
    if (settled === null) return false;
    await this.announce(settled, now);
    return true;
  }

  /**
   * A checkout that never became a payment. Called by the checkout itself when
   * the ledger or Stripe throws, and by the sweep when a hold lapses.
   *
   * It takes no event lock and touches no `rsvps` row, because a pending order
   * never wrote one — its places were held by `hold_expires_at` alone, and that
   * has already stopped counting.
   */
  async abandon(orderId: string, reason: string, now: Date = new Date()): Promise<boolean> {
    return this.close(orderId, 'cancelled', 'cancelled', 'system', null, reason, now);
  }

  /** The `charge.dispute.created` path: hold the order and block the payout. */
  async disputeOpened(orderId: string, now: Date = new Date()): Promise<boolean> {
    return this.move(orderId, 'disputed', 'disputed', 'provider', null, 'dispute_opened', now);
  }

  /** A won dispute leaves the charge standing; a lost one is money gone. */
  async disputeClosed(orderId: string, won: boolean, now: Date = new Date()): Promise<boolean> {
    return won
      ? this.move(orderId, 'paid', 'paid', 'provider', null, 'dispute_won', now)
      : this.move(orderId, 'charged_back', 'charged_back', 'provider', null, 'dispute_lost', now);
  }

  /**
   * An organizer or an administrator gives the money back.
   *
   * **Stripe is asked first**, through `TICKET_BILLING` (`RefundService`), and
   * the `refund` row records what it answered — P86b recorded a `pending`
   * reversal that nothing ever sent to Stripe, so the order said `refunded`
   * while the buyer kept being charged (PRD §12 q1033). The transition comes
   * after, because the refund is the thing that can fail: a row that says
   * `refunded` with no refund behind it is worse than one that says `paid` and
   * has a refund the console can see.
   * The service fee goes back with it when `ticket.service_fee_refundable` says
   * so — which it does by default, because a platform that kept its cut of a
   * refunded ticket would be taking money for a thing that did not happen.
   *
   * An organizer must be an editor of the event, checked here rather than in
   * the controller: the route's own 404 and the write's are then one decision,
   * and it costs a `roleOf` instead of the whole sales page.
   */
  async refund(
    eventId: string,
    orderId: string,
    actor: { readonly type: 'organizer' | 'admin'; readonly id: string },
    reason: string,
    now: Date = new Date(),
  ): Promise<TicketOrderRow> {
    /*
     * **Scoped to its event, and the 404 comes first** (the P46 rule): an order
     * id belonging to an event this account does not run must not be
     * distinguishable from one that is not there.
     */
    const order = await this.store.findOrder(orderId);
    if (order === null || order.eventId !== eventId) {
      throw new RsvpRejectedError('order_not_found', 'No such order.');
    }
    if (actor.type === 'organizer' && (await this.events.roleOf(actor.id, eventId)) !== 'editor') {
      throw new RsvpRejectedError('order_not_found', 'No such order.');
    }
    return this.refundOrder(order, actor, reason, now);
  }

  /** The refund itself, once the caller may make it: Stripe first, then the row. */
  private async refundOrder(
    order: TicketOrderRow,
    actor: TicketRefundActor,
    reason: string,
    now: Date,
  ): Promise<TicketOrderRow> {
    const orderId = order.id;
    if (!canTransitionTicketOrder(order.status, 'refunded') || order.transactionId === null) {
      throw new RsvpRejectedError('order_not_refundable', 'That order cannot be refunded.', {
        status: order.status,
      });
    }

    const refundFee = await this.config.get(
      'ticket.service_fee_refundable',
      order.region === null ? {} : { region: order.region },
    );
    const amount =
      minorUnits(order.totalMinor) - (refundFee ? 0 : minorUnits(order.serviceFeeMinor));
    const already = minorUnits(order.refundedMinor);
    const refundable = Math.max(0, amount - already);
    if (refundable <= 0) {
      throw new RsvpRejectedError('order_not_refundable', 'There is nothing left to refund.');
    }

    let refunded;
    try {
      refunded = await this.billing.refund({
        transactionId: order.transactionId,
        amount: refundable,
        actorId: actor.id,
        surface:
          actor.type === 'admin' ? 'admin' : actor.type === 'organizer' ? 'dashboard' : 'event',
        orderId: order.id,
      });
    } catch (error) {
      if (error instanceof TicketBillingRejectedError) {
        throw error.reason === 'not_configured'
          ? new RsvpRejectedError('payments_unavailable', 'This deployment cannot issue refunds.')
          : new RsvpRejectedError('order_not_refundable', error.message);
      }
      throw error;
    }

    /*
     * TASK-340 · a refund after the organizer was paid. An order's refund is
     * always everything left of its face value, so the organizer is owed nothing
     * for it any more: what the event's payout sent them for this order is taken
     * back (the transfer reversed, or held back from their later payouts). Opens
     * nothing when the event has not been paid out; never throws.
     */
    await this.recoveries?.chargeReturned(order.transactionId);

    const settled = await this.store.transaction(async (manager) => {
      await this.rsvps.lockEvent(order.eventId, manager);
      const locked = await this.store.findOrderForUpdate(manager, orderId);
      if (locked === null || !canTransitionTicketOrder(locked.status, 'refunded')) return null;
      await this.store.transitionOrder(manager, locked, 'refunded', actor.type, actor.id, reason, {
        refundedMinor: String(minorUnits(locked.refundedMinor) + refunded.amount),
        refundTransactionId: refunded.refundTransactionId,
      });
      await this.syncRsvp(manager, locked, now);
      if (locked.promoCodeId !== null) await this.store.recountPromo(locked.promoCodeId, manager);
      return {
        order: locked,
        to: 'refunded' as const,
        change: 'refunded' as const,
        actorId: actor.id,
        refundedMinor: refunded.amount,
      };
    });
    if (settled === null) {
      // The money has gone back by now, so this is not a refusal: another
      // writer moved the order first (a dispute, a second refund). The `refund`
      // row is in the ledger for the console to find.
      this.logger.warn(
        `Ticket order ${orderId} was refunded ${refunded.amount} through Stripe (${refunded.refundTransactionId}) but had already left a refundable state.`,
      );
      const after = await this.store.findOrder(orderId);
      return after ?? order;
    }
    await this.announce(settled, now);
    const after = await this.store.findOrder(orderId);
    return after ?? order;
  }

  /**
   * Pending orders whose hold has passed. Bookkeeping: the places stopped being
   * held the instant the deadline went by, whatever this row still says.
   */
  async sweepHolds(now: Date, limit: number): Promise<number> {
    const lapsed = await this.store.lapsedHolds(now, limit);
    let closed = 0;
    for (const order of lapsed) {
      // A hold can lapse while Stripe is still deciding, so ask the ledger
      // before cancelling: money that arrived must not close as abandoned.
      if (await this.settle(order.id, now)) {
        closed += 1;
        continue;
      }
      if (await this.abandon(order.id, 'hold_lapsed', now)) closed += 1;
    }
    return closed;
  }

  /*
   * ---------------------------------------------------------------- shared
   */

  private async move(
    orderId: string,
    to: TicketOrderStatus,
    change: TicketOrderChange,
    actorType: 'provider' | 'system',
    actorId: string | null,
    reason: string,
    now: Date,
  ): Promise<boolean> {
    const settled = await this.store.transaction(async (manager) => {
      const peek = await this.store.findOrder(orderId, manager);
      if (peek === null) return null;
      await this.rsvps.lockEvent(peek.eventId, manager);
      const order = await this.store.findOrderForUpdate(manager, orderId);
      if (order === null || !canTransitionTicketOrder(order.status, to)) return null;
      await this.store.transitionOrder(manager, order, to, actorType, actorId, reason);
      await this.syncRsvp(manager, { ...order, status: to }, now);
      if (order.promoCodeId !== null) await this.store.recountPromo(order.promoCodeId, manager);
      return { order, to, change, actorId };
    });
    if (settled === null) return false;
    await this.announce(settled, now);
    return true;
  }

  private async close(
    orderId: string,
    to: TicketOrderStatus,
    change: TicketOrderChange,
    actorType: 'provider' | 'system',
    actorId: string | null,
    reason: string,
    now: Date,
  ): Promise<boolean> {
    const settled = await this.store.transaction(async (manager) => {
      const order = await this.store.findOrderForUpdate(manager, orderId);
      if (order === null || !canTransitionTicketOrder(order.status, to)) return null;
      await this.store.transitionOrder(manager, order, to, actorType, actorId, reason, {
        holdExpiresAt: null,
      });
      return { order, to, change, actorId };
    });
    if (settled === null) return false;
    await this.announce(settled, now);
    return true;
  }

  /**
   * Bring the buyer's `rsvps` row into line with the tickets they hold.
   *
   * Recomputed from the orders, never incremented. Zero settled tickets means
   * they are not coming: an existing row goes to `not_going` rather than being
   * deleted, which is the module's rule everywhere (a row that stays is what
   * makes "first time here" and "cannot put themselves back" answerable).
   */
  private async syncRsvp(manager: EntityManager, order: TicketOrderRow, now: Date): Promise<void> {
    const userId = order.buyerUserId;
    if (userId === null) return;
    const tickets = await this.store.settledTicketsFor(order.eventId, userId, manager);
    const party = ticketPartySize(tickets);
    // TASK-258c (q1486): a Meetup keeps its people on its guest list, not in `rsvps`.
    if (
      this.meetupGuests !== undefined &&
      (await this.meetupGuests.placeTicketHolder(manager, order.eventId, userId, party, now))
    ) {
      return;
    }
    const existing = await this.rsvps.find(order.eventId, userId, manager);

    if (party === 0) {
      if (existing === undefined || existing.status === 'removed') return;
      await this.rsvps.update(
        existing.id,
        { status: 'not_going', guests: 0, respondedAt: now },
        manager,
      );
      return;
    }

    /*
     * `removed` is terminal for the attendee (ADR-056): an organizer took them
     * off, and a ticket does not undo that. The money is still theirs to have
     * refunded, so this is a log line rather than a refusal.
     */
    if (existing?.status === 'removed') {
      this.logger.warn(
        `ticket order ${order.id} settled for a removed attendee on event ${order.eventId}`,
      );
      return;
    }

    if (existing === undefined) {
      await this.rsvps.insert(
        {
          eventId: order.eventId,
          groupId: null,
          userId,
          status: 'going',
          guests: party - 1,
          answers: [],
          respondedAt: now,
          firstGoingAt: now,
          addedBy: null,
          removedBy: null,
        },
        manager,
      );
      return;
    }
    await this.rsvps.update(
      existing.id,
      {
        status: 'going',
        guests: party - 1,
        respondedAt: now,
        ...(existing.firstGoingAt === null ? { firstGoingAt: now } : {}),
      },
      manager,
    );
  }

  /** Open the event's payout row on the first settled order. Never moves an existing one. */
  private async openPayout(
    manager: EntityManager,
    order: TicketOrderRow,
    now: Date,
  ): Promise<void> {
    const facts = await this.events.factsFor(order.eventId);
    const delayHours = await this.config.get(
      'ticket.payout_delay_hours',
      order.region === null ? {} : { region: order.region },
    );
    const ends =
      facts?.startsAt === undefined || facts?.startsAt === null
        ? now
        : new Date(facts.startsAt.getTime() + (facts.durationMin ?? 0) * 60_000);
    await this.store.openPayout(manager, {
      eventId: order.eventId,
      organizerUserId: facts?.organizerUserId ?? null,
      currency: order.currency,
      payoutDueAt: new Date(ends.getTime() + delayHours * 3_600_000),
    });
  }

  /** Everything that needs a connection, after the transaction has committed. */
  private async announce(settled: Settled, now: Date): Promise<void> {
    const facts = await this.events.factsFor(settled.order.eventId);
    await this.rsvpEvents.ticketOrderUpdated({
      orderId: settled.order.id,
      eventId: settled.order.eventId,
      userId: settled.order.buyerUserId,
      status: settled.to,
      change: settled.change,
      quantity: settled.order.quantity,
      actorId: settled.actorId,
    });

    if (settled.order.buyerUserId === null || facts === undefined) return;
    if (settled.change === 'paid') {
      await this.notifier.ticketPurchased(facts, settled.order);
      // The instant the row says, not this one: a job keyed on anything else
      // cannot be superseded by a reschedule (the P82a rule).
      const payout = await this.store.findPayout(settled.order.eventId);
      if (payout !== null && payout.status === 'none') {
        await this.timers.schedulePayout(settled.order.eventId, payout.payoutDueAt, now);
      }
      return;
    }
    if (settled.change === 'refunded') {
      await this.notifier.ticketRefunded(facts, settled.order, settled.refundedMinor ?? 0);
    }
  }
}
