/**
 * Merchant vouchers: deals and gift certificates (TASK-338 · `PAY-4`, PRD §12 q1517).
 *
 * One object for both (owner, 2026-12-28). A buyer pays `paidMinor` for a
 * voucher worth `faceMinor` at one business:
 *
 * - a **gift certificate** is worth what was paid (`face = paid`);
 * - a **deal** is worth more (`face > paid`); the difference is the
 *   merchant's promotional value, and it has an end date.
 *
 * A voucher is spent in parts. **Paid value is spent first** and never
 * expires; promotional value is spent after it and is gone at its end date.
 * The merchant is paid when value is redeemed, for the paid part only (the
 * promotional part is the merchant's own discount), less the platform's fee.
 * The fee is fixed at purchase and taken in proportion to the paid value
 * redeemed, so an unredeemed voucher can be refunded in full.
 *
 * Everything that moves money here is a pure function over integers, with the
 * invariants as property tests.
 */

import { z } from 'zod';

import type { FieldError } from './errors.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

export const VOUCHER_KINDS = ['deal', 'gift_certificate'] as const;
export const VoucherKindSchema = z.enum(VOUCHER_KINDS);
export type VoucherKind = z.infer<typeof VoucherKindSchema>;

/** An offer's life: written, reviewed by the platform, then on sale. */
export const VOUCHER_OFFER_STATUSES = [
  'draft',
  'in_review',
  'approved',
  'rejected',
  'paused',
  'ended',
] as const;
export const VoucherOfferStatusSchema = z.enum(VOUCHER_OFFER_STATUSES);
export type VoucherOfferStatus = z.infer<typeof VoucherOfferStatusSchema>;

export const VOUCHER_OFFER_ACTORS = ['merchant', 'admin'] as const;
export type VoucherOfferActor = (typeof VOUCHER_OFFER_ACTORS)[number];

/** Who may move an offer from where to where. `ended` is final. */
export const VOUCHER_OFFER_TRANSITIONS: Readonly<
  Record<
    VoucherOfferStatus,
    Readonly<Partial<Record<VoucherOfferStatus, readonly VoucherOfferActor[]>>>
  >
> = {
  draft: { in_review: ['merchant'], ended: ['merchant'] },
  in_review: { approved: ['admin'], rejected: ['admin'], draft: ['merchant'] },
  approved: { paused: ['merchant', 'admin'], ended: ['merchant', 'admin'] },
  rejected: { draft: ['merchant'], ended: ['merchant'] },
  paused: { approved: ['merchant'], ended: ['merchant', 'admin'] },
  ended: {},
};

export function canTransitionVoucherOffer(
  from: VoucherOfferStatus,
  to: VoucherOfferStatus,
  actor: VoucherOfferActor,
): boolean {
  return VOUCHER_OFFER_TRANSITIONS[from][to]?.includes(actor) === true;
}

/** Only a draft or a rejected offer may be rewritten: what was reviewed is what is sold. */
export function voucherOfferEditable(status: VoucherOfferStatus): boolean {
  return status === 'draft' || status === 'rejected';
}

/** A voucher's life. `pending` until its payment arrives. */
export const VOUCHER_STATUSES = ['pending', 'active', 'redeemed', 'refunded', 'cancelled'] as const;
export const VoucherStatusSchema = z.enum(VOUCHER_STATUSES);
export type VoucherStatus = z.infer<typeof VoucherStatusSchema>;

/** `voucher.rules` — the platform's limits. No default: unset, nothing can be offered or sold. */
export const VoucherRulesSchema = z
  .object({
    /** The most one voucher may be worth, in minor units of its currency. */
    maxFaceMinor: z.int().min(1).max(1_000_000_000),
    /** The largest promotional share of the face value, in percent (a deal's discount). */
    maxDiscountPercent: z.int().min(0).max(95),
    /** The latest a deal's promotional value may end, in days from when the offer is submitted. */
    promoMaxDays: z.int().min(1).max(3650),
    /** The soonest it may end, so nobody buys a discount that is about to vanish. */
    promoMinDays: z.int().min(1).max(365),
    /**
     * For how many days after buying a buyer may ask for a refund of the paid
     * value they have not spent (TASK-338, PRD §12 q1522). **Absent, buyers
     * cannot ask**: no document states a window, so none ships. An ask is a
     * request an administrator decides; nothing is refunded by asking.
     */
    refundRequestDays: z.int().min(1).max(3650).optional(),
  })
  .strict()
  .refine((rules) => rules.promoMinDays <= rules.promoMaxDays, {
    message: 'The soonest end cannot be later than the latest.',
    path: ['promoMinDays'],
  });
export type VoucherRules = z.infer<typeof VoucherRulesSchema>;

export const VOUCHER_TITLE_MAX = 120;
export const VOUCHER_FINE_PRINT_MAX = 2000;

/** `POST|PUT …/voucher-offers`. */
export const VoucherOfferWriteSchema = z
  .object({
    kind: VoucherKindSchema,
    title: z.string().trim().min(1).max(VOUCHER_TITLE_MAX),
    finePrint: z.string().trim().max(VOUCHER_FINE_PRINT_MAX),
    paidMinor: z.int().min(1).max(1_000_000_000),
    faceMinor: z.int().min(1).max(1_000_000_000),
    currency: CurrencyCodeSchema,
    /** When a deal's promotional value ends. `null` for a gift certificate. */
    promoEndsAt: IsoDateTimeSchema.nullable(),
    /** The most that may be sold. `null` is no cap. */
    quantityCap: z.int().min(1).max(1_000_000).nullable(),
  })
  .strict();
export type VoucherOfferWrite = z.infer<typeof VoucherOfferWriteSchema>;

const DAY_MS = 86_400_000;

/**
 * What is wrong with an offer under the platform's limits, by field. The
 * shape rules (a certificate is worth what it costs, a deal is worth more and
 * says when the extra ends) and the limits are judged together, so a form
 * shows every problem at once.
 */
export function voucherOfferProblems(
  offer: VoucherOfferWrite,
  rules: VoucherRules,
  now: Date,
): FieldError[] {
  const problems: FieldError[] = [];
  const add = (path: string, code: string, message: string): void => {
    problems.push({ path, code, message });
  };
  if (offer.faceMinor > rules.maxFaceMinor) {
    add('faceMinor', 'too_large', 'That is worth more than a voucher may be.');
  }
  if (offer.faceMinor < offer.paidMinor) {
    add('faceMinor', 'below_paid', 'A voucher is worth at least what it costs.');
    return problems;
  }
  const promo = offer.faceMinor - offer.paidMinor;
  if (offer.kind === 'gift_certificate') {
    if (promo !== 0) {
      add('faceMinor', 'not_equal', 'A gift certificate is worth exactly what it costs.');
    }
    if (offer.promoEndsAt !== null) {
      add('promoEndsAt', 'not_allowed', 'A gift certificate has no promotional value to end.');
    }
    return problems;
  }
  if (promo === 0) {
    add('faceMinor', 'no_discount', 'A deal is worth more than it costs.');
    return problems;
  }
  if (promo * 100 > rules.maxDiscountPercent * offer.faceMinor) {
    add(
      'paidMinor',
      'discount_too_large',
      `The discount may be at most ${String(rules.maxDiscountPercent)}%.`,
    );
  }
  if (offer.promoEndsAt === null) {
    add('promoEndsAt', 'required', 'Say when the promotional value ends.');
    return problems;
  }
  const ends = new Date(offer.promoEndsAt).getTime();
  if (ends < now.getTime() + rules.promoMinDays * DAY_MS) {
    add('promoEndsAt', 'too_soon', `It must last at least ${String(rules.promoMinDays)} days.`);
  } else if (ends > now.getTime() + rules.promoMaxDays * DAY_MS) {
    add('promoEndsAt', 'too_late', `It may last at most ${String(rules.promoMaxDays)} days.`);
  }
  return problems;
}

/* ------------------------------------------------------------- the balance */

export interface VoucherValue {
  readonly paidMinor: number;
  readonly faceMinor: number;
  /** Everything redeemed so far, paid and promotional together. */
  readonly redeemedMinor: number;
  /** Paid value given back to the buyer. */
  readonly refundedMinor: number;
  readonly promoEndsAt: Date | null;
}

export interface VoucherBalance {
  /** Never expires. */
  readonly paidLeftMinor: number;
  /** Zero once the promotional value has ended. */
  readonly promoLeftMinor: number;
  readonly redeemableMinor: number;
  readonly promoExpired: boolean;
}

/** What a voucher is still worth now. Paid value is spent first. */
export function voucherBalance(value: VoucherValue, now: Date): VoucherBalance {
  const paidSpent = Math.min(value.redeemedMinor, value.paidMinor);
  const promoSpent = value.redeemedMinor - paidSpent;
  const paidLeftMinor = Math.max(0, value.paidMinor - paidSpent - value.refundedMinor);
  const promoExpired = value.promoEndsAt !== null && value.promoEndsAt.getTime() <= now.getTime();
  // Promotional value is not sold on its own: once the paid value is refunded, it is gone too.
  const promoLeftMinor =
    promoExpired || value.refundedMinor > 0
      ? 0
      : Math.max(0, value.faceMinor - value.paidMinor - promoSpent);
  return {
    paidLeftMinor,
    promoLeftMinor,
    redeemableMinor: paidLeftMinor + promoLeftMinor,
    promoExpired,
  };
}

export const VOUCHER_REDEEM_REFUSALS = ['not_active', 'nothing_left', 'over_balance'] as const;
export type VoucherRedeemRefusal = (typeof VOUCHER_REDEEM_REFUSALS)[number];

export interface VoucherRedemptionSplit {
  readonly fromPaidMinor: number;
  readonly fromPromoMinor: number;
  /** The platform's fee on this redemption. */
  readonly feeMinor: number;
  /** What the merchant is paid for it: the paid part, less the fee. */
  readonly payoutMinor: number;
  /** True when nothing is left afterwards. */
  readonly exhausts: boolean;
}

/**
 * Redeem `amountMinor` of a voucher: how much comes from paid value and how
 * much from promotional, the fee, and the merchant's payout.
 *
 * The fee fixed at purchase (`feeMinor`) is taken as paid value is redeemed:
 * after any redemption the fee taken so far is `floor(fee × paid redeemed ÷
 * paid)`, so the parts always sum to the whole fee once all paid value is
 * redeemed, whatever the order and size of the redemptions.
 */
export function splitVoucherRedemption(
  voucher: VoucherValue & {
    readonly status: VoucherStatus;
    readonly feeMinor: number;
    readonly feeTakenMinor: number;
  },
  amountMinor: number,
  now: Date,
): VoucherRedemptionSplit | VoucherRedeemRefusal {
  if (voucher.status !== 'active') return 'not_active';
  const balance = voucherBalance(voucher, now);
  if (balance.redeemableMinor === 0) return 'nothing_left';
  if (!Number.isInteger(amountMinor) || amountMinor < 1 || amountMinor > balance.redeemableMinor) {
    return 'over_balance';
  }
  const fromPaidMinor = Math.min(amountMinor, balance.paidLeftMinor);
  const fromPromoMinor = amountMinor - fromPaidMinor;
  const paidRedeemedAfter = Math.min(voucher.redeemedMinor, voucher.paidMinor) + fromPaidMinor;
  const feeAfter = Number(
    (BigInt(voucher.feeMinor) * BigInt(paidRedeemedAfter)) / BigInt(voucher.paidMinor),
  );
  const feeMinor = Math.max(0, Math.min(fromPaidMinor, feeAfter - voucher.feeTakenMinor));
  return {
    fromPaidMinor,
    fromPromoMinor,
    feeMinor,
    payoutMinor: fromPaidMinor - feeMinor,
    exhausts: amountMinor === balance.redeemableMinor,
  };
}

/**
 * What a refund gives back: the paid value not yet redeemed or refunded.
 * Promotional value is never money, so it is never refunded.
 */
export function voucherRefundableMinor(
  value: VoucherValue & { readonly status: VoucherStatus },
): number {
  if (value.status !== 'active') return 0;
  return Math.max(
    0,
    value.paidMinor - Math.min(value.redeemedMinor, value.paidMinor) - value.refundedMinor,
  );
}

/* ------------------------------------------------- holds and refund asks */

/**
 * Why a voucher is held (TASK-338, the gift rule of PRD §12 q467). A card
 * dispute on its charge holds it (`dispute`): no code, no redemption, no
 * refund and no payout while the bank decides. A dispute that is won lifts
 * the hold; one that is lost leaves it for good (`charged_back`).
 *
 * This is **not** a value of `VOUCHER_STATUSES`: the phone app already
 * installed reads a voucher's status against that list, and a status it does
 * not know would fail every voucher it reads. The hold is a column of its own
 * and reaches a buyer through `VoucherStandingListSchema`.
 */
export const VOUCHER_HOLDS = ['dispute', 'charged_back'] as const;
export const VoucherHoldSchema = z.enum(VOUCHER_HOLDS);
export type VoucherHold = z.infer<typeof VoucherHoldSchema>;

/** A buyer's ask for a refund, and what an administrator made of it. */
export const VOUCHER_REFUND_REQUEST_STATUSES = ['open', 'approved', 'declined'] as const;
export const VoucherRefundRequestStatusSchema = z.enum(VOUCHER_REFUND_REQUEST_STATUSES);
export type VoucherRefundRequestStatus = z.infer<typeof VoucherRefundRequestStatusSchema>;

export const VOUCHER_REFUND_ASK_REFUSALS = [
  'closed',
  'not_active',
  'on_hold',
  'nothing_to_refund',
  'too_late',
  'already_asked',
] as const;
export type VoucherRefundAskRefusal = (typeof VOUCHER_REFUND_ASK_REFUSALS)[number];

/**
 * Whether a buyer may ask for a refund now. One rule for the wallet's button
 * and for the route behind it. The window is the platform's
 * (`voucher.rules.refundRequestDays`), counted from the purchase; with no
 * rule, or none stating a window, asking is closed.
 */
export function voucherRefundAskVerdict(
  voucher: VoucherValue & {
    readonly status: VoucherStatus;
    readonly hold: VoucherHold | null;
    readonly createdAt: Date;
    /** An ask already waiting for its answer. */
    readonly asked: boolean;
  },
  rules: Pick<VoucherRules, 'refundRequestDays'> | null,
  now: Date,
): 'ok' | VoucherRefundAskRefusal {
  const days = rules?.refundRequestDays;
  if (days === undefined) return 'closed';
  if (voucher.status !== 'active') return 'not_active';
  if (voucher.hold !== null) return 'on_hold';
  if (voucherRefundableMinor(voucher) === 0) return 'nothing_to_refund';
  if (voucher.asked) return 'already_asked';
  if (now.getTime() > voucher.createdAt.getTime() + days * DAY_MS) return 'too_late';
  return 'ok';
}

/* -------------------------------------------------------------------- wire */

export const VoucherOfferSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    kind: VoucherKindSchema,
    title: z.string(),
    finePrint: z.string(),
    paidMinor: z.int().min(1),
    faceMinor: z.int().min(1),
    currency: CurrencyCodeSchema,
    promoEndsAt: IsoDateTimeSchema.nullable(),
    quantityCap: z.int().min(1).nullable(),
    soldCount: z.int().min(0),
    status: VoucherOfferStatusSchema,
    /** The reviewer's words on a rejection, for the merchant. */
    reviewNote: z.string().nullable(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type VoucherOffer = z.infer<typeof VoucherOfferSchema>;

export const VoucherOfferListSchema = z
  .object({ rules: VoucherRulesSchema.nullable(), items: z.array(VoucherOfferSchema) })
  .strict();
export type VoucherOfferList = z.infer<typeof VoucherOfferListSchema>;

/** `POST /admin/voucher-offers/:id/decision`. A rejection says why. */
export const VoucherOfferDecisionSchema = z
  .object({ approve: z.boolean(), note: z.string().trim().max(500).optional() })
  .strict()
  .refine((body) => body.approve || (body.note ?? '').length > 0, {
    message: 'Say why, so the business can fix it.',
    path: ['note'],
  });
export type VoucherOfferDecision = z.infer<typeof VoucherOfferDecisionSchema>;

/** Whether an offer can be bought right now. */
export function voucherOfferOnSale(
  offer: Pick<VoucherOffer, 'status' | 'quantityCap' | 'soldCount' | 'promoEndsAt'>,
  now: Date,
): boolean {
  if (offer.status !== 'approved') return false;
  if (offer.quantityCap !== null && offer.soldCount >= offer.quantityCap) return false;
  // A deal is not sold once its promotional value has ended: it would be a certificate at a deal's name.
  return offer.promoEndsAt === null || new Date(offer.promoEndsAt).getTime() > now.getTime();
}

/* -------------------------------------------------- buying and redeeming */

/**
 * The discount of a deal, in whole percent, rounded down; 0 for a gift
 * certificate. The one figure a buyer compares offers by, on the web and on
 * the phone.
 */
export function voucherSavingPercent(paidMinor: number, faceMinor: number): number {
  if (faceMinor <= 0 || paidMinor >= faceMinor) return 0;
  return Math.floor(((faceMinor - paidMinor) * 100) / faceMinor);
}

/** What a buyer sees of an offer on sale. */
export const VoucherOnSaleSchema = z
  .object({
    offerId: IdSchema,
    businessId: IdSchema,
    kind: VoucherKindSchema,
    title: z.string(),
    finePrint: z.string(),
    paidMinor: z.int().min(1),
    faceMinor: z.int().min(1),
    currency: CurrencyCodeSchema,
    promoEndsAt: IsoDateTimeSchema.nullable(),
    /** How many are left under the cap; `null` with no cap. */
    remaining: z.int().min(0).nullable(),
  })
  .strict();
export type VoucherOnSale = z.infer<typeof VoucherOnSaleSchema>;

export const VoucherBalanceSchema = z
  .object({
    paidLeftMinor: z.int().min(0),
    promoLeftMinor: z.int().min(0),
    redeemableMinor: z.int().min(0),
    promoExpired: z.boolean(),
  })
  .strict();

/** A voucher as its buyer sees it. Never the code: that is revealed on its own. */
export const VoucherSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    kind: VoucherKindSchema,
    title: z.string(),
    finePrint: z.string(),
    paidMinor: z.int().min(1),
    faceMinor: z.int().min(1),
    currency: CurrencyCodeSchema,
    promoEndsAt: IsoDateTimeSchema.nullable(),
    status: VoucherStatusSchema,
    redeemedMinor: z.int().min(0),
    refundedMinor: z.int().min(0),
    balance: VoucherBalanceSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type Voucher = z.infer<typeof VoucherSchema>;

export const VoucherListSchema = z.object({ items: z.array(VoucherSchema) }).strict();

/** A buyer's ask as the buyer sees it. */
export const VoucherRefundRequestSchema = z
  .object({
    id: IdSchema,
    status: VoucherRefundRequestStatusSchema,
    /** The paid value unspent when it was asked; what is refunded is what is unspent when it is approved. */
    amountMinor: z.int().min(0),
    /** The administrator's words on a refusal. */
    decisionNote: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    decidedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type VoucherRefundRequest = z.infer<typeof VoucherRefundRequestSchema>;

/**
 * `GET /me/vouchers/standing` — what `VoucherSchema` does not say about each
 * of a buyer's vouchers: whether it is held, the newest refund ask, and
 * whether one may be made now. A read of its own, so the voucher shape the
 * installed phone app parses is unchanged.
 */
export const VoucherStandingSchema = z
  .object({
    voucherId: IdSchema,
    hold: VoucherHoldSchema.nullable(),
    refundRequest: VoucherRefundRequestSchema.nullable(),
    mayAskRefund: z.boolean(),
    /** What an ask made now would be for. */
    refundableMinor: z.int().min(0),
  })
  .strict();
export type VoucherStanding = z.infer<typeof VoucherStandingSchema>;

export const VoucherStandingListSchema = z
  .object({ items: z.array(VoucherStandingSchema) })
  .strict();
export type VoucherStandingList = z.infer<typeof VoucherStandingListSchema>;

/** Which sold vouchers an administrator lists. */
export const ADMIN_VOUCHER_VIEWS = ['refund_requests', 'money_owed', 'held', 'recent'] as const;
export const AdminVoucherViewSchema = z.enum(ADMIN_VOUCHER_VIEWS);
export type AdminVoucherView = z.infer<typeof AdminVoucherViewSchema>;

/** `GET /admin/vouchers` — a sold voucher with its money. Names nobody. */
export const AdminVoucherSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    kind: VoucherKindSchema,
    title: z.string(),
    currency: CurrencyCodeSchema,
    paidMinor: z.int().min(1),
    faceMinor: z.int().min(1),
    redeemedMinor: z.int().min(0),
    refundedMinor: z.int().min(0),
    status: VoucherStatusSchema,
    hold: VoucherHoldSchema.nullable(),
    /** What a refund would give back now; 0 while held. */
    refundableMinor: z.int().min(0),
    /** Closed as refunded, but the money has not gone back: Refund retries it. */
    refundOwed: z.boolean(),
    /** Redemptions whose transfer to the business has not gone out. */
    unpaidRedemptions: z.int().min(0),
    /** The buyer's ask still waiting for an answer. */
    refundRequest: VoucherRefundRequestSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminVoucher = z.infer<typeof AdminVoucherSchema>;

export const AdminVoucherListSchema = z.object({ items: z.array(AdminVoucherSchema) }).strict();
export type AdminVoucherList = z.infer<typeof AdminVoucherListSchema>;

/** `POST /admin/vouchers/refund-requests/:requestId/decision`. A refusal says why. */
export const VoucherRefundDecisionSchema = z
  .object({ approve: z.boolean(), note: z.string().trim().max(500).optional() })
  .strict()
  .refine((body) => body.approve || (body.note ?? '').length > 0, {
    message: 'Say why, so the buyer knows.',
    path: ['note'],
  });
export type VoucherRefundDecision = z.infer<typeof VoucherRefundDecisionSchema>;

/** `POST /voucher-offers/:offerId/purchase` — what the browser confirms the payment with. */
export const VoucherPurchaseSchema = z
  .object({
    voucherId: IdSchema,
    status: z.enum(['pending', 'requires_action', 'succeeded', 'cancelled']),
    clientSecret: z.string().nullable(),
  })
  .strict();
export type VoucherPurchase = z.infer<typeof VoucherPurchaseSchema>;

/** `POST /me/vouchers/:id/code` — a fresh code; the one before it stops working. */
export const VoucherCodeSchema = z.object({ code: z.string().min(1) }).strict();

/** `POST /businesses/:id/vouchers/check` and `…/redeem`. The code travels in the body, never the address. */
export const VoucherCheckRequestSchema = z
  .object({ code: z.string().trim().min(1).max(40) })
  .strict();
export const VoucherRedeemRequestSchema = z
  .object({
    code: z.string().trim().min(1).max(40),
    amountMinor: z.int().min(1).max(1_000_000_000),
  })
  .strict();

/** What the counter sees: enough to decide how much to redeem, and nothing about the buyer. */
export const VoucherAtCounterSchema = z
  .object({
    voucherId: IdSchema,
    kind: VoucherKindSchema,
    title: z.string(),
    finePrint: z.string(),
    currency: CurrencyCodeSchema,
    status: VoucherStatusSchema,
    promoEndsAt: IsoDateTimeSchema.nullable(),
    balance: VoucherBalanceSchema,
  })
  .strict();
export type VoucherAtCounter = z.infer<typeof VoucherAtCounterSchema>;

export const VoucherRedemptionSchema = z
  .object({
    redemptionId: IdSchema,
    amountMinor: z.int().min(1),
    fromPaidMinor: z.int().min(0),
    fromPromoMinor: z.int().min(0),
    /** What the business is paid for it. */
    payoutMinor: z.int().min(0),
    /** False while the transfer has not gone out; it is retried. */
    paidOut: z.boolean(),
    voucher: VoucherAtCounterSchema,
  })
  .strict();
export type VoucherRedemption = z.infer<typeof VoucherRedemptionSchema>;

export const VOUCHER_REFUSALS = [
  'not_found',
  'not_open',
  'not_on_sale',
  'sold_out',
  'not_payable',
  'not_priced',
  'payments_unavailable',
  'payment_failed',
  'payment_pending',
  ...VOUCHER_REDEEM_REFUSALS,
  'nothing_to_refund',
  'refund_failed',
  'refund_not_open',
  'refund_request_decided',
] as const;
export type VoucherRefusal = (typeof VOUCHER_REFUSALS)[number];
