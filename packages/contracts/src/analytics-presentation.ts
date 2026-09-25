/**
 * How a surface *draws* an analytics read model, and how it *reports* the
 * interactions only a surface sees (P89 · TASK-089b, shared by TASK-089c).
 *
 * `analytics.ts` is the arithmetic the API runs; this is the half every
 * client repeats. The dashboard, the organizer console and §40's consoles all
 * have to agree on what "the last 30 days" means, on how a click-through rate
 * is written, and on which days a coverage gap covers — and the web and the
 * phone have to agree on how a traffic source travels in a link and when a
 * beacon is sent. A second copy of any of these could *decide differently*,
 * which is the bar for a rule living here (P56).
 *
 * Nothing here decides a figure. `null` arrives on the wire and leaves here as
 * `null`, so the caller draws a dash and a sentence rather than a zero (P85e).
 * No `Date.now()` either: the caller passes `now`.
 */

import {
  ANALYTICS_BATCH_MAX,
  ClientAnalyticsEventSchema,
  TRAFFIC_SOURCES,
  buildAnalyticsBatch,
  isMoneyUnit,
  utcDayOf,
  type AnalyticsBatch,
  type AnalyticsDashboardResponse,
  type AnalyticsMetricSeries,
  type AnalyticsSourceName,
  type AnalyticsUnit,
  type ClientAnalyticsEvent,
  type TrafficSource,
} from './analytics.js';

/* ----------------------------------------------------------------- ranges */

/**
 * The ranges a console offers. No document lists any; these are a week, a
 * month and a quarter, all well inside `analytics.max_range_days`' floor of a
 * year, and 30 is the API's own default — so the unparameterised read and the
 * default preset are the same read.
 */
export const ANALYTICS_RANGE_PRESETS = [7, 30, 90] as const;
export type AnalyticsRangePreset = (typeof ANALYTICS_RANGE_PRESETS)[number];
export const ANALYTICS_DEFAULT_RANGE_PRESET: AnalyticsRangePreset = 30;

/** `?days=` as a preset; anything else (absent, repeated, hand-edited) is the default. */
export function analyticsRangePresetOf(value: unknown): AnalyticsRangePreset {
  const text = typeof value === 'string' ? value : undefined;
  const match = ANALYTICS_RANGE_PRESETS.find((preset) => String(preset) === text);
  return match ?? ANALYTICS_DEFAULT_RANGE_PRESET;
}

const DAY_MS = 86_400_000;

/**
 * `days` UTC days ending **yesterday** — the last day the nightly pass has
 * computed, the API's own default end (PRD §12 q709). Today would read as a
 * morning's partial count dressed up as a day.
 */
export function analyticsRangeOf(
  days: AnalyticsRangePreset,
  now: Date,
): { readonly from: string; readonly to: string } {
  const today = Date.parse(`${utcDayOf(now)}T00:00:00Z`);
  const to = today - DAY_MS;
  return { from: utcDayOf(new Date(to - (days - 1) * DAY_MS)), to: utcDayOf(new Date(to)) };
}

/* ---------------------------------------------------------------- figures */

/** How a figure is written. A unit says it for a metric; a ratio needs saying. */
export type AnalyticsFigureFormat = 'count' | 'money' | 'percent' | 'minutes';

/**
 * Every ratio's format. A rate is a fraction on the wire and a percentage on a
 * screen; cost per click, ARR and ARPU are money in minor units (their
 * numerators are); response time is minutes. Swept against `ANALYTICS_RATIOS`
 * in both directions, so a new ratio cannot ship without saying how it reads.
 */
export const ANALYTICS_RATIO_FORMATS: Readonly<Record<string, AnalyticsFigureFormat>> = {
  'ads.ctr': 'percent',
  'ads.cpc': 'money',
  'services.response_rate': 'percent',
  'services.avg_response_minutes': 'minutes',
  'rsvp.no_show_rate': 'percent',
  'event_funnel.acceptance_rate': 'percent',
  'event_funnel.confirmation_rate': 'percent',
  'event_funnel.counter_proposal_rate': 'percent',
  'rps.forfeit_rate': 'percent',
  'dating.match_rate': 'percent',
  'subscriptions.arr': 'money',
  'subscriptions.arpu': 'money',
  'subscriptions.churn_rate': 'percent',
  'revenue.take_rate': 'percent',
};

/** A ratio key this module has no format for is a count, which is never a wrong claim. */
export function analyticsRatioFormat(key: string): AnalyticsFigureFormat {
  return ANALYTICS_RATIO_FORMATS[key] ?? 'count';
}

export function analyticsUnitFormat(unit: AnalyticsUnit): AnalyticsFigureFormat {
  if (isMoneyUnit(unit)) return 'money';
  return unit === 'minutes' ? 'minutes' : 'count';
}

export interface AnalyticsFigureInput {
  readonly value: number | null;
  readonly format: AnalyticsFigureFormat;
  /** For money: `minor` (the default) or `micros` (millionths of a unit, AI cost). */
  readonly unit?: AnalyticsUnit;
  readonly currency: string | null;
  readonly locale: string;
  /** A tick or a tile: whole numbers and compact notation. */
  readonly compact?: boolean;
}

/** The currency's own exponent, from `Intl` — no lookup table, as `formatMoney` does. */
function majorOf(value: number, unit: AnalyticsUnit | undefined, currency: string): number {
  if (unit === 'micros') return value / 1_000_000;
  const digits =
    new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  return value / 10 ** digits;
}

/**
 * A figure as text, or `null` when it was not measured.
 *
 * Money with no currency is a measured zero nobody was charged in (a
 * `summariseMetric` series whose days all ran and held no rows), so it is
 * written as a plain number rather than in a currency somebody would have to
 * invent.
 */
export function formatAnalyticsFigure(input: AnalyticsFigureInput): string | null {
  const { value, format, currency, locale, compact = false } = input;
  if (value === null || !Number.isFinite(value)) return null;
  const notation = compact ? ({ notation: 'compact' } as const) : {};

  switch (format) {
    case 'percent':
      return new Intl.NumberFormat(locale, {
        style: 'percent',
        maximumFractionDigits: 1,
      }).format(value);
    case 'minutes':
      return new Intl.NumberFormat(locale, {
        style: 'unit',
        unit: 'minute',
        unitDisplay: 'short',
        maximumFractionDigits: compact ? 0 : 1,
      }).format(value);
    case 'money':
      if (currency === null) {
        return new Intl.NumberFormat(locale, { maximumFractionDigits: 0, ...notation }).format(
          value,
        );
      }
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        ...notation,
      }).format(majorOf(value, input.unit, currency));
    case 'count':
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 1, ...notation }).format(value);
  }
}

/** Write one metric series' total the way its unit reads. */
export function formatAnalyticsTotal(series: AnalyticsMetricSeries, locale: string): string | null {
  return formatAnalyticsFigure({
    value: series.total,
    format: analyticsUnitFormat(series.unit),
    unit: series.unit,
    currency: series.currency,
    locale,
  });
}

/* ---------------------------------------------------------- sections, gaps */

/**
 * The section a metric is drawn under: its key's namespace (`ads.clicks` →
 * `ads`). The catalogue already groups keys that way, and a second table of
 * sections would be a second list to keep in step with it.
 */
export function analyticsMetricGroupOf(key: string): string {
  const dot = key.indexOf('.');
  return dot === -1 ? key : key.slice(0, dot);
}

export interface AnalyticsSeriesGroup {
  readonly group: string;
  readonly series: readonly AnalyticsMetricSeries[];
}

/** A dashboard's series by section, in the order the catalogue lists them. */
export function groupAnalyticsSeries(
  series: readonly AnalyticsMetricSeries[],
): AnalyticsSeriesGroup[] {
  const groups = new Map<string, AnalyticsMetricSeries[]>();
  for (const entry of series) {
    const group = analyticsMetricGroupOf(entry.metric);
    const list = groups.get(group) ?? [];
    list.push(entry);
    groups.set(group, list);
  }
  return [...groups.entries()].map(([group, entries]) => ({ group, series: entries }));
}

export interface AnalyticsCoverageGap {
  readonly source: AnalyticsSourceName;
  /** Days in the range this source has not answered for. */
  readonly missing: number;
  /** True when it has answered for none of them — "not measured yet" rather than "gaps". */
  readonly none: boolean;
}

/**
 * The sources a screen must say something about: only those with a missing
 * day, each with how many. A source that answered for every day is not news.
 */
export function analyticsCoverageGaps(
  response: Pick<AnalyticsDashboardResponse, 'coverage' | 'from' | 'to'>,
): AnalyticsCoverageGap[] {
  const span =
    Math.round(
      (Date.parse(`${response.to}T00:00:00Z`) - Date.parse(`${response.from}T00:00:00Z`)) / DAY_MS,
    ) + 1;
  return response.coverage.flatMap((entry) =>
    entry.missing.length === 0
      ? []
      : [
          {
            source: entry.source,
            missing: entry.missing.length,
            none: entry.missing.length >= span,
          },
        ],
  );
}

/** A series' largest measured value, for scaling a chart. `null` when nothing was measured. */
export function analyticsSeriesPeak(series: AnalyticsMetricSeries): number | null {
  const values = series.series.flatMap((point) => (point.value === null ? [] : [point.value]));
  return values.length === 0 ? null : Math.max(...values);
}

/* ------------------------------------------------------ traffic sources */

/**
 * The query parameter a JEIGER link carries to say where it was followed from
 * (`/biz/nori-ramen?via=search`). Only a closed `TrafficSource` travels —
 * never a referrer URL, which is a browsing history (PRD §12 q710).
 */
export const TRAFFIC_SOURCE_PARAM = 'via';

/** `path` with `?via=<source>`, keeping any query and putting it before a `#fragment`. */
export function withTrafficSource(path: string, source: TrafficSource): string {
  const hashAt = path.indexOf('#');
  const base = hashAt === -1 ? path : path.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : path.slice(hashAt);
  const pattern = new RegExp(`([?&])${TRAFFIC_SOURCE_PARAM}=[^&]*`, 'u');
  const next = pattern.test(base)
    ? base.replace(pattern, `$1${TRAFFIC_SOURCE_PARAM}=${source}`)
    : `${base}${base.includes('?') ? '&' : '?'}${TRAFFIC_SOURCE_PARAM}=${source}`;
  return `${next}${hash}`;
}

/**
 * Where a visit came from.
 *
 * A link JEIGER drew says so in `?via=`. With no (or an unknown) value, a
 * visit from another JEIGER page is `other` — some link nobody has tagged —
 * and one with no JEIGER page before it (typed, bookmarked, another site) is
 * `direct`. The caller answers `fromJeiger` from what it can see (a
 * same-origin `document.referrer`, the navigation stack) and never sends that.
 */
export function trafficSourceOf(param: unknown, fromJeiger: boolean): TrafficSource {
  const text = Array.isArray(param) ? undefined : param;
  const match = TRAFFIC_SOURCES.find((source) => source === text);
  if (match !== undefined) return match;
  return fromJeiger ? 'other' : 'direct';
}

/* ------------------------------------------------------------ the beacon */

/** How many events a queue holds before the oldest go — four batches. */
export const ANALYTICS_QUEUE_MAX = ANALYTICS_BATCH_MAX * 4;

const VIEW_EVENTS: ReadonlySet<ClientAnalyticsEvent['type']> = new Set([
  'business.page_view',
  'product.view',
]);

/**
 * The events a surface has seen and not yet sent.
 *
 * A **view** is counted once per subject for as long as the queue lives — a
 * re-render, a focus event or a tab switch is not a second visit — until
 * {@link resetViews} (a new page on the web, a new screen on the phone). A
 * **click** is counted every time: three taps on Call are three calls
 * attempted. Anything the server would refuse is dropped here, and the queue
 * is bounded, so a surface that never gets to send cannot grow without limit.
 */
export class AnalyticsBeaconQueue {
  private events: ClientAnalyticsEvent[] = [];
  private readonly viewed = new Set<string>();

  constructor(private readonly max: number = ANALYTICS_QUEUE_MAX) {}

  get size(): number {
    return this.events.length;
  }

  /** `true` when the event was queued. */
  record(event: ClientAnalyticsEvent): boolean {
    const parsed = ClientAnalyticsEventSchema.safeParse(event);
    if (!parsed.success) return false;
    if (VIEW_EVENTS.has(parsed.data.type)) {
      const key = `${parsed.data.type}:${parsed.data.entityId}`;
      if (this.viewed.has(key)) return false;
      this.viewed.add(key);
    }
    this.events.push(parsed.data);
    if (this.events.length > this.max) this.events = this.events.slice(-this.max);
    return true;
  }

  /** A view may be counted again (a new page, a new screen). */
  resetViews(): void {
    this.viewed.clear();
  }

  /** Every queued event as batches the server accepts; the queue is empty after. */
  drain(): AnalyticsBatch[] {
    const batches: AnalyticsBatch[] = [];
    for (let at = 0; at < this.events.length; at += ANALYTICS_BATCH_MAX) {
      const batch = buildAnalyticsBatch(this.events.slice(at, at + ANALYTICS_BATCH_MAX));
      if (batch !== null) batches.push(batch);
    }
    this.events = [];
    return batches;
  }

  /** Put events back at the front after a send failed (bounded, like `record`). */
  restore(batches: readonly AnalyticsBatch[]): void {
    const back = batches.flatMap((batch) => batch.events);
    this.events = [...back, ...this.events].slice(-this.max);
  }
}
