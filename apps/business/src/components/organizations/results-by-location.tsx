/**
 * "By location" on an organization's analytics page (TASK-337 · `ADS-5`).
 *
 * One metric at a time, chosen by a plain GET form so the choice is in the
 * address. Every location of the range has a row, then what no location
 * accounts for when there is any, then the total — the rows add up to it.
 * Location groups follow; a location may be in several, so those need not.
 */

import { getLocale, getTranslations } from 'next-intl/server';
import {
  analyticsUnitFormat,
  formatAnalyticsFigure,
  type OrganizationLocationResults,
} from '@jeiger/contracts';
import { Button } from '@jeiger/ui';

import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  METRIC_PARAM,
  chosenMetric,
  groupRows,
  locationRows,
  metricChoiceOf,
} from '@/lib/organization-results';
import type { ReadResult } from '@/lib/server/read';

export async function ResultsByLocation({
  results,
  metricParam,
  days,
}: {
  readonly results: ReadResult<OrganizationLocationResults>;
  readonly metricParam: string | string[] | undefined;
  /** The range preset in the address, kept when the metric changes. */
  readonly days: string | undefined;
}): Promise<React.JSX.Element> {
  const [t, tAnalytics, locale] = await Promise.all([
    getTranslations('organizations.results'),
    getTranslations('analytics'),
    getLocale(),
  ]);
  if (!results.ok) {
    return (
      <Panel title={t('title')}>
        <ReadNotice reason={results.reason} />
      </Panel>
    );
  }
  const metric = chosenMetric(results.data, metricParam);
  if (metric === null || results.data.locations.length === 0) {
    return (
      <Panel title={t('title')}>
        <EmptyNotice>{t('none')}</EmptyNotice>
      </Panel>
    );
  }

  const nameOf = (candidate: { readonly key: string; readonly label: string }): string =>
    tAnalytics.has(`metrics.${candidate.key}`)
      ? tAnalytics(`metrics.${candidate.key}`)
      : candidate.label;
  const figure = (value: number): string =>
    formatAnalyticsFigure({
      value,
      format: analyticsUnitFormat(metric.unit),
      unit: metric.unit,
      currency: metric.currency,
      locale,
    }) ?? '—';
  const percent = (share: number | null): string =>
    share === null
      ? '—'
      : new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(share);
  const groups = groupRows(results.data, metric);

  return (
    <Panel title={t('title')} description={t('hint')}>
      <form method="get" className="mb-4 flex flex-wrap items-end gap-3">
        {days === undefined ? null : <input type="hidden" name="days" value={days} />}
        <label className="space-y-1.5">
          <span className="type-label block">{t('metric')}</span>
          <select
            name={METRIC_PARAM}
            defaultValue={metricChoiceOf(metric)}
            data-testid="results-metric"
            className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
          >
            {results.data.metrics.map((candidate) => (
              <option key={metricChoiceOf(candidate)} value={metricChoiceOf(candidate)}>
                {candidate.currency === null
                  ? nameOf(candidate)
                  : `${nameOf(candidate)} (${candidate.currency})`}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" variant="secondary">
          {t('show')}
        </Button>
      </form>

      <div data-testid="results-by-location">
        <DataTable
          caption={t('title')}
          columns={[
            { key: 'location', header: t('location') },
            { key: 'value', header: nameOf(metric), numeric: true },
            { key: 'share', header: t('share'), numeric: true },
          ]}
          rows={[
            ...locationRows(results.data, metric).map((row) => ({
              key: row.id,
              cells: {
                location:
                  row.kind === 'unattributed' ? t('unattributed') : (row.name ?? t('goneListing')),
                value: figure(row.value),
                share: percent(row.share),
              },
            })),
            {
              key: 'total',
              cells: {
                location: <strong>{t('total')}</strong>,
                value: <strong data-testid="results-total">{figure(metric.total)}</strong>,
                share: '',
              },
            },
          ]}
          empty={t('none')}
        />
      </div>

      {groups.length === 0 ? null : (
        <div className="mt-6" data-testid="results-by-group">
          <h3 className="type-label mb-2">{t('groups')}</h3>
          <p className="mb-2 text-sm text-foreground-muted">{t('groupsHint')}</p>
          <DataTable
            caption={t('groups')}
            columns={[
              { key: 'group', header: t('group') },
              { key: 'locations', header: t('locations'), numeric: true },
              { key: 'value', header: nameOf(metric), numeric: true },
            ]}
            rows={groups.map((group) => ({
              key: group.id,
              cells: {
                group: group.name,
                locations: String(group.locations),
                value: figure(group.value),
              },
            }))}
            empty={t('none')}
          />
        </div>
      )}
    </Panel>
  );
}
