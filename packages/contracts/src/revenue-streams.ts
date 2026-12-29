/**
 * TASK-092d · the Revenue Streams read (`MON-1`, `MON-2`; feature map §39, §40
 * Monetization ▸ Revenue Streams).
 *
 * Feature map §39 opens with "every stream below maps to an admin component so
 * pricing, fees and eligibility are data, not code", and closes with the rule
 * that every fee is a `fee_schedule` row. What nothing answered until now is
 * the question an operator asks first: **which streams are priced here, and
 * which are not?** `GET /admin/fee-schedule` lists rows; a stream with no row
 * is simply absent from it, which reads exactly like a stream that does not
 * exist. This file makes the absence a value.
 *
 * ## Which `MON-*` line names each stream
 *
 * {@link FEE_STREAM_CATALOGUE} records, for every `FEE_STREAMS` entry, the
 * requirement that names it — `MON-2` (launch), `MON-3` (second wave) or
 * `MON-4` (later) — and the words it is named by, so "launch stream" is a
 * lookup rather than a list somebody keeps in step. One stream is named by
 * none of them: `boost` (feature map §39 "Visibility boosts", `ADS-2`'s Event
 * Boost and featured placement) is priced by P79's ad packages and sold since
 * P87, and no `MON-*` line lists it. It is catalogued with `wave: null` rather
 * than filed under a wave nobody wrote (PRD §12 q807).
 *
 * ## What "in force" means, and what it does not
 *
 * A row is **in force** at an instant when it is active, has taken effect, and
 * is the one its own key (region × plan × partner) would pick — the latest
 * `effective_date`, ties to the smaller id, which is `rankFeeCandidates`' own
 * tie-break. The row it replaced for that key is **superseded**; an active row
 * not yet in effect is **scheduled**; a deactivated row is **inactive**.
 *
 * "In force" is a statement about the row, not about every charge: whether a
 * *charge* reaches it depends on the charge's region, plan and partner and on
 * `commerce.fee_schedule_ref.resolution_order` — which is what
 * `GET /admin/fee-schedule/preview` answers. A stream is **priced** when any
 * row is in force, **scheduled** when none is but one will take effect, and
 * **unpriced** otherwise. Unpriced is what a fresh deployment is for every
 * stream (PRD §12 q33, q789), and a charge on it records `fee_amount = 0`.
 */

import { z } from 'zod';

import {
  FEE_STREAMS,
  FeeDimensionSchema,
  FeeScheduleRowSchema,
  FeeStreamSchema,
  feeDimensionOf,
  type FeeScheduleRow,
  type FeeStream,
} from './fees.js';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
} from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * The catalogue — which requirement names each stream
 * ---------------------------------------------------------------------------
 */

/** `MON-2` launch, `MON-3` second wave, `MON-4` later. */
export const REVENUE_WAVES = ['launch', 'second_wave', 'later'] as const;
export const RevenueWaveSchema = z.enum(REVENUE_WAVES);
export type RevenueWave = z.infer<typeof RevenueWaveSchema>;

/** The requirement each wave is, so the catalogue cannot pair a wave with the wrong line. */
export const REVENUE_WAVE_REQUIREMENT: Readonly<Record<RevenueWave, 'MON-2' | 'MON-3' | 'MON-4'>> =
  {
    launch: 'MON-2',
    second_wave: 'MON-3',
    later: 'MON-4',
  };

export interface FeeStreamCatalogueEntry {
  /** `null` when no `MON-*` line names the stream (q807). */
  readonly wave: RevenueWave | null;
  /** The words of the requirement that names it, quoted, or `null`. */
  readonly named: string | null;
}

/**
 * Every fee stream, by the requirement that names it.
 *
 * `MON-2` verbatim: "ad auction/CPC, page upgrades, consumer and organizer
 * subscriptions, consumables, ticket/dues fees, transaction commissions (venue
 * bookings, gifts, cost-share settlements, RPS-loser payments), gift fees".
 * `MON-3`: "restaurant SaaS add-ons, syndicated and email ads, Certified
 * Partner Program, Places-style API tiers, data licensing, dynamic pricing,
 * lifetime plans, virtual goods". `ad_cpm` is the per-thousand twin of the
 * auction (P79, q508) and is the auction's; `subscription_business` is the
 * restaurant add-ons' (its `FEE_STREAMS` comment), not `MON-2`'s, which names
 * consumer and organizer subscriptions only.
 */
export const FEE_STREAM_CATALOGUE = {
  ad_cpc: { wave: 'launch', named: 'ad auction/CPC' },
  ad_cpm: { wave: 'launch', named: 'ad auction/CPC' },
  page_upgrade: { wave: 'launch', named: 'page upgrades' },
  subscription_consumer: { wave: 'launch', named: 'consumer and organizer subscriptions' },
  subscription_business: { wave: 'second_wave', named: 'restaurant SaaS add-ons' },
  subscription_organizer: { wave: 'launch', named: 'consumer and organizer subscriptions' },
  consumables: { wave: 'launch', named: 'consumables' },
  ticket_fee: { wave: 'launch', named: 'ticket/dues fees' },
  dues_fee: { wave: 'launch', named: 'ticket/dues fees' },
  // §14's fundraising row names "provider integration" and no fee (PRD §12 q1035).
  donation_fee: { wave: null, named: null },
  // `RST-8` (owner, 2026-12-28): no `MON-*` line names it and the rate is still the owner's.
  reservation_fee: { wave: null, named: null },
  // `PAY-4` (owner, 2026-12-28): no `MON-*` line names it and the rate is still the owner's.
  voucher_fee: { wave: null, named: null },
  commission_venue_booking: { wave: 'launch', named: 'transaction commissions (venue bookings)' },
  commission_gift: { wave: 'launch', named: 'transaction commissions (gifts)' },
  commission_costshare: {
    wave: 'launch',
    named: 'transaction commissions (cost-share settlements)',
  },
  commission_rps: { wave: 'launch', named: 'transaction commissions (RPS-loser payments)' },
  gift_fee: { wave: 'launch', named: 'gift fees' },
  api_overage: { wave: 'second_wave', named: 'Places-style API tiers' },
  referral_commission: { wave: 'second_wave', named: 'Certified Partner Program' },
  certified_membership: { wave: 'second_wave', named: 'Certified Partner Program' },
  data_licence: { wave: 'second_wave', named: 'data licensing' },
  virtual_goods: { wave: 'second_wave', named: 'virtual goods' },
  boost: { wave: null, named: null },
  // §39's commissions row names food ordering; `MON-2` does not (PRD §12 q882).
  commission_ordering: { wave: null, named: null },
  // JEIGER pays it rather than earns it (PRD §12 q1110), but `MON-4` names it.
  affiliate_commission: { wave: 'later', named: 'partnerships/affiliates' },
  ad_email: { wave: 'second_wave', named: 'syndicated and email ads' },
  // JEIGER pays the network its share (PRD §12 q1126), but `MON-3` names it.
  ad_syndication_share: { wave: 'second_wave', named: 'syndicated and email ads' },
  // JEIGER pays the operator its share (ADR-171), but `MON-4` names the brands.
  brand_rev_share: { wave: 'later', named: 'white-label/multi-brand' },
  sdk_licence: { wave: 'later', named: 'SDK licensing' },
  sdk_rev_share: { wave: 'later', named: 'SDK licensing' },
  // PDD §8.14 says "MON-2", but `MON-2`'s words name tickets and dues, not
  // tournaments (TRN-5, q1359), so no line names it (TASK-244c).
  tournament_entry_fee: { wave: null, named: null },
} as const satisfies Readonly<Record<FeeStream, FeeStreamCatalogueEntry>>;

/** A stream `MON-2` names, as a type, so a table keyed on it must price every one. */
export type LaunchFeeStream = {
  [S in FeeStream]: (typeof FEE_STREAM_CATALOGUE)[S]['wave'] extends 'launch' ? S : never;
}[FeeStream];

/** `MON-2`'s streams, in `FEE_STREAMS` order. */
export const LAUNCH_FEE_STREAMS: readonly LaunchFeeStream[] = FEE_STREAMS.filter(
  (stream): stream is LaunchFeeStream => FEE_STREAM_CATALOGUE[stream].wave === 'launch',
);

/*
 * ---------------------------------------------------------------------------
 * Row states and stream statuses
 * ---------------------------------------------------------------------------
 */

export const FEE_ROW_STATES = ['in_force', 'superseded', 'scheduled', 'inactive'] as const;
export const FeeRowStateSchema = z.enum(FEE_ROW_STATES);
export type FeeRowState = z.infer<typeof FeeRowStateSchema>;

export const REVENUE_STREAM_STATUSES = ['priced', 'scheduled', 'unpriced'] as const;
export const RevenueStreamStatusSchema = z.enum(REVENUE_STREAM_STATUSES);
export type RevenueStreamStatus = z.infer<typeof RevenueStreamStatusSchema>;

/** The key a row competes within: two rows with the same key are one price over time. */
function keyOf(row: Pick<FeeScheduleRow, 'stream' | 'region' | 'planId' | 'partnerId'>): string {
  return [row.stream, row.region ?? '', row.planId ?? '', row.partnerId ?? ''].join('|');
}

/** `rankFeeCandidates`' within-rung order: latest effective date first, then the smaller id. */
function outranks(left: FeeScheduleRow, right: FeeScheduleRow): boolean {
  const byDate = Date.parse(left.effectiveDate) - Date.parse(right.effectiveDate);
  if (byDate !== 0) return byDate > 0;
  return left.id < right.id;
}

/**
 * The state of every row at `at`, keyed by row id.
 *
 * Total over the input: every row gets exactly one state, and each key has at
 * most one row `in_force`.
 */
export function feeRowStatesAt(
  rows: readonly FeeScheduleRow[],
  at: Date,
): ReadonlyMap<string, FeeRowState> {
  const states = new Map<string, FeeRowState>();
  const winners = new Map<string, FeeScheduleRow>();

  for (const row of rows) {
    if (!row.active) {
      states.set(row.id, 'inactive');
      continue;
    }
    if (Date.parse(row.effectiveDate) > at.getTime()) {
      states.set(row.id, 'scheduled');
      continue;
    }
    const key = keyOf(row);
    const current = winners.get(key);
    if (current === undefined || outranks(row, current)) winners.set(key, row);
  }

  const inForce = new Set([...winners.values()].map((row) => row.id));
  for (const row of rows) {
    if (states.has(row.id)) continue;
    states.set(row.id, inForce.has(row.id) ? 'in_force' : 'superseded');
  }
  return states;
}

/*
 * ---------------------------------------------------------------------------
 * The read
 * ---------------------------------------------------------------------------
 */

export const RevenueStreamRowSchema = z
  .object({
    row: FeeScheduleRowSchema,
    state: FeeRowStateSchema,
    /** The rung the row competes on (partner > plan > region > global). */
    dimension: FeeDimensionSchema,
  })
  .strict();
export type RevenueStreamRow = z.infer<typeof RevenueStreamRowSchema>;

/** What the rows in force cover. Every list is sorted and distinct. */
export const RevenueStreamCoverageSchema = z
  .object({
    /** A row in force names no region, plan or partner. */
    global: z.boolean(),
    regions: z.array(CountryCodeSchema),
    planIds: z.array(IdSchema),
    partnerIds: z.array(IdSchema),
    currencies: z.array(CurrencyCodeSchema),
  })
  .strict();
export type RevenueStreamCoverage = z.infer<typeof RevenueStreamCoverageSchema>;

export const RevenueStreamSchema = z
  .object({
    stream: FeeStreamSchema,
    wave: RevenueWaveSchema.nullable(),
    named: z.string().nullable(),
    status: RevenueStreamStatusSchema,
    coverage: RevenueStreamCoverageSchema,
    /** The earliest scheduled row's `effectiveDate`, or `null`. */
    nextChangeAt: IsoDateTimeSchema.nullable(),
    /** Every row, in force first, then scheduled, superseded, inactive; newest first within each. */
    rows: z.array(RevenueStreamRowSchema),
  })
  .strict();
export type RevenueStream = z.infer<typeof RevenueStreamSchema>;

export const RevenueStreamsResponseSchema = z
  .object({
    at: IsoDateTimeSchema,
    /** Every `FEE_STREAMS` stream, in catalogue order — an unpriced stream is listed, never omitted. */
    streams: z.array(RevenueStreamSchema),
    /** Counts over `MON-2`'s streams only. */
    launch: z
      .object({
        total: z.int().nonnegative(),
        priced: z.int().nonnegative(),
        scheduled: z.int().nonnegative(),
        unpriced: z.int().nonnegative(),
      })
      .strict(),
  })
  .strict();
export type RevenueStreamsResponse = z.infer<typeof RevenueStreamsResponseSchema>;

const STATE_ORDER: Readonly<Record<FeeRowState, number>> = {
  in_force: 0,
  scheduled: 1,
  superseded: 2,
  inactive: 3,
};

function sortedDistinct(values: Iterable<string>): string[] {
  return [...new Set(values)].toSorted();
}

/**
 * Every fee stream with its rows and its status at `at`.
 *
 * Rows naming a stream outside `FEE_STREAMS` cannot exist (the column has a
 * CHECK built from the catalogue) and are ignored rather than thrown on, so a
 * console never fails over one row.
 */
export function revenueStreamsOf(
  rows: readonly FeeScheduleRow[],
  at: Date,
): RevenueStreamsResponse {
  const states = feeRowStatesAt(rows, at);

  const streams = FEE_STREAMS.map((stream): RevenueStream => {
    const own = rows
      .filter((row) => row.stream === stream)
      .map((row): RevenueStreamRow => ({
        row,
        state: states.get(row.id) ?? 'inactive',
        dimension: feeDimensionOf(row),
      }))
      .toSorted((left, right) => {
        const byState = STATE_ORDER[left.state] - STATE_ORDER[right.state];
        if (byState !== 0) return byState;
        const byDate = Date.parse(right.row.effectiveDate) - Date.parse(left.row.effectiveDate);
        if (byDate !== 0) return byDate;
        return left.row.id < right.row.id ? -1 : left.row.id > right.row.id ? 1 : 0;
      });

    const inForce = own.filter((entry) => entry.state === 'in_force').map((entry) => entry.row);
    const scheduled = own.filter((entry) => entry.state === 'scheduled').map((entry) => entry.row);
    const status: RevenueStreamStatus =
      inForce.length > 0 ? 'priced' : scheduled.length > 0 ? 'scheduled' : 'unpriced';
    const nextChange = scheduled
      .map((row) => row.effectiveDate)
      .toSorted((left, right) => Date.parse(left) - Date.parse(right))[0];

    const entry = FEE_STREAM_CATALOGUE[stream];
    return {
      stream,
      wave: entry.wave,
      named: entry.named,
      status,
      coverage: {
        global: inForce.some((row) => feeDimensionOf(row) === 'global'),
        regions: sortedDistinct(
          inForce.flatMap((row) => (row.region === null ? [] : [row.region])),
        ),
        planIds: sortedDistinct(
          inForce.flatMap((row) => (row.planId === null ? [] : [row.planId])),
        ),
        partnerIds: sortedDistinct(
          inForce.flatMap((row) => (row.partnerId === null ? [] : [row.partnerId])),
        ),
        currencies: sortedDistinct(inForce.map((row) => row.currency)),
      },
      nextChangeAt: nextChange ?? null,
      rows: own,
    };
  });

  const launch = streams.filter((stream) => stream.wave === 'launch');
  return {
    at: at.toISOString(),
    streams,
    launch: {
      total: launch.length,
      priced: launch.filter((stream) => stream.status === 'priced').length,
      scheduled: launch.filter((stream) => stream.status === 'scheduled').length,
      unpriced: launch.filter((stream) => stream.status === 'unpriced').length,
    },
  };
}
