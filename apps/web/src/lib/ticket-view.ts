/**
 * Paid tickets — the pure half, importable from a Client Component (`RSVP-4`;
 * P86c · TASK-086c; ADR-104).
 *
 * As with `attendance-view.ts`, this sits in `lib/` so the checkout and the
 * catalogue forms can import it without reaching a `server-only` module.
 *
 * **Every figure on this page is the API's.** The unit price is
 * `ticketPriceAt`, the discount is `evaluateTicketPromo`, the subtotal and the
 * total are `quoteTicketOrder`, and the service fee is `fee_schedule`'s and
 * arrives resolved — feature map §39's closing rule. What is here is where a
 * screen lives and which control a row may draw.
 */

import {
  canTransitionTicketOrder,
  type TicketOrder,
  type TicketOrderStatus,
  type TicketTier,
} from '@jeiger/contracts';

/* ------------------------------------------------------------------ routes */

/** The wallet: this account's orders. Named for what §14 calls it. */
export const WALLET_PATH = '/tickets';

export const ticketOrderHref = (orderId: string): `/tickets/${string}` =>
  `/tickets/${encodeURIComponent(orderId)}`;

/** Buy — a visitor may see the prices, and the checkout asks them to sign in. */
export const buyTicketsHref = (eventId: string): `/events/${string}/buy` =>
  `/events/${encodeURIComponent(eventId)}/buy`;

/** The organizer's catalogue: tiers and promo codes. */
export const manageTicketsHref = (eventId: string): `/events/${string}/tickets` =>
  `/events/${encodeURIComponent(eventId)}/tickets`;

/**
 * Where the buyer lands once Stripe has taken the payment.
 *
 * The wallet, not a page of its own, and with **no order id in the query**:
 * the order is settled by the read the wallet does anyway, and a confirmation
 * page that carried the id would be a page whose whole content came from a
 * value somebody could edit in the address bar (the P53 rule).
 */
export const TICKETS_BOUGHT_PATH = `${WALLET_PATH}?bought=1`;

/* ------------------------------------------------------------------- rules */

/**
 * Whether the buyer may be offered this tier at all.
 *
 * `tierIsOnSale` in contracts answers the same question for the server; this
 * adds only what a *screen* needs beyond it — a sold-out tier is still drawn,
 * greyed, because "Standard — sold out" is information and a missing row is
 * not.
 */
export function tierIsSoldOut(tier: TicketTier): boolean {
  return tier.remaining !== null && tier.remaining <= 0;
}

/** How many of this tier one order may hold, given what is left. */
export function tierMaxQuantity(tier: TicketTier): number {
  return tier.remaining === null ? tier.maxPerOrder : Math.min(tier.maxPerOrder, tier.remaining);
}

/**
 * Whether the organizer's row may offer a refund.
 *
 * Derived from the same transition table `TicketOrderService` asks under its
 * row lock, so the button is drawn exactly where the service would take it —
 * a hand-written list of statuses agrees today and drifts on the next one
 * (the P81b rule).
 */
export function orderIsRefundable(status: TicketOrderStatus): boolean {
  return canTransitionTicketOrder(status, 'refunded');
}

/**
 * Whether a pending order is still holding the places it is for.
 *
 * The hold **expires by being read** (ADR-104 §2), so the row honestly says
 * `pending` after the window has closed and a screen has to ask the instant.
 */
export function orderHoldIsLive(order: TicketOrder, now: Date): boolean {
  if (order.status !== 'pending' || order.holdExpiresAt === null) return false;
  return Date.parse(order.holdExpiresAt) > now.getTime();
}

/**
 * The refusals the checkout and the catalogue answer with, worded by this app.
 *
 * Anything outside this list keeps the API's own sentence — see
 * `attendance-view.ts` for why.
 */
export const TICKET_REFUSALS: readonly string[] = [
  'ticketing_unavailable',
  'event_not_paid',
  'tier_not_on_sale',
  'tier_sold_out',
  'tier_has_sales',
  'too_many_tiers',
  'too_many_promo_codes',
  'promo_rejected',
  'promo_code_taken',
  'order_not_open',
  'order_not_refundable',
  'quantity_too_large',
  'payouts_unavailable',
  'price_out_of_range',
  'currency_mismatch',
  'payments_unavailable',
  'capacity_reached',
  'rsvp_closed',
  'rsvp_not_yet_open',
  'rsvp_not_open',
  'plan',
  'flag',
  'geo',
  'mode',
  'role',
  'quota',
];
