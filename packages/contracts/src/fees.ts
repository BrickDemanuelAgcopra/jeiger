/**
 * The fee engine's vocabulary and its two pure functions (`MON-1`).
 *
 * PRD `MON-1` is a single sentence and it is the whole design:
 *
 * > Every fee (ad CPC, commission %, service fee, API overage, referral
 * > commission, gift fee, virtual-goods price) is a `fee_schedule` row keyed by
 * > `stream × region × plan × partner × effective_date`.
 *
 * PDD §5.2 gives the columns and PDD §13 gives the resolver:
 *
 * ```sql
 * fee_schedule(id, stream, region, plan_id NULL, partner_id NULL, effective_date,
 *              fee_type, value, currency, min, max, active)
 * ```
 * > `resolveFee(stream, region, planId, partnerId, at)` selects the most
 * > specific active `fee_schedule` row (partner > plan > region > global)
 * > effective on date.
 *
 * The *database* half of that lives in `apps/api`'s `monetization` module. What
 * lives here is everything that can be decided without a database, because that
 * is what a property test can hold still:
 *
 * - {@link applyFee} — what one row charges on one amount;
 * - {@link rankFeeCandidates} — which of several rows applies.
 *
 * ## Three rules, each chosen in one direction on purpose
 *
 * **1. A percentage is integer basis points, never a decimal.** CLAUDE.md's
 * money rule is "integer minor units; no float money", and a percentage stored
 * as `2.9` is a float that reaches the multiplication. `value` is therefore an
 * integer for every fee type: basis points for `pct`, minor units for `fixed`,
 * and unused for `tiered` (the ladder is in `tiers`). One column, one type, and
 * the only arithmetic in the file is integer arithmetic.
 *
 * **2. Rounding is half-up on the magnitude, and it is stated here rather than
 * left to `Math.round`.** `Math.round(-0.5)` is `-0`, so a negative amount
 * would round toward zero while a positive one rounds away — a difference that
 * shows up as a cent when a refund's fee is computed. Amounts are non-negative
 * everywhere in JEIGER, so this is defence rather than a live bug, but a money
 * function whose behaviour depends on a sign it never sees is one nobody can
 * reason about later.
 *
 * **3. `min`/`max` clamp after the calculation, and `min` wins.** A schedule
 * with `min > max` is a contradiction an administrator can write; applying
 * `max` and then `min` means the floor is what survives, which is the
 * direction that never charges *less* than the platform said it would. The
 * admin console refuses the pair on the way in as well — both, because the
 * console is not the only writer of that table over a system's life.
 *
 * ## What has no default here
 *
 * **No amount.** Not one number in this file is a fee. `fee_schedule` ships
 * empty exactly as `entitlements` does (PRD §12 question 33): a commission
 * percentage is a commercial decision, and guessing one would ship it as
 * behaviour in the one table nobody re-reads once the product looks like it
 * works. A stream with no row resolves to **no fee**, which is the reversible
 * direction — see {@link resolveFeeMissing}.
 */

import { z } from 'zod';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
  MinorUnitsSchema,
} from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Streams — what a fee is charged *for*
 * ---------------------------------------------------------------------------
 */

/**
 * The revenue streams a `fee_schedule` row may price.
 *
 * Every entry is one of `MON-2`'s launch streams or one of `MON-1`'s seven
 * named fees, and nothing else is invented. `MON-2` reads:
 *
 * > ad auction/CPC, page upgrades, consumer and organizer subscriptions,
 * > consumables, ticket/dues fees, transaction commissions (venue bookings,
 * > gifts, cost-share settlements, RPS-loser payments), gift fees
 *
 * and `MON-1` adds "API overage, referral commission, virtual-goods price".
 * Feature map §39 splits "consumer and organizer subscriptions" across three
 * audience rows (consumer, business, organizer), so they are three streams
 * here: a take-rate on an organizer's subscription is a different commercial
 * decision from one on a consumer's, and a single stream would make the two
 * inexpressible without a `plan_id` row per plan.
 *
 * `MON-3`'s and `MON-4`'s second- and third-wave streams — restaurant add-ons,
 * data licensing, SDK licensing, affiliates — are deliberately **absent**. They
 * are P91, P92, P99–P107, and a stream nothing can charge on is a value an
 * administrator can write a row for and never see applied, which is worse than
 * a key that does not exist yet.
 */
export const FEE_STREAMS = [
  /** `MON-2` "ad auction/CPC"; feature map §39 row 1. P79. */
  'ad_cpc',
  /**
   * P79 · feature map §26 "CPM/CPC". The per-thousand-impressions twin of
   * `ad_cpc`: its row's `min`/`max` are the CPM floor and ceiling a bid is
   * checked against (PRD §12 q508).
   */
  'ad_cpm',
  /** `MON-2` "page upgrades"; feature map §25. P82. */
  'page_upgrade',
  /** `MON-2` "consumer … subscriptions". P26 — this prompt. */
  'subscription_consumer',
  /** Feature map §39 "Restaurant SaaS add-ons", and the business half of §29. */
  'subscription_business',
  /** `MON-2` "organizer subscriptions"; feature map §39 "Organizer & Pro subscriptions". */
  'subscription_organizer',
  /** `MON-2` "consumables"; `PAY-2`. P68. */
  'consumables',
  /** `MON-2` "ticket … fees"; `RSVP-4`. P86. */
  'ticket_fee',
  /** `MON-2` "dues fees"; `RSVP-5`. P103. */
  'dues_fee',
  /**
   * `RSVP-5` fundraising. P103b. The donor-side fee on a gift, charged on top
   * so the organizer receives the whole gift (PRD §12 q1035). No `MON-*` line
   * names it, so it ships with no row and charges nothing until one is written.
   */
  'donation_fee',
  /**
   * `RST-8` · TASK-330. The platform's share of a no-show or late-cancellation
   * fee a venue's staff chose to charge (PRD §12 q1518). The rate is the
   * owner's: it ships with no row, and with no row no fee can be charged.
   */
  'reservation_fee',
  /**
   * `PAY-4` · TASK-338. The platform's share of a merchant voucher (a deal or a
   * gift certificate), fixed at purchase and taken as paid value is redeemed. The
   * rate is the owner's: with no row, no voucher can be sold.
   */
  'voucher_fee',
  /** `MON-2` "transaction commissions (venue bookings…)"; `EVT-4`. P44. */
  'commission_venue_booking',
  /** `MON-2` "transaction commissions (… gifts …)"; `HOME-5`. P76. */
  'commission_gift',
  /** `MON-2` "transaction commissions (… cost-share settlements …)"; `CS-8`. P77. */
  'commission_costshare',
  /** `MON-2` "transaction commissions (… RPS-loser payments)"; `PAY-3`. P77. */
  'commission_rps',
  /** `MON-1` and `MON-2` "gift fees" — the buyer-side service fee, distinct from the commission. P76. */
  'gift_fee',
  /** `MON-1` "API overage"; `MON-3` "per-call overage". P91. */
  'api_overage',
  /** `MON-1` "referral commission"; feature map §39 Certified Partner Program. P106. */
  'referral_commission',
  /**
   * Feature map §39 Certified Partner Program "pay monthly membership". P106b.
   * Priced by its row applied to a base of zero (`membershipFeeOf`): a `fixed`
   * row, or a row's `min`.
   */
  'certified_membership',
  /**
   * `MON-3` "data licensing"; feature map §39 "licensing terms". TASK-106j.
   * The fee a data licence's accepted terms fix — a negotiated price, the
   * enterprise contract line's shape (ADR-143): no `fee_schedule` row is
   * resolved for it, and the stream exists so the ledger and the revenue
   * reports can name the money (PRD §12 q1123).
   */
  'data_licence',
  /** `MON-1` "virtual-goods price"; `RPS-8`. P102. */
  'virtual_goods',
  /** Feature map §39 "Visibility boosts & profile promotion"; `ADS-2` Event Boost. P87. */
  'boost',
  /**
   * Feature map §39 "Transaction commissions & partner revenue-share (food
   * ordering/delivery …)"; `RST-3`. P98a. JEIGER's share of an order a
   * delivery, takeout or catering provider reports as having come from a
   * JEIGER referral — so a provider that reports nothing earns nothing on it.
   */
  'commission_ordering',
  /**
   * `MON-4` "partnerships/affiliates"; feature map §39 "affiliate program
   * (commission rules …)". P106c. What JEIGER pays an affiliate on a purchase
   * its link brought — a rate keyed on the partner (`partner_id`), applied to
   * the purchase and capped at it. JEIGER is the payer, so it is a cost rather
   * than revenue (PRD §12 q1110); it ships with no row and pays nothing until
   * one is written.
   */
  'affiliate_commission',
  /**
   * `MON-3` "syndicated and email ads"; feature map §39 "Email & newsletter
   * advertising". P106e. The per-thousand-sends price of a booking in an email
   * slot — a `fixed` row whose value is the price of 1 000 sends, fixed on the
   * booking when it is requested. Ships with no row: nothing is sold unpriced.
   */
  'ad_email',
  /**
   * `MON-3` "syndicated and email ads"; feature map §39 "Syndicated /
   * off-platform advertising" ("revenue-share with networks"). P106e. What a
   * network keeps of the gross it reports for a syndicated campaign — a row
   * keyed on the network (`partner_id`), capped at the gross. JEIGER is the
   * payer, as with `affiliate_commission` (PRD §12 q1126).
   */
  'ad_syndication_share',
  /**
   * `MON-4` "white-label/multi-brand"; feature map §39 "Brand/tenant manager
   * (… pricing, payment accounts)". TASK-107i. What JEIGER pays a white-label
   * brand's operator of **its own fee** on every movement the brand carries —
   * a row keyed on the operator partner (`partner_id`), applied to the
   * `fee_amount` of the brand's charge and capped at it, reversed with its
   * refund (ADR-171). JEIGER is the payer, as with `affiliate_commission`;
   * it ships with no row and pays nothing until one is written.
   */
  'brand_rev_share',
  /**
   * `MON-4` "SDK licensing"; feature map §39 "SDK license manager … usage
   * metering". TASK-107d. A licence's monthly invoice — a row keyed on the
   * licensee partner (`partner_id`) applied to **the month's metered engine
   * calls** (`api_overage`'s call-count base, so a `fixed` row is a flat
   * licence fee, a `pct` row a price per call, `min` a monthly minimum and a
   * `tiered` row a volume ladder; ADR-173). Ships with no row: nothing is
   * charged until one is written.
   */
  'sdk_licence',
  /**
   * `MON-4` "SDK licensing"; feature map §39 "revenue-share". TASK-107d.
   * JEIGER's share of the gross revenue a licensee **declares** for a month
   * (its rev-share statement) — a row keyed on the licensee partner, applied
   * to the declared gross in its currency and capped at it (ADR-173). Ships
   * with no row.
   */
  'sdk_rev_share',
  /**
   * `TRN-5` paid tournament entry (TASK-244c, PRD §12 q1359). The per-entry
   * platform fee on a player's share of a division's entry fee — absorbed by
   * the organizer or passed on to the player per tournament (`fee_payer`).
   * PDD §8.14 files it beside `MON-2`'s ticket/dues fees, but no `MON-*` line
   * names tournaments, so the catalogue says so. Ships with no row: nothing
   * is charged until the owner prices it.
   */
  'tournament_entry_fee',
] as const;
export const FeeStreamSchema = z.enum(FEE_STREAMS);
export type FeeStream = z.infer<typeof FeeStreamSchema>;

/**
 * `fee_schedule.fee_type`, verbatim from the P26 prompt: `pct | fixed | tiered`.
 */
export const FEE_TYPES = ['pct', 'fixed', 'tiered'] as const;
export const FeeTypeSchema = z.enum(FEE_TYPES);
export type FeeType = z.infer<typeof FeeTypeSchema>;

/**
 * The four dimensions a row may be keyed on, in the order PDD §13 resolves
 * them: "partner > plan > region > global".
 *
 * `global` is the absence of the other three rather than a value, so it is last
 * and matches everything. The order is not a constant in any resolver — it is
 * the `commerce.fee_schedule_ref.resolution_order` config row, which ships with
 * exactly this sequence and is passed into {@link rankFeeCandidates}. That is
 * what makes "change monetization without redeploying" (feature map §39's
 * closing rule) true of the *ladder* and not only of the amounts.
 */
export const FEE_DIMENSIONS = ['partner', 'plan', 'region', 'global'] as const;
export const FeeDimensionSchema = z.enum(FEE_DIMENSIONS);
export type FeeDimension = z.infer<typeof FeeDimensionSchema>;

/*
 * ---------------------------------------------------------------------------
 * One row
 * ---------------------------------------------------------------------------
 */

/**
 * One rung of a `tiered` ladder.
 *
 * `upTo` is the inclusive ceiling of the band in minor units, and `null` is the
 * last rung — "everything above the previous one". A ladder is **marginal**:
 * each band prices only the part of the amount that falls inside it, the way an
 * interchange table or an income-tax schedule does. The alternative — the whole
 * amount priced at the band it lands in — has a discontinuity at every
 * boundary, where one more cent of basket costs several dollars of fee, and
 * that is a thing a merchant notices and games.
 */
export const FeeTierSchema = z
  .object({
    /** Inclusive ceiling in minor units; `null` on the final, unbounded rung. */
    upTo: MinorUnitsSchema.positive().nullable(),
    /** Basis points charged on the part of the amount inside this band. */
    bps: z.int().min(0).max(1_000_000),
    /** A flat addition for this band, in minor units. */
    fixed: MinorUnitsSchema.nonnegative().default(0),
  })
  .strict();
export type FeeTier = z.infer<typeof FeeTierSchema>;

/**
 * A ladder: ascending, at most one unbounded rung, and it must be last.
 *
 * Refused rather than sorted, because a ladder an administrator wrote out of
 * order is a ladder they were reading wrong, and silently reordering it would
 * charge something nobody intended.
 */
export const FeeTiersSchema = z
  .array(FeeTierSchema)
  .min(1)
  .max(20)
  .refine(
    (tiers) => tiers.every((tier, index) => tier.upTo !== null || index === tiers.length - 1),
    { message: 'Only the last tier may be unbounded (`upTo: null`).' },
  )
  .refine(
    (tiers) =>
      tiers.every((tier, index) => {
        if (index === 0) return true;
        const previous = tiers[index - 1];
        return previous?.upTo != null && (tier.upTo === null || tier.upTo > previous.upTo);
      }),
    { message: 'Tier ceilings must ascend.' },
  );

/**
 * The write body of the fee-schedule console.
 *
 * `id`, `created_at` and `updated_by` are absent for the reason every write DTO
 * in this repository omits them: a payload that can name its own author can
 * name somebody else's.
 *
 * The three cross-field rules are here rather than in the service because they
 * are statements about what a fee *is*, and the service is not the only thing
 * that will ever build one of these:
 *
 * 1. a `pct` row has a `value` and no `tiers`; a `tiered` row is the reverse;
 * 2. `min <= max` when both are present;
 * 3. `value` is in range for its type — a percentage above 100% is possible
 *    (a penalty fee may be), but above 10 000% is a typo, so the ceiling is
 *    `1_000_000` bps and the schema says which unit it is in.
 */
export const FeeScheduleInputSchema = z
  .object({
    stream: FeeStreamSchema,
    /** ISO-3166-1 alpha-2. `null` means the row is not region-scoped. */
    region: CountryCodeSchema.nullish(),
    planId: IdSchema.nullish(),
    /**
     * A partner, in feature map §39's sense — an integration partner, a
     * certified-program member, an affiliate.
     *
     * There is no `partners` table yet (P106 builds it), so this is an opaque
     * uuid with no foreign key. A pointer to a row that does not exist yet is a
     * dimension nothing currently matches, which is the correct behaviour for a
     * partner nobody has onboarded.
     */
    partnerId: IdSchema.nullish(),
    /** The row applies from this instant. Rows are never edited in place — see the migration. */
    effectiveDate: IsoDateTimeSchema,
    feeType: FeeTypeSchema,
    /** Basis points for `pct`, minor units for `fixed`, ignored for `tiered`. */
    value: z.int().min(0).max(1_000_000).nullish(),
    tiers: FeeTiersSchema.nullish(),
    currency: CurrencyCodeSchema,
    /** Floor in minor units, applied last. */
    min: MinorUnitsSchema.nonnegative().nullish(),
    /** Ceiling in minor units. */
    max: MinorUnitsSchema.nonnegative().nullish(),
    active: z.boolean().default(true),
    /** Free text an operator can find the row by. Never rendered as a link. */
    note: z.string().trim().max(500).nullish(),
  })
  .strict()
  .refine((row) => (row.feeType === 'tiered') === (row.tiers != null), {
    message: 'A `tiered` fee needs `tiers`; every other type must not have them.',
    path: ['tiers'],
  })
  .refine((row) => row.feeType === 'tiered' || row.value != null, {
    message: 'A `pct` or `fixed` fee needs a `value`.',
    path: ['value'],
  })
  .refine((row) => row.min == null || row.max == null || row.min <= row.max, {
    message: '`min` must not exceed `max`.',
    path: ['min'],
  });
export type FeeScheduleInput = z.infer<typeof FeeScheduleInputSchema>;

/** One `fee_schedule` row as the resolver and the console see it. */
export const FeeScheduleRowSchema = z
  .object({
    id: IdSchema,
    stream: FeeStreamSchema,
    region: CountryCodeSchema.nullable(),
    planId: IdSchema.nullable(),
    partnerId: IdSchema.nullable(),
    effectiveDate: IsoDateTimeSchema,
    feeType: FeeTypeSchema,
    value: z.int().nullable(),
    tiers: z.array(FeeTierSchema).nullable(),
    currency: CurrencyCodeSchema,
    min: MinorUnitsSchema.nullable(),
    max: MinorUnitsSchema.nullable(),
    active: z.boolean(),
    note: z.string().nullable(),
    updatedBy: IdSchema.nullable(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type FeeScheduleRow = z.infer<typeof FeeScheduleRowSchema>;

/*
 * ---------------------------------------------------------------------------
 * `applyFee` — what one row charges
 * ---------------------------------------------------------------------------
 */

/**
 * Round a rational to the nearest integer, halves away from zero.
 *
 * Rule 2 in the header. Written out rather than `Math.round` so the behaviour
 * is symmetric about zero and stated where somebody auditing a cent can read
 * it. `numerator` and `denominator` are integers and `denominator` is positive,
 * so there is no float until the division — and the division is of two values
 * bounded by `Number.MAX_SAFE_INTEGER` in every realistic amount.
 */
function divideRoundHalfUp(numerator: number, denominator: number): number {
  const sign = numerator < 0 ? -1 : 1;
  const magnitude = Math.abs(numerator);
  return sign * Math.floor((magnitude * 2 + denominator) / (denominator * 2));
}

/** Basis points per whole. 100% = 10 000 bps. */
export const BASIS_POINTS = 10_000;

/** What {@link applyFee} answers: the fee, and whether a bound moved it. */
export interface AppliedFee {
  /** The fee in minor units of the row's currency. Never negative. */
  readonly feeAmount: number;
  /** The fee before `min`/`max`, for a console that wants to explain a clamp. */
  readonly rawAmount: number;
  /** Which bound changed the answer, if either did. */
  readonly clampedBy: 'min' | 'max' | null;
}

/**
 * Charge one `fee_schedule` row against one amount.
 *
 * Pure, total and integer-only. `baseAmount` is in minor units of the same
 * currency as the row — the caller establishes that, because a fee row in USD
 * applied to a EUR basket is a *resolution* bug and silently converting here
 * would hide it (`resolveFee` refuses the mismatch; see the module README).
 *
 * @param baseAmount Minor units. Non-negative; a negative base is refused
 * rather than producing a negative fee, because "a fee on a refund" is a new
 * transaction with its own sign, not a sign flip on this calculation.
 */
export function applyFee(
  row: Pick<FeeScheduleRow, 'feeType' | 'value' | 'tiers' | 'min' | 'max'>,
  baseAmount: number,
): AppliedFee {
  if (!Number.isInteger(baseAmount) || baseAmount < 0) {
    throw new RangeError(
      `A fee base must be a non-negative integer of minor units, got ${baseAmount}`,
    );
  }

  const raw = rawFeeFor(row, baseAmount);

  // Rule 3: `max` first, then `min`, so a contradictory pair resolves to the
  // floor — the direction that never undercharges.
  let amount = raw;
  let clampedBy: 'min' | 'max' | null = null;
  if (row.max !== null && row.max !== undefined && amount > row.max) {
    amount = row.max;
    clampedBy = 'max';
  }
  if (row.min !== null && row.min !== undefined && amount < row.min) {
    amount = row.min;
    clampedBy = 'min';
  }

  return { feeAmount: amount, rawAmount: raw, clampedBy };
}

/** The fee before `min`/`max`. Split out so {@link applyFee} reads as the rule it is. */
function rawFeeFor(
  row: Pick<FeeScheduleRow, 'feeType' | 'value' | 'tiers'>,
  baseAmount: number,
): number {
  switch (row.feeType) {
    case 'fixed':
      // A fixed fee does not depend on the base — including when the base is
      // zero. A zero-value order still costs the platform a Stripe request.
      return row.value ?? 0;

    case 'pct':
      return divideRoundHalfUp(baseAmount * (row.value ?? 0), BASIS_POINTS);

    case 'tiered':
      return tieredFeeFor(row.tiers ?? [], baseAmount);
  }
}

/**
 * A marginal ladder, rung by rung.
 *
 * Each rung prices only the slice of `baseAmount` inside it, and each rung's
 * percentage is rounded on its own slice rather than at the end. Rounding per
 * rung is the choice a payment processor makes and it is the one that makes a
 * ladder auditable: the console can show the arithmetic band by band and the
 * total is the sum of what it showed.
 *
 * A rung's `fixed` applies once if any part of the amount reaches that rung —
 * which is what a "plus 30¢ per transaction" rung means. An amount of zero
 * reaches no rung, so a zero basket pays nothing from a ladder; a merchant who
 * wants a floor writes `min`.
 */
function tieredFeeFor(tiers: readonly FeeTier[], baseAmount: number): number {
  let remaining = baseAmount;
  let floor = 0;
  let total = 0;

  for (const tier of tiers) {
    if (remaining <= 0) break;

    const ceiling = tier.upTo ?? Number.POSITIVE_INFINITY;
    const band = Math.min(remaining, ceiling - floor);
    if (band <= 0) continue;

    total += divideRoundHalfUp(band * tier.bps, BASIS_POINTS) + tier.fixed;
    remaining -= band;
    floor = ceiling;
  }

  return total;
}

/*
 * ---------------------------------------------------------------------------
 * `rankFeeCandidates` — which row applies
 * ---------------------------------------------------------------------------
 */

/** What the caller knows about the charge, for matching a row's dimensions. */
export interface FeeResolutionContext {
  /** ISO-3166-1 alpha-2; `undefined` for a caller that cannot be placed. */
  readonly region?: string | undefined;
  readonly planId?: string | undefined;
  readonly partnerId?: string | undefined;
  /** The instant the fee is charged *for*. Defaults to now at the call site. */
  readonly at: Date;
}

/** A row, plus why it won. */
export interface RankedFee {
  readonly row: FeeScheduleRow;
  /** The most specific dimension this row matched on. */
  readonly dimension: FeeDimension;
  /** Position in the configured ladder; lower is more specific. */
  readonly rank: number;
}

/**
 * Which dimension a row is keyed on.
 *
 * A row that names both a partner and a plan is *the partner's* row: the ladder
 * is a strict order, not a score, so the most specific column it carries is the
 * one it competes on. Anything else would need a tie-break between "partner +
 * region" and "plan + region", which is a question PDD §13 does not answer and
 * that an administrator cannot be expected to hold in their head.
 */
export function feeDimensionOf(
  row: Pick<FeeScheduleRow, 'partnerId' | 'planId' | 'region'>,
): FeeDimension {
  if (row.partnerId !== null && row.partnerId !== undefined) return 'partner';
  if (row.planId !== null && row.planId !== undefined) return 'plan';
  if (row.region !== null && row.region !== undefined) return 'region';
  return 'global';
}

/**
 * Does this row apply to this charge at all?
 *
 * A row's stated dimensions must *all* match, and a dimension the context
 * cannot answer does **not** match — the rule `GeoEligibilityRegistry` and
 * `FlagsService` both state, for the same reason: a row aimed at Germany must
 * not apply to a caller nobody could place. The difference is the consequence,
 * and it is the gentle one here: an unmatched row simply is not the row, and
 * the global row underneath it still is.
 */
export function feeRowApplies(
  row: Pick<FeeScheduleRow, 'partnerId' | 'planId' | 'region' | 'effectiveDate' | 'active'>,
  context: FeeResolutionContext,
): boolean {
  if (!row.active) return false;
  if (Date.parse(row.effectiveDate) > context.at.getTime()) return false;
  if (row.partnerId != null && row.partnerId !== context.partnerId) return false;
  if (row.planId != null && row.planId !== context.planId) return false;
  if (row.region != null && row.region !== context.region) return false;
  return true;
}

/**
 * PDD §13's "most specific active row effective on date", as a total function.
 *
 * Two orderings, applied in this sequence and no other:
 *
 * 1. **Specificity**, by position in `order` — the
 *    `commerce.fee_schedule_ref.resolution_order` config value, which ships as
 *    `['partner','plan','region','global']`. A dimension absent from `order` is
 *    not eligible to win at all, which is how an operator disables a whole
 *    rung without deleting anybody's rows.
 * 2. **Effective date, latest first**, *within* a rung. This is what "a price
 *    change from 1 March" means: the March row and the January row both apply
 *    on 15 March and the March one is the answer. Ties on the instant are
 *    broken by `id` so the function is deterministic — an administrator who
 *    writes two rows for the same dimension and instant has written an
 *    ambiguity, and a stable arbitrary answer is better than a different fee on
 *    every request while they work out which they meant.
 *
 * Returns every applicable row in order rather than only the winner, because
 * the finance console's "why was I charged this" panel renders the ladder and
 * the resolver would otherwise have to run twice.
 */
export function rankFeeCandidates(
  rows: readonly FeeScheduleRow[],
  context: FeeResolutionContext,
  order: readonly FeeDimension[] = FEE_DIMENSIONS,
): RankedFee[] {
  const ranked: RankedFee[] = [];

  for (const row of rows) {
    if (!feeRowApplies(row, context)) continue;
    const dimension = feeDimensionOf(row);
    const rank = order.indexOf(dimension);
    if (rank < 0) continue;
    ranked.push({ row, dimension, rank });
  }

  return ranked.toSorted((left, right) => {
    if (left.rank !== right.rank) return left.rank - right.rank;
    const byDate = Date.parse(right.row.effectiveDate) - Date.parse(left.row.effectiveDate);
    if (byDate !== 0) return byDate;
    return left.row.id < right.row.id ? -1 : left.row.id > right.row.id ? 1 : 0;
  });
}

/**
 * What a stream with no applicable row means.
 *
 * **No fee, and it is not an error.** `fee_schedule` ships empty (see the
 * header), so on a fresh deployment every stream resolves here — and the
 * alternative, throwing, would make a platform with no monetization configured
 * a platform that cannot take a payment at all. A missing row is a fee of zero
 * recorded as a `transactions` row with `fee_amount = 0`, which is visible in
 * the finance console as exactly what it is: revenue nobody has priced yet.
 *
 * The shape is a constant rather than a literal at each call site so the three
 * callers cannot disagree about what "no fee" looks like.
 */
export const resolveFeeMissing: AppliedFee = { feeAmount: 0, rawAmount: 0, clampedBy: null };
