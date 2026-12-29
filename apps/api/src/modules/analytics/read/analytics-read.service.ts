/**
 * The read models (P89 · `ANA-1`, `HOME-6`, `CS-9`, `MON-5`; feature map §34).
 *
 * Every dashboard is a row of `ANALYTICS_DASHBOARDS` — the metrics, the ratios,
 * the slices and the hour-of-day charts it draws — read from `analytics_facts`
 * for one subject and a range of UTC days. This service reads rows and asks the
 * contracts' pure functions (`summariseMetric`, `computeRatios`,
 * `hourOfDayHistogram`) what they mean, so the arithmetic a console and a test
 * see is the same arithmetic.
 *
 * **Nothing here decides who may read what.** The routes do that — a
 * business's own dashboard behind `permission.business.analytics` at the
 * business, a group's behind `permission.group.analytics` at the group, §40's
 * behind `permission.analytics.view` — and a dashboard is always read for the
 * subject the route resolved, never one the caller named in a query.
 *
 * **The range is UTC days, ending yesterday by default** — the last day the
 * nightly pass has computed. Today reads as unmeasured rather than as a
 * morning's partial count dressed up as a day (PRD §12 q709).
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ANALYTICS_DASHBOARDS,
  ORGANIZATION_BREAKDOWN_CSV_COLUMNS,
  analyticsDaysBetween,
  analyticsMetric,
  computeRatios,
  hourOfDayHistogram,
  organizationBreakdownCsvRows,
  resultsByLocation,
  summariseMetric,
  toCsv,
  utcDayOf,
  type AnalyticsBreakdown,
  type AnalyticsDashboardName,
  type AnalyticsDashboardResponse,
  type AnalyticsMetricDefinition,
  type AnalyticsMetricSeries,
  type AnalyticsSourceName,
  type AnalyticsSubjectType,
  type AnalyticsTopResponse,
  type OrganizationLocationResults,
} from '@jeiger/contracts';

import {
  ORGANIZATION_LOCATIONS,
  type OrganizationLocationsPort,
} from '../../business/organizations/organization-locations.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { AnalyticsFactStore, type StoredFact } from '../facts/analytics-fact.store.js';

const DAY_MS = 86_400_000;
/** Days a range covers when the caller names no `from`. */
const DEFAULT_RANGE_DAYS = 30;

/** A range the caller asked for that cannot be read. Answered 400. */
export class AnalyticsRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnalyticsRangeError';
  }
}

export interface AnalyticsRangeInput {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}

interface ResolvedRange {
  readonly from: string;
  readonly to: string;
  readonly days: string[];
  readonly start: Date;
  readonly until: Date;
}

const midnight = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

@Injectable()
export class AnalyticsReadService {
  constructor(
    private readonly store: AnalyticsFactStore,
    private readonly config: ConfigStore,
    // TASK-337. Optional so a hand-built reader, and a root without the port, breaks nothing down.
    @Optional()
    @Inject(ORGANIZATION_LOCATIONS)
    private readonly organizations?: OrganizationLocationsPort,
  ) {}

  /**
   * TASK-337 · an organization's totals over the range, taken apart by
   * location (§27 "multi-location analytics").
   *
   * Only **summed** metrics: an average or a level of several shops is not the
   * sum of theirs. A location's fact counts on the days the owner's port says
   * it was a location — the rule the organization's own facts were derived by
   * — and what the locations do not account for is reported as `unattributed`
   * rather than assumed away, so every row adds up.
   */
  async byLocation(
    organizationId: string,
    rangeInput: AnalyticsRangeInput,
    now: Date = new Date(),
  ): Promise<OrganizationLocationResults> {
    const range = await this.resolveRange(rangeInput, now);
    const metrics = ANALYTICS_DASHBOARDS.organization.metrics.flatMap((key) => {
      const metric = analyticsMetric(key);
      return metric === undefined ||
        metric.aggregate !== 'sum' ||
        !metric.subjects.includes('organization') ||
        !metric.subjects.includes('business')
        ? []
        : [metric];
    });
    const keys = metrics.map((metric) => metric.key);
    const port = this.organizations;
    const [memberships, groups, totals] = await Promise.all([
      port === undefined ? [] : port.locationDaysOf(organizationId, range.start, range.until),
      port === undefined ? [] : port.locationGroupsOf(organizationId),
      this.store.facts({
        grain: 'day',
        metrics: keys,
        subjectType: 'organization',
        subjectId: organizationId,
        from: range.start,
        until: range.until,
        totals: true,
      }),
    ]);
    const facts = await this.store.factsOfSubjects({
      subjectType: 'business',
      subjectIds: memberships.map((membership) => membership.businessId),
      metrics: keys,
      from: range.start,
      until: range.until,
    });

    const rows = resultsByLocation(
      totals.map((fact) => ({
        metric: fact.metric,
        currency: fact.currency ?? '',
        value: fact.value,
      })),
      facts.flatMap((fact) =>
        fact.subjectId === null
          ? []
          : [
              {
                metric: fact.metric,
                currency: fact.currency ?? '',
                businessId: fact.subjectId,
                day: utcDayOf(fact.bucketStart),
                value: fact.value,
              },
            ],
      ),
      new Map(memberships.map((membership) => [membership.businessId, new Set(membership.days)])),
    );
    const listed = new Set(memberships.map((membership) => membership.businessId));
    return {
      from: range.from,
      to: range.to,
      locations: memberships
        .map((membership) => ({ businessId: membership.businessId, name: membership.name }))
        .toSorted((a, b) => (a.name ?? '').localeCompare(b.name ?? '')),
      groups: groups.map((group) => ({
        id: group.id,
        name: group.name,
        // A member that was never a location in this range has no figure to add.
        businessIds: group.businessIds.filter((businessId) => listed.has(businessId)),
      })),
      metrics: rows.map((row) => {
        const definition = metrics.find((metric) => metric.key === row.metric);
        return {
          key: row.metric,
          label: definition?.label ?? row.metric,
          unit: definition?.unit ?? 'count',
          currency: row.currency === '' ? null : row.currency,
          total: row.total,
          byLocation: row.byLocation,
          unattributed: row.unattributed,
        };
      }),
    };
  }

  /**
   * One dashboard for one subject. `subjectId` null reads the platform — only
   * §40's dashboards may do that, and the routes are what ensure it.
   */
  async dashboard(
    name: AnalyticsDashboardName,
    subjectId: string | null,
    rangeInput: AnalyticsRangeInput,
    now: Date = new Date(),
  ): Promise<AnalyticsDashboardResponse> {
    const definition = ANALYTICS_DASHBOARDS[name];
    const subjectType: AnalyticsSubjectType =
      subjectId === null ? 'platform' : definition.subjectType;
    const range = await this.resolveRange(rangeInput, now);
    const metrics = definition.metrics.flatMap((key) => {
      const metric = analyticsMetric(key);
      return metric === undefined || !metric.subjects.includes(subjectType) ? [] : [metric];
    });
    const sources = [...new Set(metrics.map((metric) => metric.source))];

    const [measured, totals, slices, hours] = await Promise.all([
      this.store.measuredDays(sources, range.start, range.until),
      this.store.facts({
        grain: 'day',
        metrics: metrics.map((metric) => metric.key),
        subjectType,
        subjectId,
        from: range.start,
        until: range.until,
        totals: true,
      }),
      this.store.facts({
        grain: 'day',
        metrics: [...new Set(definition.breakdowns.map((breakdown) => breakdown.metric))],
        subjectType,
        subjectId,
        from: range.start,
        until: range.until,
        totals: false,
      }),
      this.store.facts({
        grain: 'hour',
        metrics: definition.hourOfDay.filter((key) => metrics.some((metric) => metric.key === key)),
        subjectType,
        subjectId,
        from: range.start,
        until: range.until,
        totals: true,
      }),
    ]);

    const measuredOf = (source: AnalyticsSourceName): Set<string> =>
      measured.get(source) ?? new Set();

    const series: AnalyticsMetricSeries[] = metrics.flatMap((metric) =>
      summariseMetric({
        definition: metric,
        days: range.days,
        measured: measuredOf(metric.source),
        values: totals
          .filter((fact) => fact.metric === metric.key)
          .map((fact) => ({
            date: utcDayOf(fact.bucketStart),
            currency: fact.currency ?? '',
            value: fact.value,
          })),
      }),
    );

    const breakdowns: AnalyticsBreakdown[] = definition.breakdowns.flatMap((breakdown) => {
      const metric = metrics.find((candidate) => candidate.key === breakdown.metric);
      return metric === undefined
        ? []
        : breakdownOf(metric, breakdown.dimension, slices, measuredOf(metric.source));
    });

    return {
      dashboard: name,
      subject: { type: subjectType, id: subjectId },
      from: range.from,
      to: range.to,
      timezone: 'UTC',
      metrics: series,
      ratios: computeRatios(definition.ratios, series),
      breakdowns,
      hourOfDay: [...new Set(hours.map((fact) => fact.metric))].toSorted().map((metric) => ({
        metric,
        hours: hourOfDayHistogram(hours.filter((fact) => fact.metric === metric)),
      })),
      coverage: sources.map((source) => ({
        source,
        missing: range.days.filter((day) => !measuredOf(source).has(day)),
      })),
    };
  }

  /**
   * The dashboard as CSV: one row per metric, currency and day.
   *
   * TASK-337 · an organization's file also carries the page's "By location" and
   * "By location group" tables. Three columns are **appended** to the six every
   * analytics CSV has, and the breakdown rows follow the daily ones, so the
   * first six cells of every existing row are what they always were. A
   * breakdown row is a total over the range: its `date` is empty and its
   * `breakdown` cell says what it is, where a daily row leaves that cell empty.
   * Every cell goes through `toCsv`, so a location's or a group's name is
   * quoted and made inert like the rest.
   */
  async csv(
    name: AnalyticsDashboardName,
    subjectId: string | null,
    rangeInput: AnalyticsRangeInput,
    now: Date = new Date(),
  ): Promise<string> {
    const view = await this.dashboard(name, subjectId, rangeInput, now);
    const header = ['date', 'metric', 'label', 'unit', 'currency', 'value'];
    const daily = (pad: readonly string[]): (string | number | null)[][] =>
      view.metrics.flatMap((metric) =>
        metric.series.map((point) =>
          [
            point.date,
            metric.metric,
            metric.label,
            metric.unit,
            metric.currency,
            point.value,
          ].concat(pad),
        ),
      );
    if (name !== 'organization' || subjectId === null) return toCsv(header, daily([]));

    // The range the dashboard resolved, so both halves of the file cover the same days.
    const results = await this.byLocation(subjectId, { from: view.from, to: view.to }, now);
    return toCsv(
      header.concat(ORGANIZATION_BREAKDOWN_CSV_COLUMNS),
      daily(ORGANIZATION_BREAKDOWN_CSV_COLUMNS.map(() => '')).concat(
        organizationBreakdownCsvRows(results).map((row) => Array.from(row)),
      ),
    );
  }

  /** The subjects that led one metric over a range. */
  async top(
    input: {
      readonly metric: string;
      readonly subjectType: 'business' | 'group' | 'product';
      readonly limit: number;
    } & AnalyticsRangeInput,
    now: Date = new Date(),
  ): Promise<AnalyticsTopResponse> {
    const definition = analyticsMetric(input.metric);
    if (definition === undefined) {
      throw new AnalyticsRangeError(`"${input.metric}" is not a catalogued metric.`);
    }
    if (!definition.subjects.includes(input.subjectType)) {
      throw new AnalyticsRangeError(`"${input.metric}" is not counted per ${input.subjectType}.`);
    }
    if (definition.aggregate !== 'sum') {
      throw new AnalyticsRangeError(`"${input.metric}" is a level, not a count over a range.`);
    }
    const range = await this.resolveRange(input, now);
    const items = await this.store.top({
      metric: input.metric,
      subjectType: input.subjectType,
      from: range.start,
      until: range.until,
      limit: input.limit,
    });
    return {
      metric: input.metric,
      subjectType: input.subjectType,
      from: range.from,
      to: range.to,
      items,
    };
  }

  private async resolveRange(input: AnalyticsRangeInput, now: Date): Promise<ResolvedRange> {
    const today = utcDayOf(now);
    const yesterday = utcDayOf(new Date(midnight(today).getTime() - DAY_MS));
    const to = input.to ?? yesterday;
    const from =
      input.from ?? utcDayOf(new Date(midnight(to).getTime() - (DEFAULT_RANGE_DAYS - 1) * DAY_MS));
    if (from > to) throw new AnalyticsRangeError('`from` is after `to`.');
    if (to > today) throw new AnalyticsRangeError('`to` is in the future.');
    const days = analyticsDaysBetween(from, to);
    const max = await this.config.get('analytics.max_range_days');
    if (days.length > max) {
      throw new AnalyticsRangeError(`A range may cover at most ${max} days.`);
    }
    return {
      from,
      to,
      days,
      start: midnight(from),
      until: new Date(midnight(to).getTime() + DAY_MS),
    };
  }
}

/**
 * One metric sliced by one dimension, over the measured days: summed for a
 * flow, the last measured day's slices for a level. Largest first.
 */
function breakdownOf(
  metric: AnalyticsMetricDefinition,
  dimension: AnalyticsBreakdown['dimension'],
  slices: readonly StoredFact[],
  measured: ReadonlySet<string>,
): AnalyticsBreakdown[] {
  let rows = slices.filter(
    (fact) =>
      fact.metric === metric.key &&
      fact.dimKey === dimension &&
      measured.has(utcDayOf(fact.bucketStart)),
  );
  if (metric.aggregate === 'last') {
    const last = rows
      .map((fact) => utcDayOf(fact.bucketStart))
      .toSorted()
      .at(-1);
    rows = rows.filter((fact) => utcDayOf(fact.bucketStart) === last);
  }
  const currencies = [...new Set(rows.map((fact) => fact.currency))].toSorted((a, b) =>
    (a ?? '').localeCompare(b ?? ''),
  );
  const perCurrency = currencies.length === 0 ? [null] : currencies;
  return perCurrency.map((currency) => {
    const totals = new Map<string, number>();
    for (const fact of rows) {
      if (fact.currency !== currency || fact.dimValue === null) continue;
      totals.set(fact.dimValue, (totals.get(fact.dimValue) ?? 0) + fact.value);
    }
    return {
      metric: metric.key,
      dimension,
      currency,
      rows: [...totals]
        .map(([value, total]) => ({ value, total }))
        .toSorted((a, b) => b.total - a.total || a.value.localeCompare(b.value)),
    };
  });
}
