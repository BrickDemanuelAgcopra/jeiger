/**
 * A campaign's report (P93a; feature map §26 "click/lead/spend/conversion
 * reports"): the totals, then one row per day and placement.
 *
 * Every figure is the API's (`AdStatsService.report`), which rounds spend
 * **once over the total** as an invoice does — so the totals row is drawn from
 * `totals` and never re-summed here, where rounding each day's spend would
 * disagree with the invoice by a minor unit or two.
 */

import { getTranslations } from 'next-intl/server';
import { formatMoney } from '@jeiger/ui';
import { adAverageCostPerClickMinor, adClickThroughRate, type AdReport } from '@jeiger/contracts';

import { DataTable, type Column } from '@/components/table';

type Key =
  | 'day'
  | 'placement'
  | 'impressions'
  | 'clicks'
  | 'ctr'
  | 'invalidClicks'
  | 'spend'
  | 'avgCpc'
  | 'leads'
  | 'conversions';

export async function AdReportTable({
  report,
  locale,
}: {
  readonly report: AdReport;
  readonly locale: string;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('ads');
  const number = new Intl.NumberFormat(locale);
  const money = (minor: number): string => formatMoney(minor, report.currency, locale);
  // TASK-317 · a ratio with nothing under it is a dash, never 0% or a free click.
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
  const rate = (stat: { impressions: number; clicks: number }): string => {
    const value = adClickThroughRate(stat);
    return value === null ? '—' : percent.format(value);
  };
  const perClick = (stat: { spendMinor: number; clicks: number }): string => {
    const value = adAverageCostPerClickMinor(stat);
    return value === null ? '—' : money(value);
  };

  const columns: readonly Column<Key>[] = [
    { key: 'day', header: t('report.day'), mono: true },
    { key: 'placement', header: t('report.placement') },
    { key: 'impressions', header: t('report.impressions'), numeric: true },
    { key: 'clicks', header: t('report.clicks'), numeric: true },
    { key: 'ctr', header: t('report.ctr'), numeric: true },
    { key: 'invalidClicks', header: t('report.invalidClicks'), numeric: true },
    { key: 'spend', header: t('report.spend'), numeric: true },
    { key: 'avgCpc', header: t('report.avgCpc'), numeric: true },
    { key: 'leads', header: t('report.leads'), numeric: true },
    { key: 'conversions', header: t('report.conversions'), numeric: true },
  ];

  const totals = report.totals;

  return (
    <div className="flex flex-col gap-4" data-testid="ad-report">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-testid="ad-report-totals">
        {(
          [
            ['impressions', number.format(totals.impressions)],
            ['clicks', number.format(totals.clicks)],
            ['ctr', rate(totals)],
            ['invalidClicks', number.format(totals.invalidClicks)],
            ['spend', money(totals.spendMinor)],
            ['avgCpc', perClick(totals)],
            ['leads', number.format(totals.leads)],
            ['conversions', number.format(totals.conversions)],
          ] as const
        ).map(([key, value]) => (
          <div key={key} className="rounded-md border border-border px-3 py-2">
            <dt className="text-xs text-foreground-muted">{t(`report.${key}`)}</dt>
            <dd className="text-lg font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <DataTable
        caption={t('report.heading')}
        columns={columns}
        empty={t('report.empty')}
        rows={report.days.map((day) => ({
          key: `${day.day}:${day.placement}`,
          cells: {
            day: day.day,
            placement: t(`placements.${day.placement}`),
            impressions: number.format(day.impressions),
            clicks: number.format(day.clicks),
            ctr: rate(day),
            invalidClicks: number.format(day.invalidClicks),
            spend: money(day.spendMinor),
            avgCpc: perClick(day),
            leads: number.format(day.leads),
            conversions: number.format(day.conversions),
          },
        }))}
      />
      <p className="text-xs text-foreground-muted">{t('report.invalidNote')}</p>
    </div>
  );
}
