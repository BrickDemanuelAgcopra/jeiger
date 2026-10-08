/**
 * A white-label brand operator's share of JEIGER's fee, and how it is paid
 * (TASK-107i · `MON-4`; feature map §39 "Brand/tenant manager (domain, theme,
 * feature set, pricing, **payment accounts**)"; ADR-171).
 *
 * ## What accrues
 *
 * Every `transactions` row carrying a brand (`brand_id`, ADR-170 §4) whose
 * money arrived — a charge that reached `succeeded`, whatever happened to it
 * since — earns the brand's operator a share of **JEIGER's fee on it**
 * (`fee_amount`), never of the price: the `brand_rev_share` `fee_schedule` row
 * keyed on the operator partner, applied to the fee and capped at it
 * ({@link brandRevShareAccrualOf}). The share is decided **once per charge**,
 * priced or not, and never re-priced.
 *
 * ## What reverses
 *
 * Each refund or lost chargeback of such a charge reverses the share of what
 * it returned, **cumulatively** ({@link brandRevShareReversalOf}): the share
 * reversed so far is always `floor(accrual × returned ÷ charge)`, so the
 * reversals of a fully returned charge sum to its accrual exactly, in whatever
 * order they are seen, and never to more.
 *
 * ## What pays
 *
 * ADR-167's arithmetic, unchanged — `affiliatePayoutOf` and
 * `affiliateBalanceOf` read any accrual/reversal entries: an accrual once it
 * is `brand.rev_share_hold_days` old, every reversal at once (carried, never
 * clawed back), nothing below `brand.rev_share_minimums[currency]`.
 */

import { z } from 'zod';

import { AffiliateBalanceSchema } from './affiliates.js';
import type { TransactionStatus } from './commerce.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Entries
 * ---------------------------------------------------------------------------
 */

/** The ADR-167 kinds, so `affiliatePayoutOf` decides a brand's payout as it does a partner's. */
export const BRAND_REV_SHARE_ENTRY_KINDS = ['accrual', 'reversal'] as const;
export const BrandRevShareEntryKindSchema = z.enum(BRAND_REV_SHARE_ENTRY_KINDS);
export type BrandRevShareEntryKind = z.infer<typeof BrandRevShareEntryKindSchema>;

/**
 * The statuses of a charge whose money arrived: `succeeded`, and every status
 * only a succeeded charge can reach (`TRANSACTION_TRANSITIONS`). A `pending`
 * charge accrues nothing yet; a `failed` or `cancelled` one never will.
 */
export const BRAND_REV_SHARE_CHARGE_STATUSES = [
  'succeeded',
  'partially_refunded',
  'refunded',
  'disputed',
  'reversed',
] as const satisfies readonly TransactionStatus[];

/**
 * The operator's share of one charge: the resolved `brand_rev_share` fee on
 * JEIGER's fee, **capped at that fee** (a fixed row or a `min` never pays the
 * operator more than JEIGER earned). `null` — no row priced it — is nothing.
 */
export function brandRevShareAccrualOf(feeMinor: number, resolvedMinor: number | null): number {
  if (!Number.isSafeInteger(feeMinor) || feeMinor < 0) {
    throw new RangeError(`A fee must be a non-negative integer of minor units, got ${feeMinor}`);
  }
  if (resolvedMinor === null) return 0;
  return Math.min(Math.max(0, Math.trunc(resolvedMinor)), feeMinor);
}

/**
 * What one more return of a charge reverses of its operator's share.
 *
 * - `accrualMinor` — the share the charge accrued;
 * - `chargeMinor` — the charge's amount;
 * - `returnedMinor` — everything returned of it **including** this return;
 * - `reversedMinor` — the share already reversed by earlier returns.
 *
 * The share reversed in total is `floor(accrual × min(returned, charge) ÷
 * charge)`; this return reverses the difference, never below zero. Integer
 * arithmetic in `bigint`, because `accrual × charge` can pass 2^53.
 */
export function brandRevShareReversalOf(input: {
  readonly accrualMinor: number;
  readonly chargeMinor: number;
  readonly returnedMinor: number;
  readonly reversedMinor: number;
}): number {
  const { accrualMinor, chargeMinor, returnedMinor, reversedMinor } = input;
  for (const [name, value] of Object.entries(input)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`${name} must be a non-negative integer, got ${value}`);
    }
  }
  if (chargeMinor === 0 || accrualMinor === 0) return 0;
  const returned = BigInt(Math.min(returnedMinor, chargeMinor));
  const target = Number((BigInt(accrualMinor) * returned) / BigInt(chargeMinor));
  return Math.max(0, target - reversedMinor);
}

/*
 * ---------------------------------------------------------------------------
 * Payouts
 * ---------------------------------------------------------------------------
 */

/** ADR-167's statuses: `pending` claimed, `paid` transferred, `failed` retried every run. */
export const BRAND_PAYOUT_STATUSES = ['pending', 'paid', 'failed'] as const;
export const BrandPayoutStatusSchema = z.enum(BRAND_PAYOUT_STATUSES);
export type BrandPayoutStatus = z.infer<typeof BrandPayoutStatusSchema>;

/** Only a `failed` payout is retried by hand (`not_retryable` otherwise). */
export function brandPayoutRetryable(status: BrandPayoutStatus): boolean {
  return status === 'failed';
}

export const BrandPayoutLineSchema = z
  .object({
    /** The charge (accrual) or the refund or chargeback (reversal) the entry was written for. */
    transactionId: IdSchema,
    kind: BrandRevShareEntryKindSchema,
    /** JEIGER's fee on the charge (accrual), or the amount returned (reversal). */
    basisMinor: MinorUnitsSchema.nonnegative(),
    amountMinor: MinorUnitsSchema.positive(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type BrandPayoutLine = z.infer<typeof BrandPayoutLineSchema>;

export const BrandPayoutSchema = z
  .object({
    id: IdSchema,
    brandId: IdSchema,
    /** The operator partner the payout was decided for. */
    partnerId: IdSchema,
    currency: CurrencyCodeSchema,
    amountMinor: MinorUnitsSchema.positive(),
    status: BrandPayoutStatusSchema,
    attempts: z.int().min(0),
    /** Why the last attempt failed: `no_payout_account`, `operator_not_active`, or Stripe's message. */
    lastError: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    paidAt: IsoDateTimeSchema.nullable(),
    lines: z.array(BrandPayoutLineSchema),
  })
  .strict();
export type BrandPayout = z.infer<typeof BrandPayoutSchema>;

export const BrandPayoutListSchema = z
  .object({ items: z.array(BrandPayoutSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type BrandPayoutList = z.infer<typeof BrandPayoutListSchema>;

/** `GET /admin/brand-payouts` — by brand and status, newest first. */
export const BrandPayoutListQuerySchema = z
  .object({
    brandId: IdSchema.optional(),
    status: BrandPayoutStatusSchema.optional(),
    after: IdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();
export type BrandPayoutListQuery = z.infer<typeof BrandPayoutListQuerySchema>;

/**
 * `GET /businesses/:id/brands/:brandId/rev-share` (and the console's
 * `/admin/brands/:brandId/rev-share`): what the operator has earned and not
 * yet been paid, per currency, whether it can be paid, and its payouts.
 */
export const BrandRevShareSchema = z
  .object({
    brandId: IdSchema,
    /** `null` while `brand.rev_share_hold_days` is unset: nothing is paid out yet. */
    holdDays: z.int().min(0).nullable(),
    /** Whether the operator has a Connect account a transfer can be sent to. */
    payoutAccountReady: z.boolean(),
    balances: z.array(AffiliateBalanceSchema),
    items: z.array(BrandPayoutSchema),
    nextAfter: IdSchema.nullable(),
  })
  .strict();
export type BrandRevShare = z.infer<typeof BrandRevShareSchema>;
