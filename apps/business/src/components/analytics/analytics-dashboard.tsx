/**
 * One analytics read model, drawn (P89 · TASK-089b · `HOME-6`, `ANA-1`; feature
 * map §34 Business dashboard, Organizer / Pro dashboard).
 *
 * The business console and the group console draw the same response shape, so
 * they draw it with one component. It decides nothing: which metrics, ratios,
 * slices and hour charts exist is the dashboard's row in `ANALYTICS_DASHBOARDS`,
 * already applied by the API; how a figure is written and which sources a gap
 * names are `@jeiger/contracts`' presentation helpers.
 *
 * **Unmeasured is never zero.** A `null` total is a dash and "Not measured yet";
 * a `null` ratio is a dash and the sentence saying why it cannot be divided; a
 * day nobody computed is a dashed tick on the chart, not a missing bar; and a
 * source with missing days is named at the top in words (P85e, PRD §12 q709).
 *
 * **No verb on it.** Reading your own figures changes nothing, so the only
 * controls are the range links and the export — which is a download, not a form.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { BarChart, BreakdownBars } from '@jeiger/ui';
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

import { Panel } from '@/components/panel';
import { analyticsRangeHref, formatUtcDay, hourPoints, seriesPoints } from '@/lib/analytics-view';

type Translate = Awaited<ReturnType<typeof getTranslations<'analytics'>>>;

export async function AnalyticsRangeNav({
  path,
  preset,
}: {
  readonly path: string;
  readonly preset: AnalyticsRangePreset;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('analytics');
  return (
    <nav aria-label={t('rangeLabel')}>
      <ul className="flex flex-wrap gap-2 text-sm">
        {ANALYTICS_RANGE_PRESETS.map((days) => (
          <li key={days}>
            <Link
              href={analyticsRangeHref(path, days) as Route}
              aria-current={days === preset ? 'page' : undefined}
              className="rounded-pill border border-border px-3 py-1 aria-[current=page]:border-brand aria-[current=page]:font-medium"
            >
              {t('range', { days })}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export async function AnalyticsDashboard({
  data,
}: {
  readonly data: AnalyticsDashboardResponse;
}): Promise<React.JSX.Element> {
  const [t, locale] = await Promise.all([getTranslations('analytics'), getLocale()]);
  const gaps = analyticsCoverageGaps(data);
  const axis = { start: formatUtcDay(data.from, locale), end: formatUtcDay(data.to, locale) };

  const metricLabel = (series: Pick<AnalyticsMetricSeries, 'metric' | 'label'>): string =>
    t.has(`metrics.${series.metric}`) ? t(`metrics.${series.metric}`) : series.label;

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-foreground-muted">
        {t('rangeLine', { from: axis.start, to: axis.end })}
      </p>

      {gaps.length === 0 ? null : (
        <Panel title={t('coverage.title')} description={t('coverage.hint')}>
          <ul className="list-disc space-y-1 pl-5 text-sm" data-testid="analytics-coverage">
            {gaps.map((gap) => {
              const source = t.has(`sources.${gap.source}`)
                ? t(`sources.${gap.source}`)
                : gap.source;
              return (
                <li key={gap.source}>
                  {gap.none
                    ? t('coverage.none', { source })
                    : t('coverage.some', { source, missing: gap.missing })}
                </li>
              );
            })}
          </ul>
        </Panel>
      )}

      {groupAnalyticsSeries(data.metrics).map((group) => (
        <Panel
          key={group.group}
          title={t.has(`sections.${group.group}`) ? t(`sections.${group.group}`) : group.group}
        >
          <ul className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
            {group.series.map((series) => (
              <MetricTile
                key={`${series.metric}:${series.currency ?? ''}`}
                series={series}
                label={metricLabel(series)}
                locale={locale}
                axis={axis}
                t={t}
              />
            ))}
          </ul>
        </Panel>
      ))}

      {data.ratios.length === 0 ? null : (
        <Panel title={t('ratios.title')}>
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
            {data.ratios.map((ratio) => {
              const text = formatAnalyticsFigure({
                value: ratio.value,
                format: analyticsRatioFormat(ratio.ratio),
                currency: ratio.currency,
                locale,
              });
              const label = t.has(`ratios.${ratio.ratio}`)
                ? t(`ratios.${ratio.ratio}`)
                : ratio.label;
              return (
                <div key={`${ratio.ratio}:${ratio.currency ?? ''}`} data-ratio={ratio.ratio}>
                  <dt className="text-sm text-foreground-muted">
                    {label}
                    {ratio.currency === null
                      ? null
                      : ` (${t('columns.currency', { currency: ratio.currency })})`}
                  </dt>
                  <dd className="type-h3 tabular-nums">{text ?? '—'}</dd>
                  {text === null ? (
                    <dd className="text-xs text-foreground-subtle">{t('ratios.null')}</dd>
                  ) : null}
                </div>
              );
            })}
          </dl>
        </Panel>
      )}

      {data.breakdowns.length === 0 ? null : (
        <Panel title={t('breakdowns.title')}>
          <div className="grid gap-6 lg:grid-cols-2">
            {data.breakdowns.map((breakdown) => (
              <BreakdownBars
                key={`${breakdown.metric}:${breakdown.dimension}:${breakdown.currency ?? ''}`}
                title={t('breakdowns.heading', {
                  metric: metricLabel({ metric: breakdown.metric, label: breakdown.metric }),
                  dimension: t(`breakdowns.dimensions.${breakdown.dimension}`),
                })}
                rows={breakdownRows(breakdown, locale, t)}
                emptyLabel={t('breakdowns.empty')}
              />
            ))}
          </div>
        </Panel>
      )}

      {data.hourOfDay.length === 0 ? null : (
        <Panel title={t('hours.title')} description={t('hours.hint')}>
          <div className="grid gap-6 lg:grid-cols-2">
            {data.hourOfDay.map((histogram) => {
              const title = t('hours.heading', {
                metric: metricLabel({ metric: histogram.metric, label: histogram.metric }),
              });
              return (
                <div key={histogram.metric} className="flex flex-col gap-2">
                  <h3 className="type-label text-foreground-muted">{title}</h3>
                  <BarChart
                    title={title}
                    points={hourPoints(histogram.hours, locale)}
                    unmeasuredLabel={t('unmeasured')}
                    tableLabel={t('table')}
                    columns={{ label: t('columns.hour'), value: t('columns.value') }}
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
  label,
  locale,
  axis,
  t,
}: {
  readonly series: AnalyticsMetricSeries;
  readonly label: string;
  readonly locale: string;
  readonly axis: { readonly start: string; readonly end: string };
  readonly t: Translate;
}): React.JSX.Element {
  const total = formatAnalyticsTotal(series, locale);
  const heading =
    series.currency === null
      ? label
      : `${label} (${t('columns.currency', { currency: series.currency })})`;
  const measured = series.series.some((point) => point.value !== null);

  return (
    <li className="flex min-w-0 flex-col gap-2" data-metric={series.metric}>
      <div>
        <h3 className="text-sm text-foreground-muted">{heading}</h3>
        <p className="type-h3 tabular-nums" data-testid="analytics-total">
          {total ?? '—'}
        </p>
        <p className="text-xs text-foreground-subtle">
          {total === null
            ? t('notMeasuredYet')
            : series.aggregate === 'last'
              ? t('latest')
              : t('total')}
        </p>
      </div>
      {measured ? (
        <BarChart
          size="sm"
          title={heading}
          points={seriesPoints(series, locale)}
          unmeasuredLabel={t('unmeasured')}
          tableLabel={t('table')}
          columns={{ label: t('columns.day'), value: heading }}
          axis={axis}
        />
      ) : null}
    </li>
  );
}

function breakdownRows(
  breakdown: AnalyticsBreakdown,
  locale: string,
  t: Translate,
): { key: string; label: string; value: number; display: string }[] {
  const count = new Intl.NumberFormat(locale);
  const unit = analyticsMetric(breakdown.metric)?.unit ?? 'count';
  const regions = new Intl.DisplayNames([locale], { type: 'region' });
  return breakdown.rows.map((row) => {
    let label = row.value;
    if (row.value === '') label = t('breakdowns.values.unknown');
    else if (breakdown.dimension === 'source' && t.has(`breakdowns.values.source.${row.value}`)) {
      label = t(`breakdowns.values.source.${row.value}`);
    } else if (breakdown.dimension === 'region') {
      label = regions.of(row.value) ?? row.value;
    }
    return {
      key: row.value,
      label,
      value: row.total,
      display:
        formatAnalyticsFigure({
          value: row.total,
          format: analyticsUnitFormat(unit),
          unit,
          currency: breakdown.currency,
          locale,
        }) ?? count.format(row.total),
    };
  });
}
