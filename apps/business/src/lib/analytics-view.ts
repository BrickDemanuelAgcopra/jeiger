/**
 * The vocabulary the business and organizer analytics screens share (P89 ·
 * TASK-089b · `HOME-6`, `ANA-1`; feature map §34).
 *
 * Not `server-only`, so a unit test can hold it to the contracts catalogue in
 * both directions (P85e): every metric, ratio, section, source and traffic
 * source either dashboard can draw has a sentence in `messages/`, and nothing
 * here names a key the catalogue does not.
 *
 * The rules themselves — what "the last 30 days" is, how a rate is written,
 * which sources a gap names — are `@jeiger/contracts`' `analytics-presentation`,
 * shared with §40's consoles.
 */

import {
  ANALYTICS_DASHBOARDS,
  analyticsUnitFormat,
  formatAnalyticsFigure,
  type AnalyticsMetricSeries,
  type AnalyticsRangePreset,
} from '@jeiger/contracts';
import type { BarChartPoint } from '@jeiger/ui';

/**
 * The dashboards this console draws: a business about itself, a group about
 * itself, a Pro Network about its groups (P100i over P100c's `network` row),
 * and an enterprise organization about its locations (P101h over P101b's
 * `organization` row).
 */
export const CONSOLE_DASHBOARDS = ['business', 'organizer', 'network', 'organization'] as const;
export type ConsoleDashboard = (typeof CONSOLE_DASHBOARDS)[number];

/** Which subject each dashboard is read for — and the query value the export route takes. */
export const ANALYTICS_EXPORT_SUBJECTS = ['business', 'group', 'network', 'organization'] as const;
export type AnalyticsExportSubject = (typeof ANALYTICS_EXPORT_SUBJECTS)[number];

export const SUBJECT_OF: Readonly<Record<ConsoleDashboard, AnalyticsExportSubject>> = {
  business: 'business',
  organizer: 'group',
  network: 'network',
  organization: 'organization',
};

export function isExportSubject(value: unknown): value is AnalyticsExportSubject {
  return ANALYTICS_EXPORT_SUBJECTS.some((subject) => subject === value);
}

/** The BFF route that streams the CSV (behind `analytics.pro` at the API). */
export const ANALYTICS_EXPORT_PATH = '/api/analytics/export';

export function analyticsExportHref(
  subject: AnalyticsExportSubject,
  id: string,
  range: { readonly from: string; readonly to: string },
): string {
  const query = new URLSearchParams({ subject, id, from: range.from, to: range.to });
  return `${ANALYTICS_EXPORT_PATH}?${query.toString()}`;
}

/** `?days=7` on the page's own path. */
export function analyticsRangeHref(path: string, preset: AnalyticsRangePreset): string {
  return `${path}?days=${preset}`;
}

/** Every metric key either console dashboard can draw. */
export function consoleMetricKeys(): string[] {
  return [
    ...new Set(
      CONSOLE_DASHBOARDS.flatMap((name): readonly string[] => ANALYTICS_DASHBOARDS[name].metrics),
    ),
  ];
}

export function consoleRatioKeys(): string[] {
  return [
    ...new Set(
      CONSOLE_DASHBOARDS.flatMap((name): readonly string[] => ANALYTICS_DASHBOARDS[name].ratios),
    ),
  ];
}

/**
 * A series as chart points. The date label is formatted **in UTC**, because the
 * bucket is a UTC day (PRD §12 q709) and formatting midnight UTC in a western
 * zone would label every bar with the day before.
 */
export function seriesPoints(series: AnalyticsMetricSeries, locale: string): BarChartPoint[] {
  const date = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  return series.series.map((point) => ({
    key: point.date,
    label: date.format(new Date(`${point.date}T00:00:00Z`)),
    value: point.value,
    display: formatAnalyticsFigure({
      value: point.value,
      format: analyticsUnitFormat(series.unit),
      unit: series.unit,
      currency: series.currency,
      locale,
    }),
  }));
}

/** Twenty-four hour buckets as chart points, `00:00`…`23:00` UTC. */
export function hourPoints(hours: readonly number[], locale: string): BarChartPoint[] {
  const count = new Intl.NumberFormat(locale);
  return hours.map((value, hour) => ({
    key: String(hour),
    label: `${String(hour).padStart(2, '0')}:00`,
    value,
    display: count.format(value),
  }));
}

/** A UTC day as a reader's date, for the range line. */
export function formatUtcDay(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );
}
