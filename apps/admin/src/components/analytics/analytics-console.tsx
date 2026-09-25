/**
 * One §40 Analytics console (P89 · TASK-089c · `ANA-1`, `CS-9`, `MON-5`,
 * `HOME-6`; feature map §34, §40).
 *
 * Draws `GET /admin/analytics/dashboards/:dashboard` the way the business
 * console draws a business's own (`apps/business`
 * `components/analytics/analytics-dashboard.tsx`): the same contracts rules
 * (`analytics-presentation.ts`) and the same chart marks (`@jeiger/ui`
 * `BarChart`, `BreakdownBars`), in this console's English with the catalogue's
 * labels. Nothing here decides a figure.
 *
 * - **Unmeasured is never zero** (P85e): a `null` total is a dash and "Not
 *   measured yet", a `null` rate a dash and why, an uncomputed day a dashed tick,
 *   and every source with missing days is named.
 * - **Money is per currency**: a money metric arrives as one series per
 *   currency and is drawn as one tile per currency; nothing adds them.
 * - **No verb on it**: reading figures changes nothing. The controls are the
 *   range links, the subject box (a GET form), the CSV download and the top
 *   lists' links, none of which write.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { BarChart, Button, BreakdownBars, Input } from '@jeiger/ui';
import {
  ANALYTICS_RANGE_PRESETS,
  analyticsCoverageGaps,
  analyticsMetric,
  analyticsRatioFormat,
  analyticsUnitFormat,
  formatAnalyticsFigure,
  formatAnalyticsTotal,
  groupAnalyticsSeries,
  type AnalyticsBreakdown,
  type AnalyticsDashboardResponse,
  type AnalyticsMetricSeries,
  type AnalyticsRangePreset,
} from '@jeiger/contracts';

import { EmptyNotice, Panel, ReadNotice, TableScroll } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  ANALYTICS_SECTION_LABELS,
  ANALYTICS_SOURCE_LABELS,
  analyticsExportHref,
  type AnalyticsConsole,
  type TopList,
} from '@/lib/analytics-consoles';
import type { ReadResult } from '@/lib/server/read';
import type { TopRow } from '@/lib/server/analytics';

/** Admin is English-only; the API's catalogue labels are English. */
const LOCALE = 'en';

function day(value: string): string {
  return new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(`${value}T00:00:00Z`),
  );
}

function shortDay(value: string): string {
  return new Intl.DateTimeFormat(LOCALE, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${value}T00:00:00Z`));
}

function withCurrency(label: string, currency: string | null): string {
  return currency === null ? label : `${label} (${currency})`;
}

/** `?days=N` (and the subject, when one is set) on this console's own path. */
function rangeHref(path: string, days: AnalyticsRangePreset, subjectId?: string): string {
  const query = new URLSearchParams({ days: String(days) });
  if (subjectId !== undefined) query.set('subjectId', subjectId);
  return `${path}?${query.toString()}`;
}

export function AnalyticsRangeLinks({
  path,
  preset,
  subjectId,
}: {
  readonly path: string;
  readonly preset: AnalyticsRangePreset;
  readonly subjectId?: string | undefined;
}): React.JSX.Element {
  return (
    <nav aria-label="Range">
      <ul className="flex flex-wrap gap-2 text-sm">
        {ANALYTICS_RANGE_PRESETS.map((days) => (
          <li key={days}>
            <Link
              href={rangeHref(path, days, subjectId) as Route}
              aria-current={days === preset ? 'page' : undefined}
              className="rounded-pill border border-border px-3 py-1 aria-[current=page]:border-brand aria-[current=page]:font-medium"
            >
              Last {days} days
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The one box a Business or Organizer console adds: narrow to one subject. */
export function SubjectForm({
  kind,
  preset,
  subjectId,
}: {
  readonly kind: 'business' | 'group';
  readonly preset: AnalyticsRangePreset;
  readonly subjectId: string | undefined;
}): React.JSX.Element {
  return (
    <form className="flex flex-wrap items-end gap-2" aria-label={`One ${kind}`}>
      <input type="hidden" name="days" value={preset} />
      <Input
        name="subjectId"
        label={kind === 'business' ? 'Business id' : 'Group id'}
        mono
        defaultValue={subjectId ?? ''}
        placeholder="every one"
      />
      <Button type="submit" size="sm" variant="secondary">
        Show
      </Button>
    </form>
  );
}

export function AnalyticsFigures({
  read,
}: {
  readonly read: ReadResult<AnalyticsDashboardResponse>;
}): React.JSX.Element {
  if (!read.ok) {
    return (
      <Panel title="Figures">
        <ReadNotice reason={read.reason} />
      </Panel>
    );
  }
  const data = read.data;
  const gaps = analyticsCoverageGaps(data);
  const axis = { start: shortDay(data.from), end: shortDay(data.to) };

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-foreground-muted">
        {day(data.from)} to {day(data.to)}, UTC days (PRD §12 q709).
        {data.subject.id === null ? null : (
          <>
            {' '}
            Narrowed to <span className="font-mono">{data.subject.id}</span>.
          </>
        )}
      </p>

      {gaps.length === 0 ? null : (
        <Panel
          title="Not measured yet"
          description="A day a source has not answered for is drawn as a dash, never as zero. Figures that depend on these sources are incomplete."
        >
          <ul className="list-disc space-y-1 pl-5 text-sm" data-testid="analytics-coverage">
            {gaps.map((gap) => (
              <li key={gap.source}>
                {ANALYTICS_SOURCE_LABELS[gap.source]}:{' '}
                {gap.none
                  ? 'not measured yet in this range.'
                  : `${gap.missing} ${gap.missing === 1 ? 'day' : 'days'} in this range not measured yet.`}
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {groupAnalyticsSeries(data.metrics).map((group) => (
        <Panel key={group.group} title={ANALYTICS_SECTION_LABELS[group.group] ?? group.group}>
          <ul className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
            {group.series.map((series) => (
              <MetricTile
                key={`${series.metric}:${series.currency ?? ''}`}
                series={series}
                axis={axis}
              />
            ))}
          </ul>
        </Panel>
      ))}

      {data.ratios.length === 0 ? null : (
        <Panel title="Rates">
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
            {data.ratios.map((ratio) => {
              const text = formatAnalyticsFigure({
                value: ratio.value,
                format: analyticsRatioFormat(ratio.ratio),
                currency: ratio.currency,
                locale: LOCALE,
              });
              return (
                <div key={`${ratio.ratio}:${ratio.currency ?? ''}`} data-ratio={ratio.ratio}>
                  <dt className="text-sm text-foreground-muted">
                    {withCurrency(ratio.label, ratio.currency)}
                  </dt>
                  <dd className="type-h3 tabular-nums">{text ?? '—'}</dd>
                  {text === null ? (
                    <dd className="text-xs text-foreground-subtle">
                      Nothing to divide yet: a figure it needs is zero or not measured.
                    </dd>
                  ) : null}
                </div>
              );
            })}
          </dl>
        </Panel>
      )}

      {data.breakdowns.length === 0 ? null : (
        <Panel title="Slices">
          <div className="grid gap-6 lg:grid-cols-2">
            {data.breakdowns.map((breakdown) => (
              <BreakdownBars
                key={`${breakdown.metric}:${breakdown.dimension}:${breakdown.currency ?? ''}`}
                title={withCurrency(
                  `${analyticsMetric(breakdown.metric)?.label ?? breakdown.metric} by ${breakdown.dimension}`,
                  breakdown.currency,
                )}
                rows={breakdownRows(breakdown)}
                emptyLabel="Nothing recorded in this range."
              />
            ))}
          </div>
        </Panel>
      )}

      {data.hourOfDay.length === 0 ? null : (
        <Panel title="Time of day" description="Hours are UTC.">
          <div className="grid gap-6 lg:grid-cols-2">
            {data.hourOfDay.map((histogram) => {
              const title = `${analyticsMetric(histogram.metric)?.label ?? histogram.metric} by hour (UTC)`;
              const count = new Intl.NumberFormat(LOCALE);
              return (
                <div key={histogram.metric} className="flex flex-col gap-2">
                  <h3 className="type-label text-foreground-muted">{title}</h3>
                  <BarChart
                    title={title}
                    points={histogram.hours.map((value, hour) => ({
                      key: String(hour),
                      label: `${String(hour).padStart(2, '0')}:00`,
                      value,
                      display: count.format(value),
                    }))}
                    unmeasuredLabel="Not measured"
                    tableLabel="Show as a table"
                    columns={{ label: 'Hour (UTC)', value: 'Count' }}
                    axis={{ start: '00:00', end: '23:00' }}
                  />
                </div>
              );
            })}
          </div>
        </Panel>
      )}
    </div>
  );
}

function MetricTile({
  series,
  axis,
}: {
  readonly series: AnalyticsMetricSeries;
  readonly axis: { readonly start: string; readonly end: string };
}): React.JSX.Element {
  const total = formatAnalyticsTotal(series, LOCALE);
  const heading = withCurrency(series.label, series.currency);
  const measured = series.series.some((point) => point.value !== null);
  const format = analyticsUnitFormat(series.unit);

  return (
    <li className="flex min-w-0 flex-col gap-2" data-metric={series.metric}>
      <div>
        <h3 className="text-sm text-foreground-muted">{heading}</h3>
        <p className="type-h3 tabular-nums" data-testid="analytics-total">
          {total ?? '—'}
        </p>
        <p className="text-xs text-foreground-subtle">
          {total === null ? 'Not measured yet' : series.aggregate === 'last' ? 'Latest' : 'Total'}
        </p>
      </div>
      {measured ? (
        <BarChart
          size="sm"
          title={heading}
          points={series.series.map((point) => ({
            key: point.date,
            label: shortDay(point.date),
            value: point.value,
            display: formatAnalyticsFigure({
              value: point.value,
              format,
              unit: series.unit,
              currency: series.currency,
              locale: LOCALE,
            }),
          }))}
          unmeasuredLabel="Not measured"
          tableLabel="Show as a table"
          columns={{ label: 'Day (UTC)', value: heading }}
          axis={axis}
        />
      ) : null}
    </li>
  );
}

function breakdownRows(
  breakdown: AnalyticsBreakdown,
): { key: string; label: string; value: number; display: string }[] {
  const unit = analyticsMetric(breakdown.metric)?.unit ?? 'count';
  const regions = new Intl.DisplayNames([LOCALE], { type: 'region' });
  return breakdown.rows.map((row) => ({
    key: row.value,
    label:
      row.value === ''
        ? 'Not recorded'
        : breakdown.dimension === 'region'
          ? `${regions.of(row.value) ?? row.value} (${row.value})`
          : row.value,
    value: row.total,
    display:
      formatAnalyticsFigure({
        value: row.total,
        format: analyticsUnitFormat(unit),
        unit,
        currency: breakdown.currency,
        locale: LOCALE,
      }) ?? String(row.total),
  }));
}

export function TopListPanel({
  list,
  read,
  narrowPath,
}: {
  readonly list: TopList;
  readonly read: ReadResult<readonly TopRow[]>;
  /** Where a business or group row narrows this console to that subject. */
  readonly narrowPath?: ((subjectId: string) => string) | undefined;
}): React.JSX.Element {
  const unit = analyticsMetric(list.metric)?.unit ?? 'count';
  return (
    <Panel
      title={list.title}
      description={`Ranked by ${analyticsMetric(list.metric)?.label ?? list.metric} over the range. Names are the owner's public page; a subject it no longer publishes shows its id.`}
    >
      {!read.ok ? (
        <ReadNotice reason={read.reason} />
      ) : read.data.length === 0 ? (
        <EmptyNotice>Nothing recorded in this range.</EmptyNotice>
      ) : (
        <TableScroll>
          <DataTable
            caption={list.title}
            empty="Nothing recorded in this range."
            columns={[
              { key: 'rank', header: '#', mono: true, numeric: true },
              { key: 'name', header: 'Name' },
              { key: 'total', header: 'Total', mono: true, numeric: true },
            ]}
            rows={read.data.map((row, index) => {
              const name = row.name ?? (
                <span>
                  <span className="font-mono">{row.subjectId}</span>{' '}
                  <span className="text-foreground-subtle">(not published)</span>
                </span>
              );
              return {
                key: `${row.subjectId}:${row.currency ?? ''}`,
                cells: {
                  rank: index + 1,
                  name:
                    narrowPath === undefined ? (
                      name
                    ) : (
                      <Link
                        className="text-link underline underline-offset-2"
                        href={narrowPath(row.subjectId) as Route}
                      >
                        {name}
                      </Link>
                    ),
                  total:
                    formatAnalyticsFigure({
                      value: row.total,
                      format: analyticsUnitFormat(unit),
                      unit,
                      currency: row.currency,
                      locale: LOCALE,
                    }) ?? String(row.total),
                },
              };
            })}
          />
        </TableScroll>
      )}
    </Panel>
  );
}

export function ExportLink({
  console: entry,
  range,
  subjectId,
}: {
  readonly console: AnalyticsConsole;
  readonly range: { readonly from: string; readonly to: string };
  readonly subjectId?: string | undefined;
}): React.JSX.Element {
  return (
    <Button asChild variant="secondary" size="sm">
      <a
        href={analyticsExportHref(entry.dashboard, range, subjectId)}
        download
        data-testid="analytics-export"
      >
        Download CSV
      </a>
    </Button>
  );
}
