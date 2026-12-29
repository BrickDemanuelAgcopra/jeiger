/**
 * Commerce — billing, the ledger, subscriptions, Connect and the finance
 * console (`PAY-1`, `PLAN-3`, `MON-2`, `MON-5`).
 *
 * PDD §5.2 gives one table in five lines:
 *
 * ```sql
 * transactions(id, type, payer_id, payee_id, event_id NULL, gift_id NULL, amount,
 *              fee_amount, currency, provider, provider_ref, status, created_at)
 * ```
 *
 * and PDD §13 gives the rules around it: "every money movement is a
 * `transactions` row", "all charges record `fee_amount` for attribution",
 * "receipts validated server-side; entitlements updated on webhook". This file
 * is the vocabulary all of that is written in. The amounts themselves are
 * `fees.ts`; what is here is *what moved, between whom, and in what state*.
 *
 * ## Four rules
 *
 * **1. One subscription vocabulary, not two.** `plans.ts` already fixes
 * `SUBSCRIPTION_STATUSES` (`trialing | active | grace | past_due | cancelled |
 * expired`) and states which of them entitle. `billing_subscriptions` uses the
 * *same* enum rather than mirroring Stripe's, and {@link subscriptionStatusFromStripe}
 * is the single translation. Two vocabularies would mean an account whose
 * commerce row says one thing and whose entitlement row says another, and the
 * bug would show up as a capability that is granted or withheld for reasons
 * nobody can reconstruct.
 *
 * **2. `commerce` never writes `user_subscriptions`.** That table belongs to
 * `modules/entitlement` and this module reaches it through a port
 * (`SUBSCRIPTION_WRITER`). {@link ProviderSubscriptionState} is the shape that
 * crosses that boundary: everything the entitlement side needs to write a row,
 * and not one Stripe identifier more.
 *
 * **3. Every amount is integer minor units, and a `surface` and a `stream`
 * travel with it.** `MON-5` wants revenue "by stream/region/plan/surface" and
 * feature map §39 wants "attribution (originating surface)", so both are
 * columns on `transactions` rather than something a later prompt reconstructs
 * from a join.
 *
 * **4. A refund is a new row, never an edit.** CLAUDE.md forbids mutating
 * ledger rows; the parent's `status` advances to `refunded` or
 * `partially_refunded`, the money is a second row of type `refund` pointing at
 * the first, and the sum of a parent's refunds can never exceed it — a database
 * constraint, not a service's memory.
 *
 * ## What ships empty
 *
 * `coupons` and `fee_schedule` both ship with no rows, for the reason
 * `entitlements` does (PRD §12 question 33): a discount and a commission are
 * commercial decisions. So is every `billing.*` value that is one — see
 * `config-keys.ts`.
 */

import { z } from 'zod';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
  MinorUnitsSchema,
} from './primitives.js';
import { AdUpgradePromptIdSchema } from './ad-tracking.js';
import { FeeStreamSchema } from './fees.js';
import { FreeGrantSchema } from './organizer-pricing.js';
import { SubscriptionStatusSchema, type SubscriptionStatus } from './plans.js';

/*
 * ---------------------------------------------------------------------------
 * The ledger
 * ---------------------------------------------------------------------------
 */

/**
 * `transactions.type` — what the movement was for.
 *
 * PDD §5.2 gives the column and no values, so the set is derived from `MON-2`'s
 * launch streams and feature map §28's money rows, one type per thing a person
 * or a business can actually be charged for, plus the four that are not a sale:
 * `refund`, `chargeback`, `payout` and `adjustment`.
 *
 * It is deliberately *not* the same list as `FEE_STREAMS`. A stream is what the
 * platform *earns from*; a type is what the movement *is*. `payout` has no
 * stream (JEIGER earns nothing by paying a venue), and `ad_spend` and
 * `page_upgrade` share the platform's own stream but are different movements.
 */
export const TRANSACTION_TYPES = [
  /** A plan charge — `PLAN-3`'s renewals and upgrades. P26. */
  'subscription',
  /** `PAY-2`'s SuperSwipe/Spotlight/Note packs and coins. P68. */
  'consumable',
  /** `HOME-5` "Gift this". P76. */
  'gift',
  /** `CS-8` cost-share settlement and the `PAY-3` RPS-loser charge. P77. */
  'settlement',
  /** `RSVP-4` paid tickets. P86. */
  'ticket',
  /** `RSVP-5` membership dues. P103. */
  'dues',
  /** `RSVP-5` a gift to a fundraising campaign. P103b. */
  'donation',
  /** `RST-8` a no-show or late-cancellation fee a venue charged a guest. TASK-330. */
  'reservation_fee',
  /** `PAY-4` a merchant voucher (deal or gift certificate) a person bought. TASK-338. */
  'voucher',
  /** `EVT-4` venue deposit / booking. P44. */
  'venue_booking',
  /** `ADS-1` campaign spend. P79. */
  'ad_spend',
  /** `PAGE-1` page upgrade packages. P82. */
  'page_upgrade',
  /** `RPS-8` cosmetics and coins. P102. */
  'virtual_goods',
  /** `ADS-2` / `EVT-10` boosts and spotlights bought outside a plan. P87. */
  'boost',
  /** `MON-3` metered API calls past the tier. P91. */
  'api_overage',
  /**
   * `MON-3` a Certified Partner Program member's monthly statement: the
   * membership and the net referral commission, one charge (TASK-106b, PRD §12
   * q1103).
   */
  'partner_statement',
  /**
   * `MON-3` a data licence's fee: an export's once, a feed's per period it is
   * in force, at the price its accepted terms fix (TASK-106j, ADR-168).
   */
  'data_licence',
  /**
   * `MON-4` an SDK licence's monthly invoice or its rev-share statement, one
   * charge each, on stream `sdk_licence` or `sdk_rev_share` (TASK-107d,
   * ADR-173).
   */
  'sdk_licence',
  /**
   * `RST-3` a food order a provider reported as coming from a JEIGER referral.
   * P98a. `amount` is the order's subtotal and `feeAmount` JEIGER's commission
   * on it; no money moves through JEIGER, so it is recorded `pending` until the
   * provider's statement settles or fails it (TASK-106i, q882, q1159).
   */
  'order',
  /**
   * `TRN-5` one player's share of a paid tournament entry (TASK-244c), on
   * stream `tournament_entry_fee`, the organizer as payee and paid out after
   * the tournament ends (PRD §12 q1357).
   */
  'tournament_entry',
  /**
   * `TRN-5` an organizer's bill for the platform fees of a tournament's offline
   * entries (TASK-244h, PRD §12 q1363): charged off-session on their saved card
   * after the tournament ends, on stream `tournament_entry_fee`, all of it the
   * platform's.
   */
  'tournament_fee_bill',

  // The four that are not a sale.
  /** Money returned. Always points at a parent; never edits it (rule 4). */
  'refund',
  /** Money taken back by the card network. `charge.dispute.*`. */
  'chargeback',
  /** Money sent out through Connect. Has a payee and no stream. */
  'payout',
  /** A manual correction from the finance console. Always audited. */
  'adjustment',
] as const;
export const TransactionTypeSchema = z.enum(TRANSACTION_TYPES);
export type TransactionType = z.infer<typeof TransactionTypeSchema>;

/** The types that return money rather than take it. Their sign is the caller's problem, not the column's. */
export const REVERSING_TRANSACTION_TYPES: readonly TransactionType[] = ['refund', 'chargeback'];

/**
 * `transactions.status`.
 *
 * A small machine, because a payment genuinely has intermediate states: Stripe
 * answers `requires_action` for 3-D Secure and `processing` for a bank debit,
 * and a row that jumped straight from nothing to `succeeded` would make "why is
 * this order stuck" unanswerable.
 *
 * `refunded` and `partially_refunded` are states of the *parent*, set when a
 * child `refund` row settles. They are the one place the ledger's status column
 * is written by something other than the movement it describes, which is why
 * {@link refundedStatusFor} states the rule in one place.
 */
export const TRANSACTION_STATUSES = [
  'pending',
  'requires_action',
  'succeeded',
  'failed',
  'cancelled',
  'partially_refunded',
  'refunded',
  'disputed',
  'reversed',
] as const;
export const TransactionStatusSchema = z.enum(TRANSACTION_STATUSES);
export type TransactionStatus = z.infer<typeof TransactionStatusSchema>;

/**
 * The allowed transitions, in full.
 *
 * Total, so both "may this happen" and "what may happen next" are answerable
 * from one table, and every forbidden pair is enumerable by a test rather than
 * discovered in production. The shape `EVENT_TRANSITIONS` and
 * `CASE_TRANSITIONS` already use.
 *
 * Three properties worth reading off it: a `failed` charge is terminal (a retry
 * is a *new* PaymentIntent and therefore a new row — otherwise dunning attempt
 * three would overwrite the evidence of attempts one and two); `disputed` can
 * go either way, because a dispute that is won leaves the original charge
 * standing; and nothing leaves `refunded` or `reversed`.
 */
export const TRANSACTION_TRANSITIONS: Readonly<
  Record<TransactionStatus, readonly TransactionStatus[]>
> = {
  pending: ['requires_action', 'succeeded', 'failed', 'cancelled'],
  requires_action: ['succeeded', 'failed', 'cancelled'],
  succeeded: ['partially_refunded', 'refunded', 'disputed'],
  failed: [],
  cancelled: [],
  partially_refunded: ['partially_refunded', 'refunded', 'disputed'],
  refunded: [],
  disputed: ['succeeded', 'reversed'],
  reversed: [],
};

export function canTransitionTransaction(from: TransactionStatus, to: TransactionStatus): boolean {
  return TRANSACTION_TRANSITIONS[from].includes(to);
}

/**
 * What a parent's status becomes when `refunded` of its `amount` has come back.
 *
 * One function rather than a comparison at three call sites, because the
 * boundary case — a refund of the full amount issued in two parts — is the one
 * that gets written wrong, and it must land on `refunded` rather than staying
 * `partially_refunded` for ever.
 */
export function refundedStatusFor(amount: number, refunded: number): TransactionStatus {
  if (refunded <= 0) return 'succeeded';
  return refunded >= amount ? 'refunded' : 'partially_refunded';
}

/**
 * `transactions.surface` — feature map §39's "attribution (originating
 * surface)" and `MON-5`'s "by … surface".
 *
 * Neither document enumerates it, so this is the smallest set in which every
 * place a JEIGER user can start spending money has a name. It is a *product*
 * surface rather than a platform: "which screen sold this" is the question
 * `MON-5`'s dashboard asks, and the platform is already knowable from the
 * client that called. Recorded as a PRD §12 open question.
 */
export const COMMERCE_SURFACES = [
  /** `HOME-*` — the masonry home feed. */
  'home_masonry',
  'search',
  'business_page',
  'product_page',
  /** An event page, an invitation form or a cost-share settlement. */
  'event',
  /** `DATE-*` — the swipe feed, Liked You, a match. */
  'dating',
  /** The business/organizer dashboard. */
  'dashboard',
  /** A dedicated plan or checkout screen. */
  'checkout',
  /** A Super Admin acting on somebody's behalf. Always audited. */
  'admin',
  /** The public API (`MON-3`). */
  'api',
  /** A renewal, a dunning retry, a scheduled settlement — nobody was on a screen. */
  'system',
] as const;
export const CommerceSurfaceSchema = z.enum(COMMERCE_SURFACES);
export type CommerceSurface = z.infer<typeof CommerceSurfaceSchema>;

/** Who processed the movement. `internal` is an `adjustment` with no processor. */
export const PAYMENT_PROVIDERS = ['stripe', 'apple', 'google', 'internal'] as const;
export const PaymentProviderSchema = z.enum(PAYMENT_PROVIDERS);
export type PaymentProvider = z.infer<typeof PaymentProviderSchema>;

/**
 * What {@link LedgerPort.record} is given — one money movement, completely.
 *
 * `feeAmount` is not optional. PDD §13: "All charges record `fee_amount` for
 * attribution", and a nullable column would make "revenue we have not attributed"
 * indistinguishable from "revenue with no fee". A stream with no
 * `fee_schedule` row records `0`, which the finance console shows as exactly
 * what it is.
 */
export const LedgerEntryInputSchema = z
  .object({
    type: TransactionTypeSchema,
    /** The account or business that paid. `null` for a payout JEIGER initiates. */
    payerId: IdSchema.nullish(),
    /** Who received it — a business, an organizer, a venue. `null` when JEIGER did. */
    payeeId: IdSchema.nullish(),
    eventId: IdSchema.nullish(),
    giftId: IdSchema.nullish(),
    /** Gross, in minor units. Never negative — see {@link REVERSING_TRANSACTION_TYPES}. */
    amount: MinorUnitsSchema.nonnegative(),
    /** JEIGER's take, in minor units. `0` where no `fee_schedule` row applied. */
    feeAmount: MinorUnitsSchema.nonnegative(),
    /** Sales/VAT charged on top, in minor units. */
    taxAmount: MinorUnitsSchema.nonnegative().default(0),
    currency: CurrencyCodeSchema,
    /** `null` for a movement no stream earns from — a payout, an adjustment. */
    stream: FeeStreamSchema.nullish(),
    surface: CommerceSurfaceSchema,
    /** Where the payer was, for `MON-5`'s regional split. */
    region: CountryCodeSchema.nullish(),
    /** The plan in force, for `MON-5`'s plan split. */
    planId: IdSchema.nullish(),
    provider: PaymentProviderSchema,
    /** The processor's own id — `pi_…`, `re_…`, `po_…`. Unique per provider. */
    providerRef: z.string().trim().min(1).max(255).nullish(),
    status: TransactionStatusSchema,
    /** Set on `refund` and `chargeback` rows; refused on every other type. */
    parentTransactionId: IdSchema.nullish(),
    /** The `fee_schedule` row that priced this, for "why was I charged this". */
    feeScheduleId: IdSchema.nullish(),
    /**
     * P92a · the partner whose `fee_schedule` row priced this, copied from that
     * row. `null` means no partner — every row until `MON-4`'s registry exists.
     */
    partnerId: IdSchema.nullish(),
    /**
     * TASK-107b · the white-label brand the movement went through (ADR-170):
     * the paying account's home brand, else the request's brand, else `null`
     * — the core. Filled by the ledger when the caller leaves it out.
     */
    brandId: IdSchema.nullish(),
    /** Free-form, small, never rendered as HTML. */
    metadata: z.record(z.string(), z.string().max(500)).default({}),
  })
  .strict()
  .refine((entry) => entry.feeAmount <= entry.amount, {
    message: 'A fee cannot exceed the amount it is taken from.',
    path: ['feeAmount'],
  })
  .refine(
    (entry) =>
      (entry.parentTransactionId != null) ===
      (REVERSING_TRANSACTION_TYPES as readonly string[]).includes(entry.type),
    {
      message: 'A `refund` or `chargeback` names its parent; nothing else may.',
      path: ['parentTransactionId'],
    },
  );
export type LedgerEntryInput = z.infer<typeof LedgerEntryInputSchema>;

/** One `transactions` row, as the finance console and the purchase history render it. */
export const TransactionSchema = z
  .object({
    id: IdSchema,
    type: TransactionTypeSchema,
    payerId: IdSchema.nullable(),
    payeeId: IdSchema.nullable(),
    eventId: IdSchema.nullable(),
    giftId: IdSchema.nullable(),
    amount: MinorUnitsSchema,
    feeAmount: MinorUnitsSchema,
    taxAmount: MinorUnitsSchema,
    refundedAmount: MinorUnitsSchema,
    currency: CurrencyCodeSchema,
    stream: FeeStreamSchema.nullable(),
    surface: CommerceSurfaceSchema,
    region: CountryCodeSchema.nullable(),
    planId: IdSchema.nullable(),
    provider: PaymentProviderSchema,
    providerRef: z.string().nullable(),
    status: TransactionStatusSchema,
    parentTransactionId: IdSchema.nullable(),
    feeScheduleId: IdSchema.nullable(),
    /** P92a · see {@link LedgerEntryInputSchema}. */
    partnerId: IdSchema.nullable(),
    /** TASK-107b · see {@link LedgerEntryInputSchema}; `null` is the core. */
    brandId: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Transaction = z.infer<typeof TransactionSchema>;

/*
 * ---------------------------------------------------------------------------
 * Ledger invariants — the acceptance criterion, as a function
 * ---------------------------------------------------------------------------
 */

/** One thing that is wrong with a ledger row or a parent/child pair. */
export interface LedgerViolation {
  readonly rule: string;
  readonly detail: string;
}

/**
 * Everything that must be true of a `transactions` row and its refunds.
 *
 * The database enforces all of this with CHECK constraints and a trigger — that
 * is where it *must* live, because the ledger has more than one writer over a
 * system's life. This function is the same rules in one readable place, used by
 * the reconciliation job (which sweeps rows nobody is currently writing) and by
 * the acceptance test. Stating them twice is deliberate: a constraint says "no"
 * and a sweep says "here is the row that is wrong", and an operator needs the
 * second.
 *
 * @param children Every `refund` and `chargeback` pointing at `parent`.
 */
export function ledgerViolations(
  parent: Transaction,
  children: readonly Transaction[] = [],
): LedgerViolation[] {
  const violations: LedgerViolation[] = [];
  const add = (rule: string, detail: string): void => void violations.push({ rule, detail });

  if (parent.amount < 0) add('amount_non_negative', `amount ${parent.amount}`);
  if (parent.feeAmount < 0) add('fee_non_negative', `fee_amount ${parent.feeAmount}`);
  if (parent.feeAmount > parent.amount) {
    add('fee_within_amount', `fee_amount ${parent.feeAmount} > amount ${parent.amount}`);
  }
  if (parent.taxAmount < 0) add('tax_non_negative', `tax_amount ${parent.taxAmount}`);

  const reversing = (REVERSING_TRANSACTION_TYPES as readonly string[]).includes(parent.type);
  if (reversing !== (parent.parentTransactionId !== null)) {
    add(
      'reversal_names_parent',
      `type ${parent.type} with parent ${String(parent.parentTransactionId)}`,
    );
  }

  let returned = 0;
  for (const child of children) {
    if (child.parentTransactionId !== parent.id) {
      add('child_points_at_parent', `${child.id} points at ${String(child.parentTransactionId)}`);
      continue;
    }
    if (child.currency !== parent.currency) {
      add('currency_matches_parent', `${child.id} is ${child.currency}, parent ${parent.currency}`);
    }
    // A failed or cancelled reversal moved no money and must not count against
    // the parent — otherwise a retried refund would exhaust the balance.
    if (child.status === 'succeeded' || child.status === 'pending') returned += child.amount;
  }

  if (returned > parent.amount) {
    add('refunds_within_amount', `returned ${returned} > amount ${parent.amount}`);
  }

  const expected = refundedStatusFor(parent.amount, parent.refundedAmount);
  if (
    parent.status !== expected &&
    (parent.status === 'refunded' || parent.status === 'partially_refunded')
  ) {
    add('refund_status_matches', `status ${parent.status}, expected ${expected}`);
  }

  if (parent.refundedAmount !== returned && children.length > 0) {
    add(
      'refunded_total_matches',
      `refunded_amount ${parent.refundedAmount}, children sum ${returned}`,
    );
  }

  return violations;
}

/*
 * ---------------------------------------------------------------------------
 * Billing profiles and payment methods (`PAY-1`)
 * ---------------------------------------------------------------------------
 */

/**
 * What JEIGER keeps about a payer.
 *
 * **No card data, and no name or address.** CLAUDE.md: "no card data touches
 * JEIGER (Stripe Elements / store billing)". The brand, last four digits and
 * expiry below are the fields Stripe returns *about* a saved method and are
 * outside PCI scope; the number, CVC and billing address are not here and never
 * arrive. `stripeCustomerId` is a pointer, which is what makes the erasure
 * contributor's job a detach rather than a deletion of things JEIGER never had.
 */
export const BillingProfileSchema = z
  .object({
    userId: IdSchema,
    stripeCustomerId: z.string().nullable(),
    defaultPaymentMethodId: IdSchema.nullable(),
    /** Where the payer is, for tax and for `MON-5`. */
    country: CountryCodeSchema.nullable(),
    /** What they are billed in; `billing.default_currency` when unset. */
    currency: CurrencyCodeSchema.nullable(),
    /** A jurisdiction's registration number, when the payer supplied one. */
    taxId: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type BillingProfile = z.infer<typeof BillingProfileSchema>;

/** A saved method, in the only detail PCI permits and a client needs. */
export const PaymentMethodSchema = z
  .object({
    id: IdSchema,
    /** `card`, `sepa_debit`, `link`… Stripe's own word, passed through. */
    kind: z.string(),
    /** `visa`, `mastercard`… `null` for a method with no brand. */
    brand: z.string().nullable(),
    last4: z.string().nullable(),
    expMonth: z.int().min(1).max(12).nullable(),
    expYear: z.int().min(2000).max(2100).nullable(),
    isDefault: z.boolean(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;

/**
 * What `POST /me/billing/setup-intent` answers.
 *
 * A client secret and nothing else. It is the *only* thing that leaves the API
 * for a card to be saved, and it is scoped to one SetupIntent — Stripe Elements
 * exchanges it for a payment method directly with Stripe, so the card never
 * transits JEIGER.
 */
export const SetupIntentResponseSchema = z
  .object({
    clientSecret: z.string(),
    /** The publishable key is a `NEXT_PUBLIC_*` build value, never returned here. */
    customerId: z.string(),
  })
  .strict();
export type SetupIntentResponsePayload = z.infer<typeof SetupIntentResponseSchema>;

/*
 * ---------------------------------------------------------------------------
 * Subscriptions (`PLAN-3`)
 * ---------------------------------------------------------------------------
 */

/**
 * `PLAN-3`'s "cancellation **reasons**".
 *
 * The requirement names the field and not its values, and feature map §29 says
 * only "cancellation & reasons", so this is an ADR-033 working set: the six
 * reasons a churn survey actually distinguishes, plus `other`, which carries
 * the free-text comment. Recorded as a PRD §12 open question — a reason list is
 * a product-research decision and the wrong one produces a year of unusable
 * churn data.
 */
export const SUBSCRIPTION_CANCEL_REASONS = [
  'too_expensive',
  'not_using',
  'missing_features',
  'switched_service',
  'technical_issues',
  'temporary_break',
  'other',
] as const;
export const SubscriptionCancelReasonSchema = z.enum(SUBSCRIPTION_CANCEL_REASONS);
export type SubscriptionCancelReason = z.infer<typeof SubscriptionCancelReasonSchema>;

/**
 * How a mid-period plan change is billed.
 *
 * Stripe's three behaviours, passed through rather than renamed, because this
 * is the value that goes on the wire to Stripe and a translation layer over
 * three constants would only be a place for them to drift.
 * `billing.proration_behavior` picks the default; the request may not override
 * it, because "should this customer be credited" is a policy rather than a
 * choice a client makes.
 */
export const PRORATION_BEHAVIORS = ['create_prorations', 'none', 'always_invoice'] as const;
export const ProrationBehaviorSchema = z.enum(PRORATION_BEHAVIORS);
export type ProrationBehavior = z.infer<typeof ProrationBehaviorSchema>;

/**
 * Stripe's `Subscription.status`, mapped onto JEIGER's (rule 1).
 *
 * The two that need explaining:
 *
 * - **`past_due` → `grace` or `past_due`, and the plan decides.** `plans.grace_days`
 *   is "how long a failed renewal keeps entitling", so a subscription whose
 *   first payment failed is in `grace` while that window is open and `past_due`
 *   after it. That is the whole of feature map §29's "grace period", and it is
 *   why this function takes the window rather than being a lookup table.
 * - **`paused` → `grace`.** Feature map §29: "snooze keeps subscription". A
 *   snoozed account has not lapsed and has not cancelled; `grace` is the one
 *   status that says "still entitled, not currently billing".
 *
 * `incomplete` and `incomplete_expired` are Stripe's word for a subscription
 * whose first payment never completed. They map to `past_due` and `expired`:
 * neither entitles, which is the direction that cannot hand out a capability
 * nobody paid for.
 */
export function subscriptionStatusFromStripe(
  stripeStatus: string,
  options: { readonly graceEndsAt?: Date | null; readonly now?: Date } = {},
): SubscriptionStatus {
  const now = options.now ?? new Date();
  const inGrace = options.graceEndsAt != null && options.graceEndsAt.getTime() > now.getTime();

  switch (stripeStatus) {
    case 'trialing':
      return 'trialing';
    case 'active':
      return 'active';
    case 'past_due':
    case 'unpaid':
      return inGrace ? 'grace' : 'past_due';
    case 'paused':
      return 'grace';
    case 'canceled':
      return 'cancelled';
    case 'incomplete':
      return 'past_due';
    case 'incomplete_expired':
      return 'expired';
    default:
      // An unknown status from a future API version must not entitle. Stripe
      // adds statuses; a default of `active` would grant capabilities on the
      // strength of a word this code has never seen.
      return 'expired';
  }
}

/**
 * What crosses the `SUBSCRIPTION_WRITER` boundary into `modules/entitlement`
 * (rule 2).
 *
 * Everything the entitlement side needs to write a `user_subscriptions` row,
 * and not one identifier more: no Stripe customer, no invoice, no coupon, no
 * dunning counter. `externalId` is the provider's subscription id, which that
 * table already has a column for, and it is the key the writer upserts on —
 * so a webhook redelivered twice writes the same row twice rather than two
 * rows, which is half of "a replayed webhook is a no-op".
 */
export const ProviderSubscriptionStateSchema = z
  .object({
    userId: IdSchema,
    planId: IdSchema,
    status: SubscriptionStatusSchema,
    /** `null` for a lifetime plan and for one that will not renew again. */
    renewsAt: IsoDateTimeSchema.nullable(),
    /** When a `trialing`, `grace` or `cancelled` row stops entitling. */
    endsAt: IsoDateTimeSchema.nullable(),
    /** `web` for Stripe; P78 supplies `apple` and `google`. */
    store: z.enum(['web', 'apple', 'google', 'admin']),
    externalId: z.string().min(1),
    /**
     * TASK-324 · the one listing this subscription was bought for. Absent or
     * `null` is the account's own plan, which every listing it owns reads.
     */
    businessId: IdSchema.nullish(),
  })
  .strict();
export type ProviderSubscriptionState = z.infer<typeof ProviderSubscriptionStateSchema>;

/*
 * ---------------------------------------------------------------------------
 * Plans bought for one listing (TASK-324 · `PLAN-4`, PRD §12 q867, q1513)
 *
 * An add-on is a plan (PDD §5.3) that some other plan names in its `addons`.
 * It is bought **for a listing**, several may be held at once, and each is its
 * own subscription: cancelling one leaves the others. Its rights are read at
 * that listing and nowhere else.
 *
 * These are their own wire shapes. `BillingSubscription` is parsed strictly by
 * the phone app already on devices, so it is not widened.
 * ---------------------------------------------------------------------------
 */

/** One add-on a listing holds, or held until it ended. */
export const ListingSubscriptionSchema = z
  .object({
    id: IdSchema,
    planId: IdSchema,
    status: SubscriptionStatusSchema,
    /** When the paid period ends; the add-on stops there if it will not renew. */
    currentPeriodEnd: IsoDateTimeSchema.nullable(),
    cancelAtPeriodEnd: z.boolean(),
    currency: CurrencyCodeSchema,
    /** Whether the caller is the member whose card pays for it. */
    paidByCaller: z.boolean(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type ListingSubscription = z.infer<typeof ListingSubscriptionSchema>;

/** `GET /businesses/:id/plan-subscriptions`. */
export const ListingPlansSchema = z
  .object({
    /** The plans that may be bought for this listing, by id (prices: `GET /plans`). */
    addOnPlanIds: z.array(IdSchema),
    /** Every add-on that has not ended, newest first. */
    held: z.array(ListingSubscriptionSchema),
  })
  .strict();
export type ListingPlans = z.infer<typeof ListingPlansSchema>;

/** `POST /businesses/:id/plan-subscriptions`. */
export const ListingSubscribeInputSchema = z
  .object({
    planId: IdSchema,
    /** A saved method of the caller's; omitted means their default. */
    paymentMethodId: IdSchema.nullish(),
    couponCode: z.string().trim().min(1).max(64).nullish(),
  })
  .strict();
export type ListingSubscribeInput = z.infer<typeof ListingSubscribeInputSchema>;

/**
 * The plans that may be bought for one listing: every **active, non-default**
 * plan of the audience that an active plan of the same audience names as an
 * add-on. A plan nobody names is a base plan and stays the account's.
 */
export function listingAddOnPlanIds(
  plans: readonly {
    readonly id: string;
    readonly audience: string;
    readonly status: string;
    readonly isDefault: boolean;
    readonly addons: readonly string[];
  }[],
  audience: string,
): string[] {
  const live = plans.filter((plan) => plan.audience === audience && plan.status === 'active');
  const named = new Set(live.flatMap((plan) => plan.addons));
  return live
    .filter((plan) => !plan.isDefault && named.has(plan.id))
    .map((plan) => plan.id)
    .toSorted();
}

/** One `billing_subscriptions` row — commerce's own record beside the projection. */
export const BillingSubscriptionSchema = z
  .object({
    id: IdSchema,
    userId: IdSchema,
    planId: IdSchema,
    status: SubscriptionStatusSchema,
    stripeSubscriptionId: z.string().nullable(),
    stripeCustomerId: z.string().nullable(),
    currentPeriodStart: IsoDateTimeSchema.nullable(),
    currentPeriodEnd: IsoDateTimeSchema.nullable(),
    trialEndsAt: IsoDateTimeSchema.nullable(),
    graceEndsAt: IsoDateTimeSchema.nullable(),
    cancelAtPeriodEnd: z.boolean(),
    cancelReason: SubscriptionCancelReasonSchema.nullable(),
    cancelComment: z.string().nullable(),
    cancelledAt: IsoDateTimeSchema.nullable(),
    snoozedUntil: IsoDateTimeSchema.nullable(),
    couponId: IdSchema.nullable(),
    /** How many dunning retries have been made on the current failure. */
    dunningAttempt: z.int().nonnegative(),
    nextRetryAt: IsoDateTimeSchema.nullable(),
    currency: CurrencyCodeSchema,
    /**
     * Who bills it (P78). A store subscription is managed at the store — JEIGER
     * cannot cancel, snooze or change it — so a client shows the store's manage
     * link (`storeManageUrl`) instead of those controls.
     */
    store: z.enum(['web', 'apple', 'google']),
    storeProductId: z.string().nullable(),
    autoRenew: z.boolean(),
    /**
     * TASK-092b · a lifetime plan's purchase: held for good, never billed
     * again. A client shows no renewal date and none of the recurring
     * controls (cancel, snooze, change plan) on it.
     */
    perpetual: z.boolean(),
    /** The charge a perpetual row was bought with; `null` on a recurring row. */
    purchaseTransactionId: IdSchema.nullable(),
    /**
     * TASK-092f · how many units the price is billed at: the groups a per-group
     * plan charges for, never below its minimum; `1` on every other plan.
     */
    quantity: z.int().min(0),
    /** TASK-092f · why the row costs nothing, or `null` for a paid one. */
    freeGrant: FreeGrantSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type BillingSubscription = z.infer<typeof BillingSubscriptionSchema>;

/** `GET /me/subscriptions` — everything the account has held (P78: the phone parses it). */
export const BillingSubscriptionListSchema = z
  .object({ items: z.array(BillingSubscriptionSchema) })
  .strict();
export type BillingSubscriptionList = z.infer<typeof BillingSubscriptionListSchema>;

/** `POST /me/subscriptions`. */
export const CreateSubscriptionInputSchema = z
  .object({
    planId: IdSchema,
    /** A saved method; omitted means the billing profile's default. */
    paymentMethodId: IdSchema.nullish(),
    couponCode: z.string().trim().min(1).max(64).nullish(),
    surface: CommerceSurfaceSchema.default('checkout'),
    /**
     * TASK-092g · the "remove ads" prompt that brought the buyer here, when one
     * did. Attributed only when it is theirs, unexpired and the plan grants
     * `ads.free`; anything else is ignored, never refused — a stale prompt
     * must not cost somebody their upgrade.
     */
    adPromptId: AdUpgradePromptIdSchema.nullish(),
  })
  .strict();
export type CreateSubscriptionInput = z.infer<typeof CreateSubscriptionInputSchema>;

/**
 * `PATCH /me/subscriptions/:id` — feature map §29's "upgrades/downgrades".
 *
 * One verb for both, because the difference between them is which plan costs
 * more and the client should not have to know: `SubscriptionService` computes
 * the direction, and `billing.proration_behavior` decides how it is billed.
 */
export const ChangeSubscriptionInputSchema = z.object({ planId: IdSchema }).strict();
export type ChangeSubscriptionInput = z.infer<typeof ChangeSubscriptionInputSchema>;

/** `DELETE /me/subscriptions/:id` — `PLAN-3`'s "cancellation reasons". */
export const CancelSubscriptionInputSchema = z
  .object({
    reason: SubscriptionCancelReasonSchema,
    comment: z.string().trim().max(1_000).nullish(),
    /**
     * `false` — the default and the only one a client should normally send —
     * keeps the capability until the period the subscriber already paid for
     * ends. Immediate cancellation is the finance console's, and it refunds.
     */
    immediate: z.boolean().default(false),
  })
  .strict()
  .refine((input) => input.reason !== 'other' || (input.comment?.length ?? 0) > 0, {
    message: 'Reason `other` needs a comment; otherwise it records nothing.',
    path: ['comment'],
  });
export type CancelSubscriptionInput = z.infer<typeof CancelSubscriptionInputSchema>;

/** `POST /me/subscriptions/:id/snooze` — feature map §29's "snooze keeps subscription". */
export const SnoozeSubscriptionInputSchema = z.object({ days: z.int().min(1).max(365) }).strict();
export type SnoozeSubscriptionInput = z.infer<typeof SnoozeSubscriptionInputSchema>;

/*
 * ---------------------------------------------------------------------------
 * Coupons, trials and intro offers
 * ---------------------------------------------------------------------------
 */

/** A discount is a percentage or an amount; nothing else is expressible. */
export const COUPON_KINDS = ['pct', 'fixed'] as const;
export const CouponKindSchema = z.enum(COUPON_KINDS);
export type CouponKind = z.infer<typeof CouponKindSchema>;

/**
 * How long a discount lasts — Stripe's three durations, because the coupon is
 * mirrored there and a fourth would be one JEIGER could not apply.
 */
export const COUPON_DURATIONS = ['once', 'repeating', 'forever'] as const;
export const CouponDurationSchema = z.enum(COUPON_DURATIONS);
export type CouponDuration = z.infer<typeof CouponDurationSchema>;

export const CouponInputSchema = z
  .object({
    /** What a subscriber types. Case-folded to upper on write, so `ABC` = `abc`. */
    code: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/u, 'A coupon code is letters, digits, `-` and `_`.'),
    name: z.string().trim().min(1).max(200),
    kind: CouponKindSchema,
    /** Basis points for `pct`, minor units for `fixed` — the `fees.ts` rule. */
    value: z.int().positive().max(1_000_000),
    /** Required for `fixed`, refused for `pct`: a percentage has no currency. */
    currency: CurrencyCodeSchema.nullish(),
    duration: CouponDurationSchema,
    /** Billing periods, for `repeating`. */
    durationInPeriods: z.int().min(1).max(60).nullish(),
    /** `null` is unlimited, the `plans.ts` convention. */
    maxRedemptions: z.int().positive().nullish(),
    /** Once per account, always. A coupon redeemable twice by one person is a price change. */
    expiresAt: IsoDateTimeSchema.nullish(),
    /** Empty means every plan. */
    planIds: z.array(IdSchema).max(100).default([]),
    /** Empty means every country. */
    countries: z.array(CountryCodeSchema).max(250).default([]),
    active: z.boolean().default(true),
  })
  .strict()
  .refine((input) => (input.kind === 'fixed') === (input.currency != null), {
    message: 'A `fixed` coupon needs a currency; a `pct` coupon must not have one.',
    path: ['currency'],
  })
  .refine((input) => (input.duration === 'repeating') === (input.durationInPeriods != null), {
    message: '`durationInPeriods` belongs to `repeating` and to nothing else.',
    path: ['durationInPeriods'],
  })
  .refine((input) => input.kind !== 'pct' || input.value <= 10_000, {
    message: 'A percentage discount cannot exceed 100% (10 000 bps).',
    path: ['value'],
  });
export type CouponInput = z.infer<typeof CouponInputSchema>;

export const CouponSchema = z
  .object({
    id: IdSchema,
    code: z.string(),
    name: z.string(),
    kind: CouponKindSchema,
    value: z.int(),
    currency: CurrencyCodeSchema.nullable(),
    duration: CouponDurationSchema,
    durationInPeriods: z.int().nullable(),
    maxRedemptions: z.int().nullable(),
    redeemedCount: z.int().nonnegative(),
    expiresAt: IsoDateTimeSchema.nullable(),
    planIds: z.array(IdSchema),
    countries: z.array(CountryCodeSchema),
    active: z.boolean(),
    stripeCouponId: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Coupon = z.infer<typeof CouponSchema>;

/** Why a coupon was refused. The client renders the code; the copy is the client's. */
export const COUPON_REJECTIONS = [
  'unknown',
  'inactive',
  'expired',
  'exhausted',
  'already_redeemed',
  'wrong_plan',
  'wrong_country',
  /**
   * TASK-092c · a repeating coupon on a plan whose period is not a whole number
   * of months (weekly): Stripe counts a repeating discount in months, so the
   * coupon's periods cannot be charged exactly (PRD §12 q802).
   */
  'wrong_interval',
] as const;
export const CouponRejectionSchema = z.enum(COUPON_REJECTIONS);
export type CouponRejection = z.infer<typeof CouponRejectionSchema>;

/**
 * Apply a coupon to a price, in minor units.
 *
 * Pure and integer-only, like `applyFee`, and it floors at zero: a fixed
 * discount larger than the price makes the charge free, never negative. A
 * negative charge would be a credit, and a credit is an `adjustment`
 * transaction somebody authorised — not a rounding consequence.
 */
export function applyCoupon(coupon: Pick<Coupon, 'kind' | 'value'>, amount: number): number {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new RangeError(
      `A coupon base must be a non-negative integer of minor units, got ${amount}`,
    );
  }
  if (coupon.kind === 'fixed') return Math.max(0, amount - coupon.value);
  // Half-up on the *discount*, so the customer is never charged more than the
  // stated percentage off.
  const discount = Math.floor((amount * coupon.value * 2 + 10_000) / 20_000);
  return Math.max(0, amount - discount);
}

/*
 * ---------------------------------------------------------------------------
 * Stripe Connect (`PAY-1` payouts)
 * ---------------------------------------------------------------------------
 */

/** Who holds a payout account. Feature map §28: "Business/Organizer → Payout account". */
export const PAYOUT_ACCOUNT_OWNERS = ['business', 'user'] as const;
export const PayoutAccountOwnerSchema = z.enum(PAYOUT_ACCOUNT_OWNERS);
export type PayoutAccountOwner = z.infer<typeof PayoutAccountOwnerSchema>;

/**
 * Where an Express onboarding has got to.
 *
 * Derived from the three booleans `account.updated` carries rather than mirrored
 * from a Stripe field, because Stripe has no single status: `charges_enabled`,
 * `payouts_enabled` and `details_submitted` are independent, and an account can
 * take money while it cannot yet receive it. {@link connectStatusOf} is the one
 * place that derivation happens.
 */
export const CONNECT_ACCOUNT_STATUSES = [
  /** Created, onboarding not finished. */
  'pending',
  /** Onboarding submitted, Stripe wants more — `requirements.currently_due` is not empty. */
  'restricted',
  /** Charges and payouts both enabled. */
  'enabled',
  /** Payouts switched off by Stripe or by JEIGER. */
  'disabled',
] as const;
export const ConnectAccountStatusSchema = z.enum(CONNECT_ACCOUNT_STATUSES);
export type ConnectAccountStatus = z.infer<typeof ConnectAccountStatusSchema>;

/** The derivation in one place. See {@link CONNECT_ACCOUNT_STATUSES}. */
export function connectStatusOf(account: {
  readonly detailsSubmitted: boolean;
  readonly chargesEnabled: boolean;
  readonly payoutsEnabled: boolean;
  readonly currentlyDue: readonly string[];
}): ConnectAccountStatus {
  if (!account.detailsSubmitted) return 'pending';
  if (account.chargesEnabled && account.payoutsEnabled) return 'enabled';
  if (account.currentlyDue.length > 0) return 'restricted';
  return 'disabled';
}

export const PayoutAccountSchema = z
  .object({
    id: IdSchema,
    ownerType: PayoutAccountOwnerSchema,
    ownerId: IdSchema,
    stripeAccountId: z.string(),
    country: CountryCodeSchema,
    defaultCurrency: CurrencyCodeSchema.nullable(),
    status: ConnectAccountStatusSchema,
    chargesEnabled: z.boolean(),
    payoutsEnabled: z.boolean(),
    detailsSubmitted: z.boolean(),
    /** Stripe's `requirements.currently_due`, so the dashboard can say what is missing. */
    currentlyDue: z.array(z.string()),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type PayoutAccount = z.infer<typeof PayoutAccountSchema>;

/** Stripe's payout lifecycle, mirrored — this table is a projection of theirs. */
export const PAYOUT_STATUSES = ['pending', 'in_transit', 'paid', 'failed', 'canceled'] as const;
export const PayoutStatusSchema = z.enum(PAYOUT_STATUSES);
export type PayoutStatus = z.infer<typeof PayoutStatusSchema>;

/*
 * ---------------------------------------------------------------------------
 * Invoices and disputes
 * ---------------------------------------------------------------------------
 */

/** Stripe's invoice lifecycle, mirrored. */
export const INVOICE_STATUSES = ['draft', 'open', 'paid', 'uncollectible', 'void'] as const;
export const InvoiceStatusSchema = z.enum(INVOICE_STATUSES);
export type InvoiceStatus = z.infer<typeof InvoiceStatusSchema>;

export const InvoiceSchema = z
  .object({
    id: IdSchema,
    /** Nulled by an `AUTH-6` erasure — the document is a tax record and is kept. */
    userId: IdSchema.nullable(),
    stripeInvoiceId: z.string(),
    /** The human-readable number on the document; Stripe assigns it. */
    number: z.string().nullable(),
    status: InvoiceStatusSchema,
    amountDue: MinorUnitsSchema,
    amountPaid: MinorUnitsSchema,
    /** Feature map §28's "taxes". */
    taxAmount: MinorUnitsSchema,
    /** Feature map §28's "credits" — customer balance applied to this invoice. */
    creditAmount: MinorUnitsSchema,
    currency: CurrencyCodeSchema,
    periodStart: IsoDateTimeSchema.nullable(),
    periodEnd: IsoDateTimeSchema.nullable(),
    /**
     * The object key of the archived PDF in the private bucket, once the worker
     * has fetched it. `null` until then — see `invoice-pdf.processor.ts` for why
     * JEIGER archives Stripe's document rather than rendering its own.
     */
    pdfObjectKey: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type Invoice = z.infer<typeof InvoiceSchema>;

/** Stripe's dispute lifecycle, mirrored; feature map §28's "chargebacks". */
export const DISPUTE_STATUSES = [
  'warning_needs_response',
  'warning_under_review',
  'warning_closed',
  'needs_response',
  'under_review',
  'won',
  'lost',
] as const;
export const DisputeStatusSchema = z.enum(DISPUTE_STATUSES);
export type DisputeStatus = z.infer<typeof DisputeStatusSchema>;

/** The dispute outcomes that are final. A dispute in any other state is still work. */
export const CLOSED_DISPUTE_STATUSES: readonly DisputeStatus[] = ['warning_closed', 'won', 'lost'];

export const DisputeSchema = z
  .object({
    id: IdSchema,
    transactionId: IdSchema.nullable(),
    stripeDisputeId: z.string(),
    amount: MinorUnitsSchema,
    currency: CurrencyCodeSchema,
    reason: z.string(),
    status: DisputeStatusSchema,
    evidenceDueAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Dispute = z.infer<typeof DisputeSchema>;

/**
 * P77 · Money ▸ Disputes: a dispute with what it was raised against — the
 * charge's type, and the event or gift it paid for — so the console can say
 * "a cost-share share" or "a gift" without a second read per row.
 */
export const AdminDisputeSchema = DisputeSchema.extend({
  transactionType: TransactionTypeSchema.nullable(),
  eventId: IdSchema.nullable(),
  giftId: IdSchema.nullable(),
}).strict();
export type AdminDispute = z.infer<typeof AdminDisputeSchema>;

export const AdminDisputeListSchema = z
  .object({ items: z.array(AdminDisputeSchema), total: z.int().nonnegative() })
  .strict();
export type AdminDisputeList = z.infer<typeof AdminDisputeListSchema>;

/** P77 · Money ▸ Refunds and ▸ Payouts: a page of ledger rows of one type. */
export const AdminTransactionListSchema = z
  .object({ items: z.array(TransactionSchema), total: z.int().nonnegative() })
  .strict();
export type AdminTransactionList = z.infer<typeof AdminTransactionListSchema>;

/*
 * ---------------------------------------------------------------------------
 * Webhooks
 * ---------------------------------------------------------------------------
 */

/**
 * Who sent a webhook.
 *
 * `apple` and `google` have no handler yet — P78 is mobile billing — and they
 * are catalogued now for the reason the CDC event names were: the table they
 * key is created here, and a provider added later would otherwise need a
 * migration to be recordable at all.
 */
export const WEBHOOK_PROVIDERS = ['stripe', 'apple', 'google'] as const;
export const WebhookProviderSchema = z.enum(WEBHOOK_PROVIDERS);
export type WebhookProvider = z.infer<typeof WebhookProviderSchema>;

/**
 * What happened to a delivery.
 *
 * `duplicate` is its own outcome rather than a silent success: "a replayed
 * webhook is a no-op" is an acceptance criterion, and an operator has to be
 * able to see that a replay *was* recognised as one rather than infer it from
 * nothing having changed.
 */
export const WEBHOOK_STATUSES = [
  'received',
  'processed',
  'duplicate',
  'ignored',
  'failed',
] as const;
export const WebhookStatusSchema = z.enum(WEBHOOK_STATUSES);
export type WebhookStatus = z.infer<typeof WebhookStatusSchema>;

/**
 * The Stripe event types this module handles, from the P26 prompt:
 * `invoice.*`, `customer.subscription.*`, `payment_intent.*`,
 * `charge.dispute.*`, `account.updated`.
 *
 * Prefixes rather than an exhaustive list, because Stripe adds event types
 * within a family and a closed list would silently start ignoring a new one.
 * `payout.*` and `radar.*` are here beyond the prompt and the reason is in the
 * module README: feature map §28's finance console lists "payouts" and "fraud
 * alerts", and neither is answerable from any other event.
 *
 * Anything outside these prefixes is recorded with status `ignored` — logged,
 * never an error, because Stripe sends what the endpoint is subscribed to and
 * an unexpected type is a dashboard misconfiguration rather than a bug.
 */
export const HANDLED_STRIPE_EVENT_PREFIXES = [
  'invoice.',
  'customer.subscription.',
  'payment_intent.',
  'charge.dispute.',
  'account.updated',
  'payout.',
  'radar.',
  'review.',
] as const;

export function isHandledStripeEvent(type: string): boolean {
  return HANDLED_STRIPE_EVENT_PREFIXES.some((prefix) => type.startsWith(prefix));
}

/**
 * The event types the finance console's "fraud alerts" panel is built from.
 *
 * A read model over `webhook_events` rather than a table of its own: the
 * payload is already stored and already signature-verified, and a thirteenth
 * table whose every row is a copy of one of these would be a second thing to
 * keep in step. Recorded as a PRD §12 open question — if Radar alerts ever need
 * to be *worked* (assigned, resolved) they become cases in `modules/trust`
 * rather than rows here.
 */
export const FRAUD_ALERT_EVENT_PREFIXES = ['radar.', 'review.'] as const;

/*
 * ---------------------------------------------------------------------------
 * Finance read models (`MON-5`, feature map §28 last row)
 * ---------------------------------------------------------------------------
 */

/**
 * How a finance query is sliced. `MON-5`: "by stream/region/plan/surface"; P92a
 * adds `partner`, the fifth attribution dimension P92 names; TASK-107b adds
 * `brand`, feature map §39's "cross-brand reporting" (a brand id, or `core`).
 */
export const REVENUE_DIMENSIONS = [
  'stream',
  'region',
  'plan',
  'surface',
  'type',
  'partner',
  'brand',
] as const;
export const RevenueDimensionSchema = z.enum(REVENUE_DIMENSIONS);
export type RevenueDimension = z.infer<typeof RevenueDimensionSchema>;

/**
 * One row of the revenue breakdown.
 *
 * **GMV and net are both here, and they are different numbers.** Feature map
 * §39: "GMV vs net revenue split (e.g., dues processing charge vs platform
 * retained fee)". `gross` is everything that moved through JEIGER; `net` is
 * what JEIGER kept, which is the sum of `fee_amount`. Reporting one as the
 * other is the single most common way a marketplace overstates its revenue.
 */
export const RevenueBucketSchema = z
  .object({
    /** The dimension value — a stream, a country, a plan id, a surface, a type. */
    key: z.string(),
    currency: CurrencyCodeSchema,
    /** GMV: the sum of `amount` on successful movements. */
    gross: MinorUnitsSchema,
    /** Net: the sum of `fee_amount` — what JEIGER retained. */
    net: MinorUnitsSchema,
    /** Money returned in the window, as a positive number. */
    refunded: MinorUnitsSchema,
    /** Money lost to chargebacks in the window, as a positive number. */
    chargedBack: MinorUnitsSchema,
    tax: MinorUnitsSchema,
    count: z.int().nonnegative(),
  })
  .strict();
export type RevenueBucket = z.infer<typeof RevenueBucketSchema>;

/**
 * `GET /admin/finance/revenue` — one bucket per dimension value and currency.
 *
 * TASK-092e · the wire shape the Monetization console parses with. The route
 * has answered `{ items }` since P28 with no contracts schema beside it, and a
 * response nothing parses with drifts silently (P51).
 */
export const RevenueBreakdownSchema = z.object({ items: z.array(RevenueBucketSchema) }).strict();
export type RevenueBreakdown = z.infer<typeof RevenueBreakdownSchema>;

/**
 * Feature map §28's "MRR/ARR".
 *
 * Normalised to a month: a weekly plan counts 52/12 of its price and an annual
 * plan counts a twelfth, because MRR is a *rate* and mixing cadences without
 * normalising is how a January annual renewal looks like a 12× month. A
 * `lifetime` plan contributes **nothing** to MRR — it is not recurring revenue
 * by definition, and `PLAN-1`'s lifetime tier would otherwise inflate the
 * number permanently. It appears in `gross` on the day it is sold, like any
 * other one-off.
 */
export const RecurringRevenueSchema = z
  .object({
    currency: CurrencyCodeSchema,
    /** Monthly recurring revenue, minor units. */
    mrr: MinorUnitsSchema,
    /** `mrr × 12`. Stated rather than computed by the client, so nobody annualises twice. */
    arr: MinorUnitsSchema,
    /** Entitling subscriptions counted. */
    subscriptions: z.int().nonnegative(),
  })
  .strict();
export type RecurringRevenue = z.infer<typeof RecurringRevenueSchema>;

/** `GET /admin/finance/mrr` — one row per currency (P95: its first caller). */
export const RecurringRevenueListSchema = z
  .object({ items: z.array(RecurringRevenueSchema) })
  .strict();
export type RecurringRevenueList = z.infer<typeof RecurringRevenueListSchema>;

/**
 * Feature map §28's "reconciliation".
 *
 * Not a Stripe balance comparison — that needs the live API and belongs to the
 * nightly job P92 builds. What this answers is the question an operator asks
 * first: *is the ledger internally consistent?* Rows whose refunds exceed them,
 * rows stuck `pending` past a threshold, succeeded charges with no provider
 * reference, and disputes pointing at nothing.
 */
export const ReconciliationReportSchema = z
  .object({
    windowStart: IsoDateTimeSchema,
    windowEnd: IsoDateTimeSchema,
    /** Rows failing {@link ledgerViolations}. */
    violations: z.int().nonnegative(),
    /** `pending` for longer than the query's threshold. */
    stuckPending: z.int().nonnegative(),
    /** `succeeded` with a null `provider_ref` and a provider that is not `internal`. */
    missingProviderRef: z.int().nonnegative(),
    /** Disputes whose `transaction_id` resolved to nothing. */
    orphanDisputes: z.int().nonnegative(),
    /** Webhook deliveries in `failed`, which is work somebody has to redrive. */
    failedWebhooks: z.int().nonnegative(),
  })
  .strict();
export type ReconciliationReport = z.infer<typeof ReconciliationReportSchema>;
