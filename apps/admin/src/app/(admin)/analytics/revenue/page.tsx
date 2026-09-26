/**
 * Analytics ▸ Revenue (feature map §40; P89 · TASK-089c). The console is the
 * `Revenue` row of `ANALYTICS_CONSOLES`; `AnalyticsConsolePage` reads and draws it.
 *
 * Beneath it, TASK-092i's finance analytics (ARPU/ARPPU, cohort LTV, the
 * forecast, remove-ads conversions and the advertising split) over the same
 * `?days=` window — `FinanceAnalyticsPanels`. They are computed from the ledger
 * on read, where the figures above are the nightly `analytics_facts`.
 */

import type { Metadata } from 'next';

import { analyticsRangePresetOf } from '@jeiger/contracts';

import { AnalyticsConsolePage } from '@/components/analytics/analytics-console-page';
import { FinanceAnalyticsPanels } from '@/components/analytics/finance-analytics-panels';
import { consoleFor } from '@/lib/analytics-consoles';

const ENTRY = consoleFor('Revenue');

export const metadata: Metadata = { title: `Analytics · ${ENTRY.label}` };

export default async function AnalyticsRevenuePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  return (
    <>
      <AnalyticsConsolePage entry={ENTRY} path="/analytics/revenue" searchParams={query} />
      <FinanceAnalyticsPanels preset={analyticsRangePresetOf(query['days'])} />
    </>
  );
}
