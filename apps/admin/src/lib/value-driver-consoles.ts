/**
 * The value-driver and finance-analytics consoles (feature map §39 "Pay-to-remove-ads
 * conversion", "Premium value drivers", "Visibility boosts & profile promotion",
 * "Revenue attribution & finance analytics"; `MON-2`, `MON-5`, `PLAN-2`; TASK-092i
 * over TASK-092g's and 092h's routes; ADR-126, ADR-127).
 *
 * **Pure, and not `server-only`**, so `test/unit/value-driver-consoles.test.ts`
 * can hold every decision here to the contracts it restates.
 *
 * ## Where these panels live, and why
 *
 * Every finance read below asks `permission.analytics.view`, which is what the
 * **Analytics** node asks — so they are drawn beneath Analytics ▸ Revenue, over
 * that console's own `?days=` window (N UTC days ending yesterday, PRD §12 q709)
 * rather than a second window picker that would put two different "last 30
 * days" on one page (PRD §12 q831). The support queue is drawn on System ▸
 * Support Console, whose read (`permission.user.read`) is the queue's.
 *
 * ## Unmeasured is a dash
 *
 * A conversion rate over a placement that served nothing, an ARPU whose active
 * accounts could not be counted (a window older than the 32 days P89's
 * HyperLogLogs are kept) and a forecast below three months of history are each
 * `null` on the wire, and each is drawn as "—" with a sentence saying why —
 * never `0`, which is the most misleading number such a screen can show (P85e).
 */

import {
  AD_PLACEMENTS,
  SUPPORT_REQUEST_STATUSES,
  SUPPORT_REQUEST_TRANSITIONS,
  addMonths,
  analyticsRangeOf,
  utcMonthOf,
  type AdPlacement,
  type AnalyticsRangePreset,
  type ConsumableBoost,
  type FlagTargeting,
  type SupportRequestStatus,
} from '@jeiger/contracts';

import { financeWindowOf, type FinanceWindow } from '@/lib/monetization-consoles';

/* ------------------------------------------------------------ windows */

/**
 * The Analytics ▸ Revenue console's range as the finance routes' `[from, to)`.
 * The same days the figures above it cover, so the page answers one question.
 */
export function financeWindowForPreset(preset: AnalyticsRangePreset, now: Date): FinanceWindow {
  const range = analyticsRangeOf(preset, now);
  return financeWindowOf(range.from, range.to, now);
}

/** How many cohort months the LTV table shows, ending with the current UTC month. */
export const COHORT_MONTHS = 6;

/** `GET /admin/finance/cohorts`' `from`/`to`/`asOf`: the last {@link COHORT_MONTHS} UTC months. */
export function cohortRangeOf(now: Date): {
  readonly from: string;
  readonly to: string;
  readonly asOf: string;
} {
  const month = utcMonthOf(now);
  return { from: addMonths(month, -(COHORT_MONTHS - 1)), to: month, asOf: month };
}

/** The longest cohort's months, so every row of the LTV table has the same columns. */
export function cohortOffsets(
  cohorts: readonly { readonly months: readonly unknown[] }[],
): number[] {
  const longest = cohorts.reduce((max, cohort) => Math.max(max, cohort.months.length), 0);
  return Array.from({ length: longest }, (_, offset) => offset);
}

/* ----------------------------------------------------------- figures */

/**
 * A conversion rate as a percentage to two places, or a dash. Rates here are
 * small (a placement that converts one impression in two hundred is doing
 * well), so a whole percent would round nearly every real rate to 0%.
 */
export function conversionRateText(rate: number | null): string {
  if (rate === null) return '—';
  return `${(rate * 100).toFixed(2)}%`;
}

/** A placement in words; `unknown` is a conversion whose placement is no longer catalogued. */
export const AD_PLACEMENT_LABELS: Readonly<Record<AdPlacement | 'unknown', string>> = {
  home_masonry: 'Home feed',
  search: 'Search',
  event_page: 'Event page',
  group_page: 'Group page',
  product_feed: 'Product feed',
  business_page: 'Other listings’ pages',
  quote_flow: 'Suggested for a quote request',
  unknown: 'No longer catalogued',
};

export function adPlacementLabel(placement: string): string {
  return Object.hasOwn(AD_PLACEMENT_LABELS, placement)
    ? AD_PLACEMENT_LABELS[placement as AdPlacement | 'unknown']
    : placement;
}

/** Every catalogued placement, for the test that holds the labels to it. */
export const LABELLED_PLACEMENTS: readonly (AdPlacement | 'unknown')[] = [
  ...AD_PLACEMENTS,
  'unknown',
];

/**
 * A forecast's trend in words — "falling 25.00 a month" rather than a signed
 * number an operator has to interpret. The amount is formatted by the caller
 * (minor units → the currency's own format).
 */
export function trendDirection(slope: number | null): 'rising' | 'falling' | 'flat' | null {
  if (slope === null) return null;
  if (Math.abs(slope) < 0.5) return 'flat';
  return slope > 0 ? 'rising' : 'falling';
}

/** A market key of the ad revenue split; `null` is spend by campaigns confined to no region. */
export function adMarketLabel(market: string | null): string {
  return market === null ? 'No region' : market;
}

/* ------------------------------------------------------ support queue */

/** What an agent's control for each target status says. */
export const SUPPORT_MOVE_LABELS: Readonly<Record<SupportRequestStatus, string>> = {
  in_progress: 'Take',
  open: 'Return to the queue',
  closed: 'Close',
};

/**
 * The moves drawn on a request: exactly `SUPPORT_REQUEST_TRANSITIONS`, the
 * table the service asks under its lock — a closed request is re-filed, never
 * re-opened, so it has none.
 */
export function supportMoves(status: SupportRequestStatus): readonly SupportRequestStatus[] {
  return SUPPORT_REQUEST_TRANSITIONS[status];
}

/**
 * `?status=` as a filter the route takes, or `undefined` — which the API reads
 * as "every request not yet closed", the queue an agent works.
 */
export function supportStatusFilterOf(value: unknown): SupportRequestStatus | undefined {
  return typeof value === 'string' &&
    (SUPPORT_REQUEST_STATUSES as readonly string[]).includes(value)
    ? (value as SupportRequestStatus)
    : undefined;
}

export const SUPPORT_CONSOLE_PATH = '/system/support-console';

/** What a move redirected with says, keyed by the status it moved to. */
export const SUPPORT_OUTCOMES: Readonly<Record<SupportRequestStatus, string>> = {
  in_progress: 'Taken. The request is in progress.',
  open: 'Returned to the queue.',
  closed: 'Closed. The member sees it closed; a new problem is a new request.',
};

export function supportOutcomeOf(value: unknown): SupportRequestStatus | undefined {
  return supportStatusFilterOf(value);
}

/** Where a move lands: the console, keeping its filter, with a closed-list outcome. */
export function supportConsoleHref(
  moved: SupportRequestStatus,
  filter?: SupportRequestStatus,
): string {
  const query = new URLSearchParams({ moved });
  if (filter !== undefined) query.set('status', filter);
  return `${SUPPORT_CONSOLE_PATH}?${query.toString()}`;
}

/* ------------------------------------------------------- boost terms */

export type BoostTermsRead =
  | { readonly ok: true; readonly boost: ConsumableBoost | null }
  | {
      readonly ok: false;
      readonly field: 'boostMinutes' | 'boostMultiplier';
      readonly message: string;
    };

/**
 * A Spotlight pack's own boost terms from the create form's two fields. Both
 * empty is `null` — the region's terms apply (`dating.spotlight_*`); one
 * without the other is refused, because half a set of terms is not terms. The
 * bounds themselves are `ConsumableBoostSchema`'s, applied by the action.
 */
export function readBoostTerms(
  minutes: string | undefined,
  multiplier: string | undefined,
): BoostTermsRead {
  if (minutes === undefined && multiplier === undefined) return { ok: true, boost: null };
  if (minutes === undefined) {
    return { ok: false, field: 'boostMinutes', message: 'Give the minutes with the multiplier.' };
  }
  if (multiplier === undefined) {
    return {
      ok: false,
      field: 'boostMultiplier',
      message: 'Give the multiplier with the minutes.',
    };
  }
  return { ok: true, boost: { minutes: Number(minutes), multiplier: Number(multiplier) } };
}

/* ------------------------------------------------------- early access */

/** The flags whose targeting admits only callers whose plan grants `early_access`. */
export function earlyAccessFlagKeys(
  flags: readonly { readonly key: string; readonly targeting: FlagTargeting }[],
): string[] {
  return flags.filter((flag) => flag.targeting.earlyAccess === true).map((flag) => flag.key);
}
