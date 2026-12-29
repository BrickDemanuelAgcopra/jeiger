/**
 * An organization's analytics — §27 row 1's "multi-location analytics" (P101h
 * · `ADS-3`, `ANA-1` over P101b's `organization` dashboard).
 *
 * `permission.business.analytics` **at the organization**, the key
 * `GET /organizations/:id/analytics` asks. The figures are the business
 * dashboard summed over the listings that were the organization's locations
 * **on each day** (q970), so a location that joined mid-range counts from the
 * day it joined and one that left stops counting then. Drawn by the component
 * the listing, group and network consoles share, so "unmeasured is never zero"
 * is the same rule. The CSV is `@Requires('analytics.pro')` on the reader's
 * plan, asked first by the export panel.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { analyticsRangeOf, analyticsRangePresetOf } from '@jeiger/contracts';

import { AnalyticsDashboard, AnalyticsRangeNav } from '@/components/analytics/analytics-dashboard';
import { AnalyticsExportPanel } from '@/components/analytics/analytics-export';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { ResultsByLocation } from '@/components/organizations/results-by-location';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { analyticsExportHref } from '@/lib/analytics-view';
import { ORGANIZATION_ANALYTICS, organizationConsolePath } from '@/lib/organization-nav';
import { METRIC_PARAM } from '@/lib/organization-results';
import { organizationAnalytics, organizationResultsByLocation } from '@/lib/server/analytics';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('analytics');
  return { title: t('organizationTitle') };
}

export default async function OrganizationAnalyticsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateOrganization(organizationId, ORGANIZATION_ANALYTICS);
  if (!gate.ok) return gate.page;

  const preset = analyticsRangePresetOf(query.days);
  const range = analyticsRangeOf(preset, new Date());
  const [t, dashboard, byLocation] = await Promise.all([
    getTranslations('analytics'),
    organizationAnalytics(organizationId, range),
    // TASK-337 · the same figures, taken apart by location.
    organizationResultsByLocation(organizationId, range),
  ]);

  return (
    <>
      <PageHeader title={t('organizationTitle')} description={t('organizationSubtitle')} />
      <AnalyticsRangeNav
        path={organizationConsolePath(organizationId, 'analytics')}
        preset={preset}
      />
      {dashboard.ok ? (
        <AnalyticsDashboard data={dashboard.data} />
      ) : (
        <Panel title={t('organizationTitle')}>
          <ReadNotice reason={dashboard.reason} />
        </Panel>
      )}
      <ResultsByLocation
        results={byLocation}
        metricParam={query[METRIC_PARAM]}
        days={typeof query.days === 'string' ? query.days : undefined}
      />
      <AnalyticsExportPanel href={analyticsExportHref('organization', organizationId, range)} />
    </>
  );
}
