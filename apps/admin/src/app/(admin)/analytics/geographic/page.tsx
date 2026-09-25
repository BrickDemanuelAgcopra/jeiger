/**
 * Analytics ▸ Geographic (feature map §40; P89 · TASK-089c). The console is the
 * `Geographic` row of `ANALYTICS_CONSOLES`; `AnalyticsConsolePage` reads and draws it.
 */

import type { Metadata } from 'next';

import { AnalyticsConsolePage } from '@/components/analytics/analytics-console-page';
import { consoleFor } from '@/lib/analytics-consoles';

const ENTRY = consoleFor('Geographic');

export const metadata: Metadata = { title: `Analytics · ${ENTRY.label}` };

export default async function AnalyticsGeographicPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  return (
    <AnalyticsConsolePage
      entry={ENTRY}
      path="/analytics/geographic"
      searchParams={await searchParams}
    />
  );
}
