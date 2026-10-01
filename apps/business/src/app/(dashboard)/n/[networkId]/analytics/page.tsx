/**
 * A Pro Network's analytics — §27's "member analytics/exports" (P100i ·
 * `NET-1`, `ANA-1` over P100c's `network` dashboard).
 *
 * `permission.group.analytics` **at the network**, the key
 * `NetworkAnalyticsController` asks — the Network Admin role carries it there;
 * a member group's organizers hold it at their group and see their group's
 * figures on its own Statistics page. Members are **people**, each counted once
 * however many of the network's groups they are in; events and RSVPs are those
 * of the network's groups (q918, q919). Drawn by the component the business
 * and group consoles share, so "unmeasured is never zero" is the same rule.
 *
 * A pending or suspended network is still readable by its admins (q920): the
 * figures are about their own network and show nobody else. The CSV is
 * `@Requires('analytics.pro')` on the **reader's** plan, asked first by the
 * export panel; the members list itself is the Broadcasts page's download
 * (q921).
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { analyticsRangeOf, analyticsRangePresetOf } from '@jeiger/contracts';

import { AnalyticsDashboard, AnalyticsRangeNav } from '@/components/analytics/analytics-dashboard';
import { AnalyticsExportPanel } from '@/components/analytics/analytics-export';
import { gateNetwork } from '@/components/networks/network-gate';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { analyticsExportHref } from '@/lib/analytics-view';
import { networkConsolePath } from '@/lib/network-nav';
import { networkAnalytics } from '@/lib/server/analytics';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('analytics');
  return { title: t('networkTitle') };
}

export default async function NetworkAnalyticsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ networkId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ networkId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateNetwork(networkId, 'permission.group.analytics');
  if (!gate.ok) return gate.page;

  const preset = analyticsRangePresetOf(query.days);
  const range = analyticsRangeOf(preset, new Date());
  const [t, dashboard] = await Promise.all([
    getTranslations('analytics'),
    networkAnalytics(networkId, range),
  ]);

  return (
    <>
      <PageHeader title={t('networkTitle')} description={t('networkSubtitle')} />
      <AnalyticsRangeNav path={networkConsolePath(networkId, 'analytics')} preset={preset} />
      {dashboard.ok ? (
        <AnalyticsDashboard data={dashboard.data} />
      ) : (
        <Panel title={t('networkTitle')}>
          <ReadNotice reason={dashboard.reason} />
        </Panel>
      )}
      <AnalyticsExportPanel href={analyticsExportHref('network', networkId, range)} />
    </>
  );
}
