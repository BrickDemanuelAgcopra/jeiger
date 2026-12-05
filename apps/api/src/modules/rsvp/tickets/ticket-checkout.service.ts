/**
 * Buying tickets — `RSVP-4` (P86b; feature map §14 row 5; ADR-104).
 *
 * ## The order a refusal is reported
 *
 * 1. **The event is one this person may see** — a 404 otherwise, so an id
 *    cannot be used to find a private event.
 * 2. **The `event_ticketing` flag**, in the buyer's own context. The flag gates
 *    `event.ticketing`, which is the *organizer's* capability to sell; a buyer
 *    holds no capability of their own, so the service asks the flag directly.
 *    That is what makes switching ticketing off in one country stop sales
 *    there rather than only stop organizers creating tiers.
 * 3. **Payments are not frozen for this account** (`RESTRICTIONS`, which fails
 *    closed) and **Stripe is configured here**.
 * 4. **The event says it is paid**, its kind takes RSVPs, and its RSVP window is
 *    open — a ticket *is* an RSVP, so it lives inside the same window.
 * 5. **The lines**: each tier exists, is on sale now, and the quantities are
 *    within the tier's `maxPerOrder` and `ticket.max_tickets_per_order`.
 * 6. **The organizer can be paid** — P76's rule, asked again here because a
 *    tier that went on sale while an account was live can outlive it.
 * 7. **Under the event lock**: the tiers really have the tickets left, and the
 *    event really has the places. Both are sums across rows, so both are read
 *    under `RsvpStore.lockEvent` — the lock RSVPs and the waitlist already
 *    take, because they are three books over one room.
 *
 * ## The money, in the order P76 fixed
 *
 * Quote → domain row under the lock → **a `pending` ledger row** → the
 * PaymentIntent → cite the intent. A row written before the provider is a row
 * the webhook can find; the other order leaves money taken that nothing
 * accounts for. If the ledger throws, the order is abandoned rather than left
 * waiting for a webhook that can never arrive.
 *
 * ## No customer, and no saved card
 *
 * The intent carries no Stripe customer. Attaching one means reading
 * `billing_profiles`, which is `modules/commerce`'s table — and the two reasons
 * to attach a customer are charging later off-session and saving a card, and
 * ticketing does neither: somebody choosing tickets is on-session by
 * definition. A buyer therefore enters a card each time. (PRD §12 q649 records
 * what saving one would need.)
 *
 * ## The terms are fixed when the order opens
 *
 * The unit prices, the discount, the fee and the `fee_schedule` row that
 * decided it are written on the order and its lines. A later edit to a tier or
 * to `fee_schedule` cannot move money already owed — P76's and P77's rule, and
 * the reason `updateTier` refuses to reprice a tier that has sold.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  eventTypeTakesRsvps,
  quoteTicketOrder,
  ticketPriceAt,
  tierIsOnSale,
  evaluateTicketPromo,
  type TicketCheckoutResult,
  type TicketOrderInput,
  type TicketPromoRejection,
  type TicketQuote,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  PAYOUT_ACCOUNTS,
  type PayoutAccountsPort,
} from '../../commerce/connect/payout-accounts.port.js';
import { LEDGER, type LedgerPort } from '../../commerce/ledger/ledger.port.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../../commerce/stripe/stripe.gateway.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import {
  EVENT_RSVPS,
  type EventRsvpFacts,
  type EventRsvpsPort,
} from '../../event/rsvps/event-rsvps.port.js';
import {
  FEE_ENGINE,
  FeeCurrencyMismatchError,
  type FeeEnginePort,
} from '../../monetization/fees/fee.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import { RESTRICTIONS, type RestrictionsPort } from '../../trust/enforcement/restriction.port.js';
import { RsvpRejectedError, rsvpNotFound } from '../rsvp-errors.js';
import { RsvpEvents } from '../rsvp.events.js';
import { RsvpStore } from '../rsvp.store.js';
import { MeetupGuestService } from '../meetup/meetup-guest.service.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';
import type { TicketTierRow } from './ticket.entity.js';
import { toOrderView } from './ticket-views.mapper.js';
import { TicketStore, minorUnits, type NewOrderLine } from './ticket.store.js';
import { TicketOrderService } from './ticket-order.service.js';
import { TicketTimers } from './ticket-timers.service.js';

/** What pricing an order works out, before anything is written. */
interface PricedOrder {
  readonly quote: TicketQuote;
  readonly lines: NewOrderLine[];
  readonly promoId: string | null;
  readonly feeScheduleId: string | null;
  readonly feeExempt: boolean;
}

@Injectable()
export class TicketCheckoutService {
  constructor(
    private readonly store: TicketStore,
    private readonly rsvps: RsvpStore,
    private readonly orders: TicketOrderService,
    private readonly timers: TicketTimers,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(PAYOUT_ACCOUNTS) private readonly payouts: PayoutAccountsPort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(RESTRICTIONS) private readonly restrictions: RestrictionsPort,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly resolver: EntitlementResolver,
    private readonly rsvpEvents: RsvpEvents,
    // TASK-264: a Meetup that approves guests sells only to approved ones.
    // Optional so a hand-built checkout (the unit suites) keeps working.
    @Optional() private readonly meetupGuests?: MeetupGuestService,
  ) {}

  /** What an order would cost. Writes nothing and holds nothing. */
  async quote(
    actor: RsvpActor,
    eventId: string,
    input: TicketOrderInput,
    now: Date = new Date(),
  ): Promise<TicketQuote> {
    const facts = await this.assertSellable(actor, eventId, now);
    return (await this.price(actor, facts, input, now)).quote;
  }

  /** Place an order and open its payment. */
  async checkout(
    actor: RsvpActor,
    eventId: string,
    input: TicketOrderInput,
    now: Date = new Date(),
  ): Promise<TicketCheckoutResult> {
    const facts = await this.assertSellable(actor, eventId, now);
    await this.assertPayable(facts);

    const priced = await this.price(actor, facts, input, now);
    const holdMinutes = await this.config.get(
      'ticket.checkout_hold_minutes',
      configContextOf(actor),
    );
    const holdExpiresAt = new Date(now.getTime() + holdMinutes * 60_000);

    // Under the lock: three books over one room, and both sums re-read.
    const order = await this.store.transaction(async (manager) => {
      await this.rsvps.lockEvent(eventId, manager);
      await this.assertTicketsLeft(eventId, priced, now, manager);
      await this.assertPlacesLeft(
        actor,
        eventId,
        priced.quote.quantity,
        now,
        manager,
        facts.type === 'meetup',
      );
      await this.assertPromoLeft(actor, priced, now, manager);
      return this.store.insertOrder(
        manager,
        {
          eventId,
          buyerUserId: actor.userId,
          currency: priced.quote.currency,
          region: actor.entitlement.country ?? null,
          quantity: priced.quote.quantity,
          subtotalMinor: String(priced.quote.subtotalMinor),
          discountMinor: String(priced.quote.discountMinor),
          serviceFeeMinor: String(priced.quote.serviceFeeMinor),
          totalMinor: String(priced.quote.totalMinor),
          feeExempt: priced.feeExempt,
          feeScheduleId: priced.feeScheduleId,
          promoCodeId: priced.promoId,
          promoCode: priced.quote.promoCode,
          holdExpiresAt,
        },
        priced.lines,
      );
    });

    // The ledger row before the provider. A throw here abandons the order
    // rather than leaving it waiting for a webhook that can never arrive.
    let transaction;
    try {
      transaction = await this.ledger.record({
        type: 'ticket',
        payerId: actor.userId,
        eventId,
        amount: priced.quote.totalMinor,
        feeAmount: priced.quote.serviceFeeMinor,
        taxAmount: 0,
        currency: priced.quote.currency,
        stream: 'ticket_fee',
        surface: 'event',
        ...(actor.entitlement.country === undefined ? {} : { region: actor.entitlement.country }),
        provider: 'stripe',
        status: 'pending',
        ...(priced.feeScheduleId === null ? {} : { feeScheduleId: priced.feeScheduleId }),
        metadata: { ticket_order_id: order.id, quantity: String(priced.quote.quantity) },
      });
    } catch (error) {
      await this.orders.abandon(order.id, 'ledger_failed');
      throw error;
    }
    await this.store.transaction((manager) =>
      this.store.patchOrder(manager, order.id, { transactionId: transaction.id }),
    );

    let intent;
    try {
      intent = await this.stripe.createPaymentIntent({
        amount: priced.quote.totalMinor,
        currency: priced.quote.currency,
        idempotencyKey: `ticket:${transaction.id}`,
        metadata: {
          jeiger_user_id: actor.userId,
          jeiger_transaction_id: transaction.id,
          jeiger_ticket_order_id: order.id,
        },
      });
    } catch (error) {
      await this.ledger.advance(transaction.id, 'failed');
      await this.orders.abandon(order.id, 'payment_failed');
      throw error;
    }
    await this.ledger.advance(transaction.id, 'pending', intent.id);

    await this.rsvpEvents.ticketOrderUpdated({
      orderId: order.id,
      eventId,
      userId: actor.userId,
      status: 'pending',
      change: 'placed',
      quantity: order.quantity,
      actorId: actor.userId,
    });
    // The guarantee behind `ticket.payment.updated`: a delayed job that re-reads
    // the ledger row after the hold, so a lost envelope costs a minute rather
    // than a ticket.
    await this.timers.scheduleSettle(order.id, holdExpiresAt);

    const lines = await this.store.linesOf(order.id);
    return {
      order: toOrderView({ ...order, transactionId: transaction.id }, lines, facts),
      transactionId: transaction.id,
      clientSecret: intent.clientSecret,
    };
  }

  /*
   * ----------------------------------------------------------------- checks
   */

  private async assertSellable(
    actor: RsvpActor,
    eventId: string,
    now: Date,
  ): Promise<EventRsvpFacts> {
    const facts = await this.events.visibleTo(actor.userId, eventId);
    if (facts === undefined) throw rsvpNotFound();
    if (!(await this.flagOn(actor))) {
      throw new RsvpRejectedError('ticketing_unavailable', 'Ticketing is not available.');
    }
    if (await this.restrictions.isRestricted(actor.userId, 'payments_frozen')) {
      throw new RsvpRejectedError(
        'capability',
        'Payments on this account are frozen. Contact support.',
        { reason: 'role' },
      );
    }
    if (!this.stripe.isConfigured()) {
      throw new RsvpRejectedError('payments_unavailable', 'This deployment cannot take payments.');
    }
    // TASK-258c (q1486): a paid Meetup sells tickets while `meetup_tickets` is on.
    const sells =
      eventTypeTakesRsvps(facts.type) ||
      (facts.type === 'meetup' && (await this.flags.isOn('meetup_tickets')));
    if (!facts.isPaid || !sells) {
      throw new RsvpRejectedError('event_not_paid', 'This event does not sell tickets.');
    }
    // TASK-264 (q1486): when the hosts approve guests, a Meetup ticket is sold
    // only to a guest they approved.
    if (
      facts.type === 'meetup' &&
      this.meetupGuests !== undefined &&
      !(await this.meetupGuests.mayBuyTicket(eventId, actor.userId))
    ) {
      throw new RsvpRejectedError(
        'approval_required',
        'The hosts approve guests first. Say you are going, and buy once approved.',
      );
    }

    const settings = await this.rsvps.settingsFor(eventId);
    if (settings === undefined || facts.status !== 'published') {
      throw new RsvpRejectedError('rsvp_not_open', 'This event is not taking RSVPs.');
    }
    if (now < settings.opensAt) {
      throw new RsvpRejectedError('rsvp_not_yet_open', 'Tickets are not on sale yet.', {
        opensAt: settings.opensAt.toISOString(),
      });
    }
    if (now >= settings.closesAt) {
      throw new RsvpRejectedError('rsvp_closed', 'Tickets are no longer on sale.');
    }
    if (facts.startsAt !== null && now >= facts.startsAt) {
      throw new RsvpRejectedError('rsvp_closed', 'This event has started.');
    }
    return facts;
  }

  private async assertPayable(facts: EventRsvpFacts): Promise<void> {
    const organizerId = facts.organizerUserId;
    const account =
      organizerId === null ? null : await this.payouts.payableAccount('user', organizerId);
    if (account === null) {
      throw new RsvpRejectedError(
        'payouts_unavailable',
        'This event cannot take payments at the moment.',
      );
    }
  }

  /**
   * Price the order: the lines at today's price, then the code, then the fee.
   *
   * The fee resolves on the **discounted** subtotal, because that is what the
   * buyer is paying and what every other stream on the platform is a percentage
   * of. `fee.exempt` waives it entirely (feature map §29's "fee exemption"),
   * asked of the **buyer**, who is the person paying it — an exemption is a
   * discount on your own bill, and nobody can be exempted from somebody else's.
   */
  private async price(
    actor: RsvpActor,
    facts: EventRsvpFacts,
    input: TicketOrderInput,
    now: Date,
  ): Promise<PricedOrder> {
    const tiers = new Map((await this.store.listTiers(facts.eventId)).map((row) => [row.id, row]));
    const maxTotal = await this.config.get('ticket.max_tickets_per_order', configContextOf(actor));

    const lines: NewOrderLine[] = [];
    let total = 0;
    for (const line of input.lines) {
      const tier = tiers.get(line.tierId);
      if (tier === undefined) throw new RsvpRejectedError('tier_not_found', 'No such ticket tier.');
      if (!tierIsOnSale(tier, now)) {
        throw new RsvpRejectedError('tier_not_on_sale', `${tier.name} is not on sale.`, {
          tierId: tier.id,
        });
      }
      if (line.quantity > tier.maxPerOrder) {
        throw new RsvpRejectedError(
          'quantity_too_large',
          `You can take at most ${tier.maxPerOrder} of ${tier.name}.`,
          { tierId: tier.id, maxPerOrder: tier.maxPerOrder },
        );
      }
      if (tier.currency !== facts.currency) {
        throw new RsvpRejectedError('currency_mismatch', 'This event has mixed currencies.');
      }
      const priced = ticketPriceAt(pricingOf(tier), now);
      lines.push({
        tierId: tier.id,
        tierName: tier.name,
        quantity: line.quantity,
        unitPriceMinor: String(priced.unitPriceMinor),
        earlyBird: priced.earlyBird,
        lineMinor: String(priced.unitPriceMinor * line.quantity),
      });
      total += line.quantity;
    }
    if (total > maxTotal) {
      throw new RsvpRejectedError(
        'quantity_too_large',
        'That is more tickets than one order takes.',
        {
          limit: maxTotal,
        },
      );
    }

    const quoteLines = lines.map((line) => ({
      tierId: line.tierId,
      tierName: line.tierName,
      quantity: line.quantity,
      unitPriceMinor: minorUnits(line.unitPriceMinor),
      earlyBird: line.earlyBird,
    }));
    const subtotal = quoteLines.reduce((sum, line) => sum + line.unitPriceMinor * line.quantity, 0);

    const promo = await this.applyPromo(
      actor,
      facts.eventId,
      input.promoCode ?? null,
      quoteLines,
      now,
    );
    const feeExempt = await this.hasFeeExemption(actor);
    const fee = feeExempt
      ? { feeAmount: 0, feeScheduleId: null }
      : await this.resolveFee(actor, subtotal - promo.discountMinor, facts.currency);

    return {
      quote: quoteTicketOrder({
        lines: quoteLines,
        currency: facts.currency,
        discountMinor: promo.discountMinor,
        serviceFeeMinor: fee.feeAmount,
        feeExempt,
        promoCode: promo.code,
        promoRejection: promo.rejection,
      }),
      lines,
      promoId: promo.id,
      feeScheduleId: fee.feeScheduleId,
      feeExempt,
    };
  }

  /**
   * A code that does not apply does **not** fail the order: the quote carries
   * the rejection and the buyer pays the full price. A checkout that 409s
   * because somebody mistyped a code is a checkout that loses a sale, and the
   * quote route exists so the page can say so before the card screen.
   */
  private async applyPromo(
    actor: RsvpActor,
    eventId: string,
    code: string | null,
    lines: readonly { tierId: string; unitPriceMinor: number; quantity: number }[],
    now: Date,
  ): Promise<{
    readonly id: string | null;
    readonly code: string | null;
    readonly discountMinor: number;
    readonly rejection: TicketPromoRejection | null;
  }> {
    if (code === null || code.trim() === '') {
      return { id: null, code: null, discountMinor: 0, rejection: null };
    }
    const row = await this.store.findPromoByCode(eventId, code);
    if (row === null) {
      return { id: null, code: code.toUpperCase(), discountMinor: 0, rejection: 'unknown' };
    }
    const uses = await this.store.promoUses(row.id, actor.userId, now);
    const verdict = evaluateTicketPromo(
      {
        kind: row.kind,
        value: row.value,
        maxRedemptions: row.maxRedemptions,
        maxPerUser: row.maxPerUser,
        redeemedCount: uses.total,
        startsAt: row.startsAt,
        expiresAt: row.expiresAt,
        tierIds: row.tierIds,
        active: row.active,
      },
      {
        lines: lines.map((line) => ({
          tierId: line.tierId,
          lineMinor: line.unitPriceMinor * line.quantity,
        })),
        usedByUser: uses.byUser,
        now,
      },
    );
    return verdict.ok
      ? { id: row.id, code: row.code, discountMinor: verdict.discountMinor, rejection: null }
      : { id: null, code: row.code, discountMinor: 0, rejection: verdict.reason };
  }

  private async resolveFee(
    actor: RsvpActor,
    base: number,
    currency: string,
  ): Promise<{ readonly feeAmount: number; readonly feeScheduleId: string | null }> {
    const region = actor.entitlement.country;
    try {
      const resolved = await this.fees.resolveFee(
        { stream: 'ticket_fee', ...(region === undefined ? {} : { region }) },
        Math.max(0, base),
        currency,
      );
      return { feeAmount: resolved.feeAmount, feeScheduleId: resolved.row?.id ?? null };
    } catch (error) {
      if (error instanceof FeeCurrencyMismatchError) {
        throw new RsvpRejectedError(
          'currency_mismatch',
          'The service fee for this region is set in another currency.',
        );
      }
      throw error;
    }
  }

  /** A throw is "no", as everywhere a capability is asked. */
  private async hasFeeExemption(actor: RsvpActor): Promise<boolean> {
    try {
      const decision = await this.resolver.can(actor.entitlement, 'fee.exempt', { consume: false });
      return decision.allowed;
    } catch {
      return false;
    }
  }

  private async flagOn(actor: RsvpActor): Promise<boolean> {
    try {
      return await this.flags.isOn('event_ticketing', actor.flags);
    } catch {
      return false;
    }
  }

  /*
   * ------------------------------------------------------- under the lock
   */

  private async assertTicketsLeft(
    eventId: string,
    priced: PricedOrder,
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    const [sold, tiers] = await Promise.all([
      this.store.tierSold(eventId, now, manager),
      this.store.listTiers(eventId, manager),
    ]);
    const byId = new Map(tiers.map((tier) => [tier.id, tier]));
    for (const line of priced.lines) {
      const tier = byId.get(line.tierId);
      if (tier === undefined || tier.quantity === null) continue;
      const left = tier.quantity - (sold.get(line.tierId) ?? 0);
      if (line.quantity > left) {
        throw new RsvpRejectedError('tier_sold_out', `${line.tierName} has ${left} left.`, {
          tierId: line.tierId,
          remaining: Math.max(0, left),
        });
      }
    }
  }

  /**
   * The event's own capacity, counted the way every other write counts it.
   *
   * `excludeUserId` is deliberately **not** passed: this buyer's existing Yes
   * and their other live orders are places they already hold, and a new order
   * asks for places on top of them.
   */
  private async assertPlacesLeft(
    actor: RsvpActor,
    eventId: string,
    quantity: number,
    now: Date,
    manager: EntityManager,
    meetup = false,
  ): Promise<void> {
    const settings = await this.rsvps.settingsFor(eventId, manager);
    const capacity =
      settings?.capacity ?? (await this.config.get('rsvp.max_capacity', configContextOf(actor)));
    // TASK-258c: a Meetup's guest list holds places too (its buyers land there).
    const held =
      (await this.rsvps.headcount(eventId, manager, undefined, now)) +
      (meetup ? await this.rsvps.meetupGuestPlaces(eventId, manager) : 0);
    if (held + quantity > capacity) {
      throw new RsvpRejectedError('capacity_reached', 'This event is full.', {
        placesLeft: Math.max(0, capacity - held),
      });
    }
  }

  /**
   * The code's limits, re-read under the lock.
   *
   * Two browsers can pass {@link applyPromo} at the same instant; this is the
   * last word, and it counts live holds as well as settled orders so the
   * hundredth redemption cannot be taken twice. A code that has run out between
   * the quote and the order is a **refusal**, not a silent full-price charge:
   * somebody who typed a code and saw a discount must not be charged more than
   * the page showed them.
   */
  private async assertPromoLeft(
    actor: RsvpActor,
    priced: PricedOrder,
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    if (priced.promoId === null) return;
    const row = await this.store.findPromo(priced.promoId, manager);
    if (row === null) {
      throw new RsvpRejectedError('promo_rejected', 'That code is no longer available.', {
        rejection: 'unknown',
      });
    }
    const uses = await this.store.promoUses(row.id, actor.userId, now, manager);
    const verdict = evaluateTicketPromo(
      {
        kind: row.kind,
        value: row.value,
        maxRedemptions: row.maxRedemptions,
        maxPerUser: row.maxPerUser,
        redeemedCount: uses.total,
        startsAt: row.startsAt,
        expiresAt: row.expiresAt,
        tierIds: row.tierIds,
        active: row.active,
      },
      {
        lines: priced.lines.map((line) => ({
          tierId: line.tierId,
          lineMinor: minorUnits(line.lineMinor),
        })),
        usedByUser: uses.byUser,
        now,
      },
    );
    if (!verdict.ok || verdict.discountMinor !== priced.quote.discountMinor) {
      throw new RsvpRejectedError('promo_rejected', 'That code is no longer available.', {
        rejection: verdict.ok ? 'exhausted' : verdict.reason,
      });
    }
  }
}

function pricingOf(tier: TicketTierRow): {
  priceMinor: number;
  earlyBirdPriceMinor: number | null;
  earlyBirdUntil: Date | null;
} {
  return {
    priceMinor: minorUnits(tier.priceMinor),
    earlyBirdPriceMinor:
      tier.earlyBirdPriceMinor === null ? null : minorUnits(tier.earlyBirdPriceMinor),
    earlyBirdUntil: tier.earlyBirdUntil,
  };
}
