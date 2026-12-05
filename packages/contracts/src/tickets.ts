/**
 * Paid tickets — `RSVP-4` (P86b · TASK-086b; feature map §14 row 5, §28 row 4,
 * §39 "ticket & dues fees"; PDD §4 `rsvp`, §13; ADR-104).
 *
 * > "Paid RSVP & tickets: price, currency, tiers, early-bird, promo codes
 * > (%/fixed, usage/per-user limit, expiry), service fee, premium fee
 * > exemption, Stripe checkout, refunds, payouts, disputes"
 *
 * ## A ticket buys a place, and a place is an RSVP
 *
 * There is no second concept of "who is coming". A paid order that settles
 * writes the buyer's `rsvps` row — so capacity, the attendee list, P86a's
 * rotating QR and the door list all keep working with nothing added to them,
 * and `RSVP_STATUSES` does not grow for the second time in two prompts. The
 * party is the tickets bought: {@link ticketPartySize}.
 *
 * ## Two books over one room, now three
 *
 * P81a's rule (a restaurant's covers are drawn on by reservations *and* venue
 * bookings) applies here: RSVPs, live waitlist offers and **unpaid orders whose
 * hold has not lapsed** all draw on one capacity, counted under one advisory
 * lock. A pending order holds the seats it is for and the hold **expires by
 * being read** — the same mechanism as the waitlist's claim window (ADR-103 §2),
 * so the sweep is bookkeeping rather than the guarantee.
 *
 * ## What is arithmetic here, and what is not
 *
 * Everything a buyer sees before they pay is decided here, because the web, the
 * phone and the API must not be able to disagree about a price: the early-bird
 * switch ({@link ticketPriceAt}), the promo code's verdict
 * ({@link evaluateTicketPromo}) and the order's totals
 * ({@link quoteTicketOrder}). The **service fee** is not: it resolves through
 * `fee_schedule` (`ticket_fee`), and a client that could compute it would be a
 * second fee engine. It arrives as an already-resolved number.
 *
 * A discount is {@link applyCoupon}'s arithmetic, reused rather than restated —
 * "10% off" means the same thing on a subscription and on a ticket, and a
 * second implementation could only ever disagree with the one that charges.
 */

import { z } from 'zod';

import { CouponKindSchema, applyCoupon, type CouponKind } from './commerce.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Tiers
 * ---------------------------------------------------------------------------
 */

/**
 * `event_ticket_tiers.status`.
 *
 * `draft` is the only status a tier may be deleted or repriced from once it has
 * sales; `off_sale` stops new orders and leaves the ones already placed alone,
 * which is the P85d rule (switching a capability off stops new work rather than
 * stranding somebody mid-flow).
 */
export const TICKET_TIER_STATUSES = ['draft', 'on_sale', 'off_sale'] as const;
export const TicketTierStatusSchema = z.enum(TICKET_TIER_STATUSES);
export type TicketTierStatus = z.infer<typeof TicketTierStatusSchema>;

/** The statuses whose tickets a buyer may put in an order. */
export const SELLABLE_TICKET_TIER_STATUSES: readonly TicketTierStatus[] = ['on_sale'];

/**
 * What an organizer sets on one tier.
 *
 * **Early-bird is a second price with a deadline, not a second tier.** Feature
 * map §14 lists "tiers, early-bird" as two things a tier has, and modelling it
 * as a tier that closes would make "how many Standard tickets are left" a sum
 * over rows nobody can see is one product. {@link ticketPriceAt} is the switch,
 * and both halves of it are on this row so a client renders "£20 until Friday,
 * then £25" without a second request.
 */
export const TicketTierInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2_000).nullish(),
    /** Minor units of the event's currency. Zero is legal: a free tier on a paid event. */
    priceMinor: MinorUnitsSchema.min(0),
    earlyBirdPriceMinor: MinorUnitsSchema.min(0).nullish(),
    earlyBirdUntil: IsoDateTimeSchema.nullish(),
    /** How many tickets this tier may sell. `null` is "whatever the event's capacity allows". */
    quantity: z.int().min(1).max(1_000_000).nullish(),
    /** The most tickets one order may take from this tier. */
    maxPerOrder: z.int().min(1).max(100).default(10),
    salesStartAt: IsoDateTimeSchema.nullish(),
    salesEndAt: IsoDateTimeSchema.nullish(),
    /** Lower is drawn first. Ties break on the name. */
    position: z.int().min(0).max(10_000).default(0),
    status: TicketTierStatusSchema.default('draft'),
  })
  .strict()
  .refine((input) => (input.earlyBirdPriceMinor != null) === (input.earlyBirdUntil != null), {
    message: 'An early-bird price needs a deadline, and a deadline needs a price.',
    path: ['earlyBirdUntil'],
  })
  .refine(
    (input) => input.earlyBirdPriceMinor == null || input.earlyBirdPriceMinor <= input.priceMinor,
    {
      message: 'An early-bird price cannot be higher than the standard price.',
      path: ['earlyBirdPriceMinor'],
    },
  )
  .refine(
    (input) =>
      input.salesStartAt == null ||
      input.salesEndAt == null ||
      Date.parse(input.salesStartAt) < Date.parse(input.salesEndAt),
    { message: 'Sales must open before they close.', path: ['salesEndAt'] },
  );
export type TicketTierInput = z.infer<typeof TicketTierInputSchema>;

export const TicketTierSchema = z
  .object({
    id: IdSchema,
    eventId: IdSchema,
    name: z.string(),
    description: z.string().nullable(),
    currency: CurrencyCodeSchema,
    priceMinor: MinorUnitsSchema,
    earlyBirdPriceMinor: MinorUnitsSchema.nullable(),
    earlyBirdUntil: IsoDateTimeSchema.nullable(),
    quantity: z.int().nullable(),
    maxPerOrder: z.int(),
    salesStartAt: IsoDateTimeSchema.nullable(),
    salesEndAt: IsoDateTimeSchema.nullable(),
    position: z.int(),
    status: TicketTierStatusSchema,
    /** Paid tickets plus the seats unlapsed pending orders are holding. */
    soldCount: z.int().min(0),
    /** `null` when the tier is unbounded; otherwise `quantity - soldCount`, floored at zero. */
    remaining: z.int().min(0).nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type TicketTier = z.infer<typeof TicketTierSchema>;

/** Just enough of a tier to price it. */
export interface TicketTierPricing {
  readonly priceMinor: number;
  readonly earlyBirdPriceMinor: number | null;
  readonly earlyBirdUntil: Date | null;
}

/**
 * What one ticket of this tier costs right now, and whether that is the
 * early-bird price.
 *
 * The deadline is exclusive of its own instant: at exactly `earlyBirdUntil` the
 * standard price applies, so "until 5pm" and "from 5pm" cannot both be true.
 */
export function ticketPriceAt(
  tier: TicketTierPricing,
  now: Date,
): { readonly unitPriceMinor: number; readonly earlyBird: boolean } {
  if (tier.earlyBirdPriceMinor === null || tier.earlyBirdUntil === null) {
    return { unitPriceMinor: tier.priceMinor, earlyBird: false };
  }
  return now.getTime() < tier.earlyBirdUntil.getTime()
    ? { unitPriceMinor: tier.earlyBirdPriceMinor, earlyBird: true }
    : { unitPriceMinor: tier.priceMinor, earlyBird: false };
}

/** Whether this tier can be put in an order at all, ignoring how many are left. */
export function tierIsOnSale(
  tier: {
    readonly status: TicketTierStatus;
    readonly salesStartAt: Date | null;
    readonly salesEndAt: Date | null;
  },
  now: Date,
): boolean {
  if (!SELLABLE_TICKET_TIER_STATUSES.includes(tier.status)) return false;
  if (tier.salesStartAt !== null && now.getTime() < tier.salesStartAt.getTime()) return false;
  if (tier.salesEndAt !== null && now.getTime() >= tier.salesEndAt.getTime()) return false;
  return true;
}

/*
 * ---------------------------------------------------------------------------
 * Promo codes
 * ---------------------------------------------------------------------------
 */

/**
 * An organizer's promo code. `kind` and `value` are {@link CouponKind}'s and
 * {@link applyCoupon}'s — basis points for `pct`, minor units for `fixed` — so
 * the two discounts on the platform are one arithmetic.
 *
 * `maxRedemptions` and `maxPerUser` are separate limits because they answer
 * different questions: one caps what the promotion costs, the other stops one
 * account taking all of it. Feature map §14 names both ("usage/per-user limit").
 */
export const TicketPromoInputSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(3)
      .max(48)
      .regex(/^[A-Za-z0-9_-]+$/u, 'A promo code is letters, digits, `-` and `_`.'),
    kind: CouponKindSchema,
    /** Basis points for `pct` (≤ 10 000), minor units for `fixed`. */
    value: z.int().positive().max(1_000_000),
    /** `null` is unlimited. */
    maxRedemptions: z.int().positive().max(1_000_000).nullish(),
    maxPerUser: z.int().positive().max(100).default(1),
    startsAt: IsoDateTimeSchema.nullish(),
    expiresAt: IsoDateTimeSchema.nullish(),
    /** Empty means every tier on the event. */
    tierIds: z.array(IdSchema).max(50).default([]),
    active: z.boolean().default(true),
  })
  .strict()
  .refine((input) => input.kind !== 'pct' || input.value <= 10_000, {
    message: 'A percentage discount cannot exceed 100% (10 000 bps).',
    path: ['value'],
  })
  .refine(
    (input) =>
      input.startsAt == null ||
      input.expiresAt == null ||
      Date.parse(input.startsAt) < Date.parse(input.expiresAt),
    { message: 'A promo code must start before it expires.', path: ['expiresAt'] },
  );
export type TicketPromoInput = z.infer<typeof TicketPromoInputSchema>;

export const TicketPromoSchema = z
  .object({
    id: IdSchema,
    eventId: IdSchema,
    code: z.string(),
    kind: CouponKindSchema,
    value: z.int(),
    maxRedemptions: z.int().nullable(),
    maxPerUser: z.int(),
    redeemedCount: z.int().min(0),
    startsAt: IsoDateTimeSchema.nullable(),
    expiresAt: IsoDateTimeSchema.nullable(),
    tierIds: z.array(IdSchema),
    active: z.boolean(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type TicketPromo = z.infer<typeof TicketPromoSchema>;

/**
 * Why a code did not apply. The client renders the code; the copy is the
 * client's, the same arrangement `COUPON_REJECTIONS` has.
 */
export const TICKET_PROMO_REJECTIONS = [
  'unknown',
  'inactive',
  'not_started',
  'expired',
  'exhausted',
  'user_limit',
  'no_eligible_items',
] as const;
export const TicketPromoRejectionSchema = z.enum(TICKET_PROMO_REJECTIONS);
export type TicketPromoRejection = z.infer<typeof TicketPromoRejectionSchema>;

/** Just enough of a code to judge it. */
export interface TicketPromoFacts {
  readonly kind: CouponKind;
  readonly value: number;
  readonly maxRedemptions: number | null;
  readonly maxPerUser: number;
  readonly redeemedCount: number;
  readonly startsAt: Date | null;
  readonly expiresAt: Date | null;
  /** Empty means every tier. */
  readonly tierIds: readonly string[];
  readonly active: boolean;
}

export type TicketPromoVerdict =
  | { readonly ok: true; readonly discountMinor: number; readonly eligibleMinor: number }
  | { readonly ok: false; readonly reason: TicketPromoRejection };

/**
 * Apply a code to the lines of an order.
 *
 * The discount lands on the **eligible lines only** — a code scoped to one tier
 * discounts that tier and leaves the rest at face value — because the other
 * reading ("10% off an order containing one eligible ticket") is a promotion
 * nobody wrote and the expensive one to get wrong.
 *
 * `usedByUser` is how many times this account has already redeemed the code on
 * *settled* orders; an order in flight is counted by the caller under the lock,
 * not here, because "has somebody else just taken the last one" is a question
 * about rows.
 */
export function evaluateTicketPromo(
  promo: TicketPromoFacts,
  args: {
    readonly lines: readonly { readonly tierId: string; readonly lineMinor: number }[];
    readonly usedByUser: number;
    readonly now: Date;
  },
): TicketPromoVerdict {
  if (!promo.active) return { ok: false, reason: 'inactive' };
  if (promo.startsAt !== null && args.now.getTime() < promo.startsAt.getTime()) {
    return { ok: false, reason: 'not_started' };
  }
  if (promo.expiresAt !== null && args.now.getTime() >= promo.expiresAt.getTime()) {
    return { ok: false, reason: 'expired' };
  }
  if (promo.maxRedemptions !== null && promo.redeemedCount >= promo.maxRedemptions) {
    return { ok: false, reason: 'exhausted' };
  }
  if (args.usedByUser >= promo.maxPerUser) return { ok: false, reason: 'user_limit' };

  const eligibleMinor = args.lines
    .filter((line) => promo.tierIds.length === 0 || promo.tierIds.includes(line.tierId))
    .reduce((total, line) => total + line.lineMinor, 0);
  if (eligibleMinor <= 0) return { ok: false, reason: 'no_eligible_items' };

  const discountMinor = eligibleMinor - applyCoupon(promo, eligibleMinor);
  if (discountMinor <= 0) return { ok: false, reason: 'no_eligible_items' };
  return { ok: true, discountMinor, eligibleMinor };
}

/*
 * ---------------------------------------------------------------------------
 * The quote
 * ---------------------------------------------------------------------------
 */

export const TicketOrderLineInputSchema = z
  .object({ tierId: IdSchema, quantity: z.int().min(1).max(100) })
  .strict();
export type TicketOrderLineInput = z.infer<typeof TicketOrderLineInputSchema>;

export const TicketOrderInputSchema = z
  .object({
    lines: z.array(TicketOrderLineInputSchema).min(1).max(20),
    /**
     * Applied if it is good and **ignored if it is not** — the quote carries
     * the rejection. A checkout that 409s because somebody mistyped a code is a
     * checkout that loses a sale.
     */
    promoCode: z.string().trim().min(3).max(48).nullish(),
  })
  .strict();
export type TicketOrderInput = z.infer<typeof TicketOrderInputSchema>;

export const TicketQuoteLineSchema = z
  .object({
    tierId: IdSchema,
    tierName: z.string(),
    quantity: z.int().min(1),
    unitPriceMinor: MinorUnitsSchema,
    earlyBird: z.boolean(),
    lineMinor: MinorUnitsSchema,
  })
  .strict();
export type TicketQuoteLine = z.infer<typeof TicketQuoteLineSchema>;

export const TicketQuoteSchema = z
  .object({
    currency: CurrencyCodeSchema,
    lines: z.array(TicketQuoteLineSchema),
    quantity: z.int().min(1),
    subtotalMinor: MinorUnitsSchema,
    discountMinor: MinorUnitsSchema,
    /** `ticket_fee`, resolved on the discounted subtotal and charged on top. */
    serviceFeeMinor: MinorUnitsSchema,
    /** Whether `fee.exempt` waived the service fee for this buyer. */
    feeExempt: z.boolean(),
    totalMinor: MinorUnitsSchema,
    promoCode: z.string().nullable(),
    promoRejection: TicketPromoRejectionSchema.nullable(),
  })
  .strict();
export type TicketQuote = z.infer<typeof TicketQuoteSchema>;

/**
 * Subtotal, discount and total, from the lines and an already-resolved fee.
 *
 * The fee arrives resolved because `fee_schedule` is `modules/monetization`'s
 * and a client that computed it would be a second fee engine (feature map §39's
 * closing rule). Everything else is here so "what will this cost" has one
 * answer on three surfaces.
 */
export function quoteTicketOrder(args: {
  readonly lines: readonly {
    readonly tierId: string;
    readonly tierName: string;
    readonly quantity: number;
    readonly unitPriceMinor: number;
    readonly earlyBird: boolean;
  }[];
  readonly currency: string;
  readonly discountMinor?: number;
  readonly serviceFeeMinor?: number;
  readonly feeExempt?: boolean;
  readonly promoCode?: string | null;
  readonly promoRejection?: TicketPromoRejection | null;
}): TicketQuote {
  const lines = args.lines.map((line) => ({
    tierId: line.tierId,
    tierName: line.tierName,
    quantity: line.quantity,
    unitPriceMinor: line.unitPriceMinor,
    earlyBird: line.earlyBird,
    lineMinor: line.unitPriceMinor * line.quantity,
  }));
  const subtotalMinor = lines.reduce((total, line) => total + line.lineMinor, 0);
  // A discount can never exceed what is being bought: the floor is the same one
  // `applyCoupon` holds, restated because the caller resolves the discount over
  // eligible lines and this function sees the whole order.
  const discountMinor = Math.min(Math.max(0, args.discountMinor ?? 0), subtotalMinor);
  const serviceFeeMinor = Math.max(0, args.serviceFeeMinor ?? 0);
  return {
    currency: args.currency,
    lines,
    quantity: lines.reduce((total, line) => total + line.quantity, 0),
    subtotalMinor,
    discountMinor,
    serviceFeeMinor,
    feeExempt: args.feeExempt ?? false,
    totalMinor: subtotalMinor - discountMinor + serviceFeeMinor,
    promoCode: args.promoCode ?? null,
    promoRejection: args.promoRejection ?? null,
  };
}

/**
 * What the organizer is owed for an order: the face value after the discount,
 * and **not** the service fee, which is JEIGER's.
 *
 * §39 prices only the buyer-side `ticket_fee` for this stream. There is no
 * ticket commission, so nothing is taken out of an organizer's face value —
 * stated as a function rather than left implicit, because a commission added
 * later has exactly one place to go (PRD §12 q646).
 */
export function ticketOrderProceeds(order: {
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly refundedMinor: number;
}): number {
  return Math.max(0, order.subtotalMinor - order.discountMinor - order.refundedMinor);
}

/**
 * How many places an order takes. One ticket is one person, so an order of four
 * is a party of four — and the buyer's RSVP carries three guests
 * (`rsvp.max_guests_per_rsvp` does not apply to a party somebody paid for; PRD
 * §12 q647).
 */
export function ticketPartySize(quantity: number): number {
  return Math.max(0, Math.trunc(quantity));
}

/*
 * ---------------------------------------------------------------------------
 * The order
 * ---------------------------------------------------------------------------
 */

/**
 * `event_ticket_orders.status`.
 *
 * - `pending` — recorded, the PaymentIntent not yet succeeded. **Holds its
 *   seats** until `holdExpiresAt`, and the hold lapses by being read.
 * - `paid` — the money arrived; the buyer's RSVP carries the party.
 * - `cancelled` — the payment failed, was cancelled, or the hold lapsed.
 *   Nothing was taken.
 * - `refunded` — the money went back. Terminal, and the places go with it.
 * - `disputed` — the card network opened a dispute: the places stand (the
 *   person may still turn up) and the organizer's payout is held.
 * - `charged_back` — the dispute was lost; the money is gone.
 */
export const TICKET_ORDER_STATUSES = [
  'pending',
  'paid',
  'cancelled',
  'refunded',
  'disputed',
  'charged_back',
] as const;
export const TicketOrderStatusSchema = z.enum(TICKET_ORDER_STATUSES);
export type TicketOrderStatus = z.infer<typeof TicketOrderStatusSchema>;

/** A ticket order's status in words (PRD §12 q459's sibling; the web's English). */
export const TICKET_ORDER_STATUS_LABELS: Readonly<Record<TicketOrderStatus, string>> = {
  pending: 'awaiting payment',
  paid: 'paid',
  cancelled: 'cancelled',
  refunded: 'refunded',
  disputed: 'disputed',
  charged_back: 'charged back',
};

/**
 * Every allowed transition, in full.
 *
 * Two properties worth reading off it: a `disputed` order can go back to `paid`,
 * because a won dispute leaves the charge standing (the `GIFT_TRANSITIONS`
 * rule); and nothing leaves `refunded`, so a re-purchase is a new order rather
 * than a revived one.
 */
export const TICKET_ORDER_TRANSITIONS: Readonly<
  Record<TicketOrderStatus, readonly TicketOrderStatus[]>
> = {
  pending: ['paid', 'cancelled'],
  paid: ['refunded', 'disputed'],
  cancelled: [],
  refunded: [],
  disputed: ['paid', 'charged_back'],
  charged_back: [],
};

export function canTransitionTicketOrder(from: TicketOrderStatus, to: TicketOrderStatus): boolean {
  return TICKET_ORDER_TRANSITIONS[from].includes(to);
}

/** The statuses whose places are held against the event's capacity. */
export const HOLDING_TICKET_ORDER_STATUSES: readonly TicketOrderStatus[] = [
  'pending',
  'paid',
  'disputed',
];

/** The statuses whose money has arrived and has not gone back. */
export const COLLECTED_TICKET_ORDER_STATUSES: readonly TicketOrderStatus[] = ['paid', 'disputed'];

/** Who moved an order, for the append-only `event_ticket_order_transitions` log. */
export const TICKET_ORDER_TRANSITION_ACTORS = [
  'user',
  'organizer',
  'admin',
  'system',
  'provider',
] as const;
export type TicketOrderTransitionActor = (typeof TICKET_ORDER_TRANSITION_ACTORS)[number];

/**
 * Whether a pending order is still holding its seats.
 *
 * Compared against the caller's own `now` rather than settled by a job, so a
 * lapsed hold stops counting the instant its deadline passes whether or not
 * anything has written the row (ADR-103 §2, ADR-089 §7).
 */
export function ticketHoldIsLive(
  order: { readonly status: TicketOrderStatus; readonly holdExpiresAt: Date | null },
  now: Date,
): boolean {
  if (order.status !== 'pending') return HOLDING_TICKET_ORDER_STATUSES.includes(order.status);
  return order.holdExpiresAt !== null && order.holdExpiresAt.getTime() > now.getTime();
}

/** `event_ticket_payouts.status` — whether the organizer has been paid. */
export const TICKET_PAYOUT_STATUSES = ['none', 'pending', 'paid', 'failed'] as const;
export const TicketPayoutStatusSchema = z.enum(TICKET_PAYOUT_STATUSES);
export type TicketPayoutStatus = z.infer<typeof TicketPayoutStatusSchema>;

/*
 * ---------------------------------------------------------------------------
 * Wire shapes
 * ---------------------------------------------------------------------------
 */

export const TicketOrderLineSchema = z
  .object({
    tierId: IdSchema,
    tierName: z.string(),
    quantity: z.int().min(1),
    unitPriceMinor: MinorUnitsSchema,
    earlyBird: z.boolean(),
    lineMinor: MinorUnitsSchema,
  })
  .strict();
export type TicketOrderLine = z.infer<typeof TicketOrderLineSchema>;

export const TicketOrderSchema = z
  .object({
    id: IdSchema,
    eventId: IdSchema,
    eventTitle: z.string().nullable(),
    eventStartsAt: IsoDateTimeSchema.nullable(),
    status: TicketOrderStatusSchema,
    currency: CurrencyCodeSchema,
    lines: z.array(TicketOrderLineSchema),
    quantity: z.int().min(0),
    subtotalMinor: MinorUnitsSchema,
    discountMinor: MinorUnitsSchema,
    serviceFeeMinor: MinorUnitsSchema,
    totalMinor: MinorUnitsSchema,
    refundedMinor: MinorUnitsSchema,
    promoCode: z.string().nullable(),
    feeExempt: z.boolean(),
    /** Present while the order is pending; the seats go back at it. */
    holdExpiresAt: IsoDateTimeSchema.nullable(),
    paidAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type TicketOrder = z.infer<typeof TicketOrderSchema>;

/** What a checkout answers: the order, and what the browser needs to confirm it. */
export const TicketCheckoutResultSchema = z
  .object({
    order: TicketOrderSchema,
    transactionId: IdSchema,
    clientSecret: z.string().nullable(),
  })
  .strict();
export type TicketCheckoutResult = z.infer<typeof TicketCheckoutResultSchema>;

/** One buyer's line on the organizer's sales page. No card, no address. */
export const TicketSalesRowSchema = z
  .object({
    orderId: IdSchema,
    buyerName: z.string().nullable(),
    status: TicketOrderStatusSchema,
    quantity: z.int().min(0),
    subtotalMinor: MinorUnitsSchema,
    discountMinor: MinorUnitsSchema,
    refundedMinor: MinorUnitsSchema,
    promoCode: z.string().nullable(),
    paidAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type TicketSalesRow = z.infer<typeof TicketSalesRowSchema>;

/**
 * §28 row 4's organizer Money page, ticket half. Dues and donations are P103's
 * and cost-share settlements are P77's — each owner answers its own figures, and
 * this one answers no more than tickets.
 *
 * A figure nobody has measured is `null`, never `0` (P85d).
 */
export const TicketSalesSummarySchema = z
  .object({
    eventId: IdSchema,
    currency: CurrencyCodeSchema,
    ticketsSold: z.int().min(0),
    /** Face value of settled orders, after discounts and refunds. */
    grossMinor: MinorUnitsSchema,
    /** Service fees JEIGER took from buyers. Not the organizer's money. */
    serviceFeeMinor: MinorUnitsSchema,
    refundedMinor: MinorUnitsSchema,
    /** Seats held by orders that have not settled. */
    pendingOrders: z.int().min(0),
    disputedOrders: z.int().min(0),
    payoutStatus: TicketPayoutStatusSchema,
    payoutMinor: MinorUnitsSchema.nullable(),
    payoutDueAt: IsoDateTimeSchema.nullable(),
    paidOutAt: IsoDateTimeSchema.nullable(),
    /** Why no payout can be made yet, when that is the answer. */
    payoutBlockedReason: z
      .enum(['no_payout_account', 'payouts_disabled', 'nothing_owed'])
      .nullable(),
    rows: z.array(TicketSalesRowSchema),
  })
  .strict();
export type TicketSalesSummary = z.infer<typeof TicketSalesSummarySchema>;

/** §40's RSVPs & Attendance ▸ Tickets. Read-only, and it names no buyer's address. */
export const AdminTicketOrderSchema = z
  .object({
    id: IdSchema,
    eventId: IdSchema,
    eventTitle: z.string().nullable(),
    buyerUserId: IdSchema.nullable(),
    status: TicketOrderStatusSchema,
    currency: CurrencyCodeSchema,
    quantity: z.int().min(0),
    subtotalMinor: MinorUnitsSchema,
    discountMinor: MinorUnitsSchema,
    serviceFeeMinor: MinorUnitsSchema,
    totalMinor: MinorUnitsSchema,
    refundedMinor: MinorUnitsSchema,
    promoCode: z.string().nullable(),
    transactionId: IdSchema.nullable(),
    paidAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminTicketOrder = z.infer<typeof AdminTicketOrderSchema>;

export const AdminTicketOrderListSchema = z
  .object({ items: z.array(AdminTicketOrderSchema), total: z.int().min(0) })
  .strict();
export type AdminTicketOrderList = z.infer<typeof AdminTicketOrderListSchema>;

/** The refusal codes ticketing answers with, folded into `RSVP_ERROR_CODES`. */
export const TICKET_ERROR_CODES = [
  'ticketing_unavailable',
  'event_not_paid',
  'tier_not_found',
  'tier_not_on_sale',
  'tier_sold_out',
  'tier_has_sales',
  'too_many_tiers',
  'too_many_promo_codes',
  'promo_rejected',
  'promo_code_taken',
  'order_not_found',
  'order_not_open',
  'order_not_refundable',
  'quantity_too_large',
  'payouts_unavailable',
  'price_out_of_range',
  'currency_mismatch',
  'payments_unavailable',
  // TASK-258c: a paid Meetup takes Going only as a ticket.
  'ticket_required',
  /** TASK-264: the hosts approve guests, and this one has not been approved yet. */
  'approval_required',
] as const;
export type TicketErrorCode = (typeof TICKET_ERROR_CODES)[number];
