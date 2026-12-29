/**
 * Revenue attribution — which dimensions a `transactions` row must carry
 * (`MON-2`, `MON-5`; P92a · TASK-092a).
 *
 * P92's line asks for "attribution on every `transactions` row (`stream`,
 * `region`, `plan_id`, `surface`, `partner_id`)" and its acceptance is "100% of
 * test transactions attributed". Both halves need a definition of *attributed*
 * that can be checked without judgement, and that definition is this file: a
 * pure rule per row, summed into a coverage figure. The ledger asks it on every
 * write (and counts a gap rather than refusing the money), the finance console
 * reports it, and every integration suite that moves money asserts it over the
 * rows it produced.
 *
 * ## "Every row" does not mean "every column on every row"
 *
 * A dimension is required where it *means* something for that movement, and the
 * rule says so per type rather than leaving `null` ambiguous between "not
 * applicable" and "somebody forgot":
 *
 * - **A sale** (`subscription` … `api_overage`) is revenue, so it carries all of
 *   `stream`, `region` and `surface`, and — when an account paid — the **plan in
 *   force** for that account, which is also the plan its `fee_schedule` row was
 *   resolved against. A sale with no account payer (none exists today) has no
 *   plan to be in.
 * - **A `payout` or an `adjustment`** earns JEIGER something only when it
 *   carries a fee: a gift payout keeps the commission, a ticket payout keeps
 *   nothing. So `stream` and `region` are required **exactly when
 *   `feeAmount > 0`** — the rows whose `fee_amount` reaches `MON-5`'s net must be
 *   splittable by stream and region, and a disbursement that earns nothing is not
 *   given an invented stream to satisfy a report.
 * - **A `refund` or `chargeback`** copies its parent's attribution
 *   (`LedgerService.recordReversal`), so it is held to its parent's rule — the
 *   parent is a sale, so it is checked as one, less the payer's plan (the
 *   reversal's payer is JEIGER).
 * - **`partner`** is never required. It is set exactly when a partner-keyed
 *   `fee_schedule` row priced the movement; `null` means "no partner", which is
 *   every row until `MON-4`'s partner registry exists.
 * - **`brand`** (TASK-107b, ADR-170) is never required either: `null` is the
 *   core, which is every movement that went through no white-label brand.
 *
 * `surface` is `NOT NULL` in the database, so it can never be a gap on a stored
 * row. It is still checked here, because this function is also run over rows
 * before they are stored.
 */

import { z } from 'zod';

import type { FeatureAudience } from './feature-keys.js';
import type { FeeStream } from './fees.js';
import { TRANSACTION_TYPES, TransactionTypeSchema, type TransactionType } from './commerce.js';

/** The dimensions P92 names, in its order, and TASK-107b's `brand`. */
export const ATTRIBUTION_DIMENSIONS = [
  'stream',
  'region',
  'plan',
  'surface',
  'partner',
  'brand',
] as const;
export const AttributionDimensionSchema = z.enum(ATTRIBUTION_DIMENSIONS);
export type AttributionDimension = z.infer<typeof AttributionDimensionSchema>;

/** The transaction types that are a sale — what somebody paid JEIGER or through JEIGER for. */
export const SALE_TRANSACTION_TYPES = [
  'subscription',
  'consumable',
  'gift',
  'settlement',
  'ticket',
  'dues',
  'donation',
  'reservation_fee',
  'voucher',
  'venue_booking',
  'ad_spend',
  'page_upgrade',
  'virtual_goods',
  'boost',
  'api_overage',
  'partner_statement',
  'data_licence',
  'sdk_licence',
  'tournament_entry',
  'tournament_fee_bill',
  // `order` (P98a) is deliberately absent: a provider took the guest's money
  // for the food, not JEIGER and not through JEIGER, so its subtotal is no
  // part of GMV. It is attributed like a payout — where it earns something.
] as const satisfies readonly TransactionType[];

const SALES: ReadonlySet<TransactionType> = new Set(SALE_TRANSACTION_TYPES);

/** The facts about one row the rule reads. Both the ledger input and a stored row fit it. */
export interface AttributableRow {
  readonly type: TransactionType;
  readonly feeAmount: number;
  readonly payerId?: string | null | undefined;
  readonly stream?: string | null | undefined;
  readonly region?: string | null | undefined;
  readonly planId?: string | null | undefined;
  readonly surface?: string | null | undefined;
  readonly partnerId?: string | null | undefined;
  readonly brandId?: string | null | undefined;
}

/**
 * The dimensions a row of `type` must carry. `partner` is never among them
 * (header), and a reversal is never held to a plan: it copies its parent's, and
 * a parent with no account payer had none to copy.
 */
export function requiredAttributionOf(
  type: TransactionType,
  feeAmount: number,
  hasAccountPayer: boolean,
): readonly AttributionDimension[] {
  if (SALES.has(type)) {
    return hasAccountPayer
      ? ['stream', 'region', 'plan', 'surface']
      : ['stream', 'region', 'surface'];
  }
  if (type === 'refund' || type === 'chargeback') return ['stream', 'region', 'surface'];
  // `payout`, `adjustment`, `order`: attributed where they earn something.
  return feeAmount > 0 ? ['stream', 'region', 'surface'] : ['surface'];
}

const present = (value: string | null | undefined): boolean =>
  value !== null && value !== undefined && value.trim() !== '';

const valueOf = (
  row: AttributableRow,
  dimension: AttributionDimension,
): string | null | undefined => {
  switch (dimension) {
    case 'stream':
      return row.stream;
    case 'region':
      return row.region;
    case 'plan':
      return row.planId;
    case 'surface':
      return row.surface;
    case 'partner':
      return row.partnerId;
    case 'brand':
      return row.brandId;
  }
};

/** The required dimensions `row` is missing; empty means the row is attributed. */
export function attributionGapsOf(row: AttributableRow): AttributionDimension[] {
  const required = requiredAttributionOf(row.type, row.feeAmount, present(row.payerId));
  return required.filter((dimension) => !present(valueOf(row, dimension)));
}

/*
 * ---------------------------------------------------------------------------
 * Coverage — the figure the finance console reports
 * ---------------------------------------------------------------------------
 */

/** Gap counts per dimension. `partner` and `brand` are absent: neither is ever required. */
export const AttributionGapCountsSchema = z
  .object({
    stream: z.int().nonnegative(),
    region: z.int().nonnegative(),
    plan: z.int().nonnegative(),
    surface: z.int().nonnegative(),
  })
  .strict();
export type AttributionGapCounts = z.infer<typeof AttributionGapCountsSchema>;

export const AttributionTypeCoverageSchema = z
  .object({
    type: TransactionTypeSchema,
    rows: z.int().nonnegative(),
    /** Rows with no gap at all. */
    attributed: z.int().nonnegative(),
    gaps: AttributionGapCountsSchema,
  })
  .strict();
export type AttributionTypeCoverage = z.infer<typeof AttributionTypeCoverageSchema>;

/**
 * `GET /admin/finance/attribution`.
 *
 * `coverage` is `null` when the window holds no rows — "nothing to attribute" is
 * not "100% attributed", and a zero would read as "everything is missing".
 */
export const AttributionCoverageSchema = z
  .object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
    rows: z.int().nonnegative(),
    attributed: z.int().nonnegative(),
    coverage: z.number().min(0).max(1).nullable(),
    byType: z.array(AttributionTypeCoverageSchema),
  })
  .strict();
export type AttributionCoverage = z.infer<typeof AttributionCoverageSchema>;

/**
 * Sum rows into per-type coverage, in `TRANSACTION_TYPES` order, types with no
 * rows left out. Pure, so the SQL that feeds it only has to fetch the columns.
 *
 * `count` lets the SQL group identical shapes (one row per combination of
 * present and absent dimensions) rather than ship every transaction here; it
 * defaults to one.
 */
export function attributionCoverageOf(
  rows: Iterable<AttributableRow & { readonly count?: number }>,
): Pick<AttributionCoverage, 'rows' | 'attributed' | 'coverage' | 'byType'> {
  const byType = new Map<TransactionType, AttributionTypeCoverage>();
  let total = 0;
  let attributed = 0;
  for (const row of rows) {
    const gaps = attributionGapsOf(row);
    const entry = byType.get(row.type) ?? {
      type: row.type,
      rows: 0,
      attributed: 0,
      gaps: { stream: 0, region: 0, plan: 0, surface: 0 },
    };
    const count = row.count ?? 1;
    entry.rows += count;
    total += count;
    if (gaps.length === 0) {
      entry.attributed += count;
      attributed += count;
    }
    for (const gap of gaps) if (gap !== 'partner' && gap !== 'brand') entry.gaps[gap] += count;
    byType.set(row.type, entry);
  }
  return {
    rows: total,
    attributed,
    coverage: total === 0 ? null : attributed / total,
    byType: TRANSACTION_TYPES.flatMap((type) => {
      const entry = byType.get(type);
      return entry === undefined ? [] : [entry];
    }),
  };
}

/*
 * ---------------------------------------------------------------------------
 * Whose plan "the plan in force" is
 * ---------------------------------------------------------------------------
 */

/**
 * The audiences whose plan a stream's payer is on, most likely first.
 *
 * "The plan in force" is only answerable for an audience — an account can hold
 * a consumer plan and an organizer plan at once — and a stream says which
 * audience paid: an advertiser is a business, a ticket buyer is a consumer.
 * `boost` is the one stream two audiences buy (an organizer's Event Boost, a
 * business's featured placement), so it lists both and the resolver takes the
 * payer's subscription in either before falling back to a default plan.
 */
export const STREAM_PAYER_AUDIENCES = {
  ad_cpc: ['business'],
  ad_cpm: ['business'],
  page_upgrade: ['business'],
  subscription_consumer: ['consumer'],
  subscription_business: ['business'],
  subscription_organizer: ['organizer'],
  consumables: ['consumer'],
  ticket_fee: ['consumer'],
  dues_fee: ['consumer'],
  donation_fee: ['consumer'],
  reservation_fee: ['consumer'],
  voucher_fee: ['consumer'],
  commission_venue_booking: ['consumer'],
  commission_gift: ['consumer'],
  commission_costshare: ['consumer'],
  commission_rps: ['consumer'],
  gift_fee: ['consumer'],
  api_overage: ['business'],
  referral_commission: ['business'],
  certified_membership: ['business'],
  data_licence: ['business'],
  virtual_goods: ['consumer'],
  boost: ['organizer', 'business'],
  // The provider pays JEIGER its share of a business's order; there is no
  // account payer, so the plan in force is the business's when one is asked.
  commission_ordering: ['business'],
  // JEIGER pays the affiliate; no account pays, so no plan is ever in force.
  affiliate_commission: [],
  ad_email: ['business'],
  // JEIGER pays the network; no account pays, so no plan is ever in force (q1126).
  ad_syndication_share: [],
  // JEIGER pays the brand's operator; no account pays, so no plan is ever in force (ADR-171).
  brand_rev_share: [],
  // A licensee is a business (ADR-172 §1); it pays the invoice and the share.
  sdk_licence: ['business'],
  sdk_rev_share: ['business'],
  // A player pays their share of an entry (TASK-244c); the fee is priced on their plan, if any.
  // TASK-244h (q1363): the organizer pays the bill for offline entries' fees, so both.
  tournament_entry_fee: ['consumer', 'organizer'],
} as const satisfies Record<FeeStream, readonly FeatureAudience[]>;

/**
 * The `MON-2` stream a plan charge belongs to, by the plan's audience — a
 * renewal invoice, a store charge and a lifetime sale alike (TASK-092b moved
 * the two copies `invoice.handler.ts` and `store-billing.service.ts` held here
 * before a third was written). Three streams rather than one, because feature
 * map §39 prices consumer, business and organizer subscriptions as separate
 * rows. An audience that cannot be resolved records **no stream**, which the
 * console shows as unattributed rather than filing it under the consumer rate.
 */
export function subscriptionStreamOf(audience: string | null | undefined): FeeStream | null {
  switch (audience) {
    case 'consumer':
      return 'subscription_consumer';
    case 'business':
      return 'subscription_business';
    case 'organizer':
      return 'subscription_organizer';
    default:
      return null;
  }
}

/** The audiences to look for a payer's plan in; empty for a row with no stream. */
export function payerAudiencesOf(stream: FeeStream | null | undefined): readonly FeatureAudience[] {
  if (stream === null || stream === undefined) return [];
  return STREAM_PAYER_AUDIENCES[stream];
}
