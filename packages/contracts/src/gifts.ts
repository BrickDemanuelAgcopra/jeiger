/**
 * "Gift this" — `HOME-5`, `COL-2`, `PAY-3` (gifts), `NOT-2` (gift triggers);
 * PDD §5.2 `gifts`, §13 "Gifts", §21 `gift.expiry_days`; P76 · TASK-076a;
 * ADR-084.
 *
 * PDD §13 states the flow in one line — "PaymentIntent with gift fee → `gifts`
 * row → recipient notification with redeem code → business fulfilment marks
 * redeemed → payout. Unredeemed gifts follow breakage policy after
 * `gift.expiry_days`." This file is that line as data and pure functions, so
 * the API, the three consoles and the tests state each rule once.
 *
 * ## Two machines, not one
 *
 * A gift's **status** is what the recipient can still do with it; its
 * **payout status** is whether the business has been paid for it. They are
 * separate columns because they move for different reasons at different
 * times: a redeemed gift whose transfer failed is still redeemed — the person
 * has their product — and a retry of the transfer must not look like a second
 * redemption.
 *
 * ## The code is a credential
 *
 * {@link REDEEM_CODE_LENGTH} characters of Crockford base32 is 60 bits, drawn
 * from a CSPRNG by the API ({@link redeemCodeFromBytes} maps the bytes; it
 * does not draw them). Only its SHA-256 is stored. {@link normalizeRedeemCode}
 * is what a business types it through: case, spaces, hyphens and the
 * Crockford confusables (`O`→`0`, `I`/`L`→`1`) are forgiven, anything else is
 * not a code.
 */

import { z } from 'zod';

import { PhoneNumberSchema } from './identity.js';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
  MinorUnitsSchema,
} from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Status
 * ---------------------------------------------------------------------------
 */

/**
 * `gifts.status`.
 *
 * - `pending` — recorded, the PaymentIntent not yet succeeded.
 * - `active` — paid; the recipient holds a code a business can redeem.
 * - `redeemed` — the business fulfilled it (terminal for the recipient).
 * - `expired` — unredeemed past `gift.expiry_days`; `gift.breakage_policy`
 *   decided what happened to the money.
 * - `refunded` — the sender cancelled, or an administrator refunded it.
 * - `cancelled` — the payment failed or was cancelled; nothing was taken.
 * - `disputed` — the card network opened a dispute; held, not redeemable.
 * - `charged_back` — the dispute was lost; the money is gone.
 */
export const GIFT_STATUSES = [
  'pending',
  'active',
  'redeemed',
  'expired',
  'refunded',
  'cancelled',
  'disputed',
  'charged_back',
] as const;
export const GiftStatusSchema = z.enum(GIFT_STATUSES);
export type GiftStatus = z.infer<typeof GiftStatusSchema>;

/**
 * Every allowed transition, in full (the `TRANSACTION_TRANSITIONS` shape).
 *
 * Three properties worth reading off it: nothing leaves `redeemed`, so a
 * refund after the business was paid is not a gift operation (it is a
 * finance adjustment); a `disputed` gift can go back to `active`, because a
 * won dispute leaves the charge standing; and an expired gift cannot be
 * revived, because breakage has already moved (or kept) the money.
 */
export const GIFT_TRANSITIONS: Readonly<Record<GiftStatus, readonly GiftStatus[]>> = {
  pending: ['active', 'cancelled'],
  active: ['redeemed', 'expired', 'refunded', 'disputed'],
  redeemed: [],
  expired: [],
  refunded: [],
  cancelled: [],
  disputed: ['active', 'charged_back'],
  charged_back: [],
};

export function canTransitionGift(from: GiftStatus, to: GiftStatus): boolean {
  return GIFT_TRANSITIONS[from].includes(to);
}

/** The statuses a gift can still be redeemed, cancelled or expired from. */
export const OPEN_GIFT_STATUSES: readonly GiftStatus[] = ['pending', 'active', 'disputed'];

/**
 * `gifts.payout_status` — whether the business has been paid.
 *
 * `none` until redemption; `pending` once the transfer is recorded and asked
 * of Stripe; `paid` when Stripe accepted it; `failed` when it refused, which
 * leaves the gift redeemed and the payout retryable from the console.
 */
export const GIFT_PAYOUT_STATUSES = ['none', 'pending', 'paid', 'failed'] as const;
export const GiftPayoutStatusSchema = z.enum(GIFT_PAYOUT_STATUSES);
export type GiftPayoutStatus = z.infer<typeof GiftPayoutStatusSchema>;

/**
 * Who changed a gift's status, for the append-only `gift_transitions` log.
 */
export const GIFT_TRANSITION_ACTORS = ['user', 'business', 'admin', 'system', 'provider'] as const;
export type GiftTransitionActor = (typeof GIFT_TRANSITION_ACTORS)[number];

/*
 * ---------------------------------------------------------------------------
 * Recipients
 * ---------------------------------------------------------------------------
 */

/**
 * `HOME-5`: "send product to user/email/phone"; `COL-2`: "others can 'Gift
 * this' from a shared Wishlist". A wishlist gift is addressed to the list's
 * owner, whom the sender identifies only by the list — the sender never
 * learns an id they did not already have.
 */
export const GIFT_RECIPIENT_KINDS = ['user', 'email', 'phone', 'wishlist'] as const;
export const GiftRecipientKindSchema = z.enum(GIFT_RECIPIENT_KINDS);
export type GiftRecipientKind = z.infer<typeof GiftRecipientKindSchema>;

export const GiftRecipientInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), userId: IdSchema }).strict(),
  z.object({ kind: z.literal('email'), email: z.email().max(254) }).strict(),
  z.object({ kind: z.literal('phone'), phone: PhoneNumberSchema }).strict(),
  z.object({ kind: z.literal('wishlist'), collectionId: IdSchema, itemId: IdSchema }).strict(),
]);
export type GiftRecipientInput = z.infer<typeof GiftRecipientInputSchema>;

/** `POST /gifts`. */
export const GiftCreateRequestSchema = z
  .object({
    productId: IdSchema,
    /**
     * TASK-294: the combination gifted. Required when the product has active
     * variants (`variant_required`); its price is read on the server.
     */
    variantId: IdSchema.nullish(),
    recipient: GiftRecipientInputSchema,
    /** A saved method (charged at once); absent, the answer carries a client secret. */
    paymentMethodId: IdSchema.nullish(),
  })
  .strict();
export type GiftCreateRequest = z.infer<typeof GiftCreateRequestSchema>;

/**
 * What a sender sees of the address they typed, in a list.
 *
 * The full value is sealed in the database and is never sent back: a sent
 * gift list is a screen somebody might show another person.
 */
export function maskGiftContact(kind: 'email' | 'phone', value: string): string {
  if (kind === 'email') {
    const at = value.lastIndexOf('@');
    if (at <= 0) return '•••';
    return `${value.slice(0, 1)}•••${value.slice(at)}`;
  }
  const digits = value.replace(/\D/gu, '');
  return digits.length <= 4 ? '•••' : `•••${digits.slice(-4)}`;
}

/*
 * ---------------------------------------------------------------------------
 * Money
 * ---------------------------------------------------------------------------
 */

/**
 * What the sender is charged, and what the business will be paid.
 *
 * `giftFee` is the buyer-side service fee (`gift_fee` stream) and is charged
 * on top of the price; `commission` (`commission_gift`) is taken from the
 * price when the business is paid. Both resolve through `FEE_ENGINE` for the
 * sender's region at the moment of sale and are stored on the gift, so a
 * `fee_schedule` edit between purchase and redemption does not change the
 * terms either party was shown.
 */
export interface GiftTerms {
  readonly price: number;
  readonly giftFee: number;
  readonly commission: number;
}

/** The PaymentIntent's amount. */
export function giftChargeFor(terms: Pick<GiftTerms, 'price' | 'giftFee'>): number {
  return terms.price + terms.giftFee;
}

/**
 * What the business is transferred on redemption: the price less the
 * commission, never below zero (a commission row larger than the price is a
 * configuration mistake, and a negative transfer is not a transfer).
 */
export function giftPayoutFor(terms: Pick<GiftTerms, 'price' | 'commission'>): number {
  return Math.max(0, terms.price - Math.min(terms.commission, terms.price));
}

/**
 * The refund a cancellation or refund-on-breakage returns. The price always;
 * the gift fee only when `gift.refund_rules.refundGiftFee` says so.
 */
export function giftRefundAmount(
  terms: Pick<GiftTerms, 'price' | 'giftFee'>,
  refundGiftFee: boolean,
): number {
  return terms.price + (refundGiftFee ? terms.giftFee : 0);
}

/*
 * ---------------------------------------------------------------------------
 * Rules (the config rows' shapes)
 * ---------------------------------------------------------------------------
 */

/** `gift.limits` — anti-abuse bounds on a sender (region-scoped). */
export const GiftLimitsSchema = z
  .object({
    /** Gifts one sender may buy in a UTC day. */
    perSenderPerDay: z.int().min(0).max(10_000),
    /** Gifts one sender may have open (pending, active or disputed) at once. */
    openPerSender: z.int().min(0).max(100_000),
  })
  .strict();
export type GiftLimits = z.infer<typeof GiftLimitsSchema>;

/**
 * `gift.breakage_policy` — what happens to the money of a gift nobody
 * redeemed before it expired.
 *
 * - `refund_sender` — the sender is refunded (the price, and the gift fee as
 *   `gift.refund_rules` says). The default: nothing in the documents says the
 *   platform keeps unredeemed money, and unredeemed-value law differs by
 *   jurisdiction (PRD §12).
 * - `retain` — no money moves; the gift is recorded as breakage and the
 *   finance console counts it.
 */
export const GIFT_BREAKAGE_POLICIES = ['refund_sender', 'retain'] as const;
export const GiftBreakagePolicySchema = z.enum(GIFT_BREAKAGE_POLICIES);
export type GiftBreakagePolicy = z.infer<typeof GiftBreakagePolicySchema>;

/** `gift.refund_rules` — the `HOME-5` "refund policy". */
export const GiftRefundRulesSchema = z
  .object({
    /** Whether a sender may cancel an unredeemed gift for a refund. */
    senderMayCancel: z.boolean(),
    /** Whether a refund returns the gift fee as well as the price. */
    refundGiftFee: z.boolean(),
  })
  .strict();
export type GiftRefundRules = z.infer<typeof GiftRefundRulesSchema>;

/** What breakage does to one gift, as the sweep and the lazy check both ask. */
export type BreakageOutcome =
  | { readonly kind: 'refund'; readonly amount: number }
  | { readonly kind: 'retain'; readonly amount: number };

export function breakageOutcome(
  policy: GiftBreakagePolicy,
  terms: Pick<GiftTerms, 'price' | 'giftFee'>,
  refundGiftFee: boolean,
): BreakageOutcome {
  return policy === 'refund_sender'
    ? { kind: 'refund', amount: giftRefundAmount(terms, refundGiftFee) }
    : { kind: 'retain', amount: giftChargeFor(terms) };
}

/** Whether an active gift is past its expiry at `now`. */
export function giftIsExpired(expiresAt: Date | null, now: Date): boolean {
  return expiresAt !== null && expiresAt.getTime() <= now.getTime();
}

/*
 * ---------------------------------------------------------------------------
 * The redeem code
 * ---------------------------------------------------------------------------
 */

/** Crockford base32: no `I`, `L`, `O`, `U`. */
export const REDEEM_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** Characters. 12 × 5 bits = 60 bits. */
export const REDEEM_CODE_LENGTH = 12;
/** Bytes {@link redeemCodeFromBytes} needs (it reads the first 60 bits). */
export const REDEEM_CODE_BYTES = 8;

/**
 * Map random bytes to a code. The API draws the bytes with `randomBytes`;
 * this function only encodes, so it is testable and runtime-agnostic.
 */
export function redeemCodeFromBytes(bytes: Uint8Array): string {
  if (bytes.length < REDEEM_CODE_BYTES) {
    throw new Error(`A redeem code needs ${REDEEM_CODE_BYTES} random bytes.`);
  }
  let value = 0n;
  for (let i = 0; i < REDEEM_CODE_BYTES; i += 1) value = (value << 8n) | BigInt(bytes[i] ?? 0);
  // 64 bits read; keep the top 60.
  value >>= 4n;
  let code = '';
  for (let i = 0; i < REDEEM_CODE_LENGTH; i += 1) {
    const shift = BigInt((REDEEM_CODE_LENGTH - 1 - i) * 5);
    code += REDEEM_CODE_ALPHABET[Number((value >> shift) & 31n)];
  }
  return code;
}

/**
 * A typed code in canonical form, or `null` when it cannot be a code.
 *
 * Forgives what a person does when reading a code aloud or off a phone:
 * lower case, spaces, hyphens, and Crockford's confusables. Refuses
 * everything else, so a lookup is never made for a value that cannot match.
 */
export function normalizeRedeemCode(input: string): string | null {
  const cleaned = input
    .toUpperCase()
    .replace(/[\s-]/gu, '')
    .replace(/O/gu, '0')
    .replace(/[IL]/gu, '1');
  if (cleaned.length !== REDEEM_CODE_LENGTH) return null;
  for (const char of cleaned) if (!REDEEM_CODE_ALPHABET.includes(char)) return null;
  return cleaned;
}

/** `XXXX-XXXX-XXXX`, for display. Accepts a canonical code. */
export function formatRedeemCode(code: string): string {
  return code.match(/.{1,4}/gu)?.join('-') ?? code;
}

/*
 * ---------------------------------------------------------------------------
 * Wire shapes
 * ---------------------------------------------------------------------------
 */

/** `GET /gifts/quote?productId=` — the sheet's "See fee" (feature map §39). */
export const GiftQuoteSchema = z
  .object({
    productId: IdSchema,
    productName: z.string(),
    /** TASK-294: the combination priced, and its label ("Navy / M"); absent without variants. */
    variantId: IdSchema.nullable().optional(),
    variantLabel: z.string().nullable().optional(),
    businessId: IdSchema,
    businessName: z.string(),
    currency: CurrencyCodeSchema,
    price: MinorUnitsSchema.nonnegative(),
    giftFee: MinorUnitsSchema.nonnegative(),
    total: MinorUnitsSchema.nonnegative(),
    /** `gift.expiry_days` where the sender is. */
    expiresInDays: z.int().positive(),
  })
  .strict();
export type GiftQuote = z.infer<typeof GiftQuoteSchema>;

/** How many businesses one `GET /gifts/payable-businesses` may ask about. */
export const GIFT_PAYABLE_QUERY_MAX = 60;

/**
 * `GET /gifts/payable-businesses?businessId=…` — TASK-193 (PRD §12 q1302,
 * q1304): which of these businesses can be paid for a gift, for a screen that
 * shows one shop (the product page, the phone's product screen). `null` means
 * unknown — `gift_payable_shops` is off — and, by q1304's rule, a client then
 * draws Gift this exactly as before. Only a list that leaves a business out
 * disables its Gift this.
 */
export const GiftPayableBusinessesSchema = z
  .object({ payableBusinessIds: z.array(IdSchema).max(GIFT_PAYABLE_QUERY_MAX).nullable() })
  .strict();
export type GiftPayableBusinesses = z.infer<typeof GiftPayableBusinessesSchema>;

/** `POST /gifts` answer — the P68 purchase shape. */
export const GiftPurchaseResultSchema = z
  .object({
    giftId: IdSchema,
    transactionId: IdSchema,
    status: z.enum(['pending', 'requires_action', 'succeeded', 'cancelled']),
    /** For Stripe Elements to confirm; never logged. */
    clientSecret: z.string().nullable(),
    quote: GiftQuoteSchema,
  })
  .strict();
export type GiftPurchaseResult = z.infer<typeof GiftPurchaseResultSchema>;

const giftCommon = {
  id: IdSchema,
  productId: IdSchema,
  productName: z.string(),
  businessId: IdSchema,
  businessName: z.string(),
  currency: CurrencyCodeSchema,
  status: GiftStatusSchema,
  expiresAt: IsoDateTimeSchema.nullable(),
  redeemedAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  /** TASK-294: the combination bought ("Navy / M"); absent for a product without variants. */
  variantLabel: z.string().optional(),
} as const;

/**
 * TASK-294 · what a gift list calls the thing bought: the product, and the
 * combination when there is one — "Haltered maxi dress · Navy / M".
 */
export function giftItemName(gift: {
  readonly productName: string;
  readonly variantLabel?: string | undefined;
}): string {
  return gift.variantLabel === undefined || gift.variantLabel === ''
    ? gift.productName
    : `${gift.productName} · ${gift.variantLabel}`;
}

/** `GET /me/gifts/sent` — one row. */
export const SentGiftSchema = z
  .object({
    ...giftCommon,
    price: MinorUnitsSchema.nonnegative(),
    giftFee: MinorUnitsSchema.nonnegative(),
    total: MinorUnitsSchema.nonnegative(),
    recipientKind: GiftRecipientKindSchema,
    /** A masked address or number, or the recipient's display name. */
    recipientLabel: z.string(),
    /** Whether `POST /me/gifts/:id/cancel` would be accepted now. */
    cancellable: z.boolean(),
  })
  .strict();
export type SentGift = z.infer<typeof SentGiftSchema>;

/** `GET /me/gifts/received` — one row. Never carries the code. */
export const ReceivedGiftSchema = z
  .object({
    ...giftCommon,
    price: MinorUnitsSchema.nonnegative(),
    fromWishlist: z.boolean(),
    senderName: z.string().nullable(),
  })
  .strict();
export type ReceivedGift = z.infer<typeof ReceivedGiftSchema>;

export const SentGiftListSchema = z.object({ items: z.array(SentGiftSchema) }).strict();
export const ReceivedGiftListSchema = z.object({ items: z.array(ReceivedGiftSchema) }).strict();

/**
 * `POST /me/gifts/:id/code` — a fresh code, shown once. Issuing one retires
 * the previous code (the one in the email or text).
 */
export const GiftCodeRevealSchema = z
  .object({
    giftId: IdSchema,
    code: z.string().length(REDEEM_CODE_LENGTH + 2),
    expiresAt: IsoDateTimeSchema,
  })
  .strict();
export type GiftCodeReveal = z.infer<typeof GiftCodeRevealSchema>;

/** A gift as the business that fulfils it sees it — no sender, no recipient. */
export const BusinessGiftSchema = z
  .object({
    ...giftCommon,
    price: MinorUnitsSchema.nonnegative(),
    commission: MinorUnitsSchema.nonnegative(),
    payout: MinorUnitsSchema.nonnegative(),
    payoutStatus: GiftPayoutStatusSchema,
  })
  .strict();
export type BusinessGift = z.infer<typeof BusinessGiftSchema>;

export const BusinessGiftListSchema = z
  .object({ items: z.array(BusinessGiftSchema), total: z.int().nonnegative() })
  .strict();

/** `POST /businesses/:businessId/gifts/redeem`. */
export const GiftRedeemRequestSchema = z.object({ code: z.string().min(1).max(40) }).strict();
export type GiftRedeemRequest = z.infer<typeof GiftRedeemRequestSchema>;

/** A gift as the finance console sees it. */
export const AdminGiftSchema = z
  .object({
    ...giftCommon,
    price: MinorUnitsSchema.nonnegative(),
    giftFee: MinorUnitsSchema.nonnegative(),
    commission: MinorUnitsSchema.nonnegative(),
    payout: MinorUnitsSchema.nonnegative(),
    payoutStatus: GiftPayoutStatusSchema,
    breakageAmount: MinorUnitsSchema.nonnegative(),
    region: CountryCodeSchema.nullable(),
    senderId: IdSchema.nullable(),
    recipientKind: GiftRecipientKindSchema,
    recipientUserId: IdSchema.nullable(),
    transactionId: IdSchema.nullable(),
    payoutTransactionId: IdSchema.nullable(),
    /**
     * The refund row, once one was issued. A refunded (or refund-on-breakage)
     * gift with `null` here is a refund that has not gone through yet — the
     * console says so and offers the retry.
     */
    refundTransactionId: IdSchema.nullable(),
  })
  .strict();
export type AdminGift = z.infer<typeof AdminGiftSchema>;

/**
 * Whether the finance console should offer "Refund" on a gift: an active gift
 * (close and refund), or a closed one whose policy owed a refund that was never
 * issued (retry). The API's `refundByAdmin` applies the same rule.
 */
export function giftAwaitsRefund(
  gift: Pick<AdminGift, 'status' | 'refundTransactionId' | 'transactionId' | 'breakageAmount'>,
): boolean {
  if (gift.status === 'active') return true;
  if (gift.refundTransactionId !== null || gift.transactionId === null) return false;
  return gift.status === 'refunded' || (gift.status === 'expired' && gift.breakageAmount === 0);
}

export const AdminGiftListSchema = z
  .object({
    items: z.array(AdminGiftSchema),
    total: z.int().nonnegative(),
    /** GMV (charged, in each currency) and breakage, over the filtered set. */
    totals: z.array(
      z
        .object({
          currency: CurrencyCodeSchema,
          gmv: MinorUnitsSchema.nonnegative(),
          breakage: MinorUnitsSchema.nonnegative(),
          count: z.int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();
export type AdminGiftList = z.infer<typeof AdminGiftListSchema>;
