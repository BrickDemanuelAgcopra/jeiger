/**
 * Analytics — a business about itself (P89 · TASK-089b · `HOME-6`, `ANA-1`;
 * feature map §34 "Business dashboard").
 *
 * `permission.business.analytics` at this business, re-read from
 * `/me/businesses` before anything renders (P51); a member without it gets the
 * sentence naming the permission rather than a page of 403s (P54). The read is
 * `GET /businesses/:id/analytics`, drawn by the component the group console
 * shares; the CSV is behind `analytics.pro` (q714).
 *
 * What §34 names and nothing produces yet — orders, calls through JEIGER,
 * competitor insights, multi-location — is absent rather than zero (PRD §12
 * q713), and every bucket is a UTC day (q709).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { analyticsDaysBetween, analyticsRangeOf, analyticsRangePresetOf } from '@jeiger/contracts';

import { AnalyticsDashboard, AnalyticsRangeNav } from '@/components/analytics/analytics-dashboard';
import { AnalyticsExportPanel } from '@/components/analytics/analytics-export';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { analyticsExportHref } from '@/lib/analytics-view';
import { can } from '@/lib/membership';
import { REFERRALS_SECTION } from '@/lib/referral-lists';
import { businessPath } from '@/lib/routes';
import { businessAnalytics, clickOutSummary } from '@/lib/server/analytics';
import { membership } from '@/lib/server/memberships';

const ANALYTICS = 'permission.business.analytics';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('analytics');
  return { title: t('title') };
}

export default async function BusinessAnalyticsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t] = await Promise.all([
    params,
    searchParams,
    getTranslations('analytics'),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, ANALYTICS)) return <PermissionRequired permission={ANALYTICS} />;

  const preset = analyticsRangePresetOf(query.days);
  const range = analyticsRangeOf(preset, new Date());
  const [dashboard, clickOuts] = await Promise.all([
    businessAnalytics(businessId, range),
    // TASK-339 · the same range, counted in days.
    clickOutSummary(businessId, analyticsDaysBetween(range.from, range.to).length),
  ]);
  const path = businessPath(businessId, 'analytics');

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <AnalyticsRangeNav path={path} preset={preset} />
      {dashboard.ok ? (
        <AnalyticsDashboard data={dashboard.data} />
      ) : (
        <Panel title={t('title')}>
          <ReadNotice reason={dashboard.reason} />
        </Panel>
      )}
      <Panel title={t('clickOuts.title')} description={t('clickOuts.hint')}>
        {!clickOuts.ok ? (
          <ReadNotice reason={clickOuts.reason} />
        ) : clickOuts.data.total === 0 ? (
          <p className="text-sm text-foreground-muted">{t('clickOuts.none')}</p>
        ) : (
          <dl
            className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm"
            data-testid="click-outs"
          >
            {clickOuts.data.kinds.map((row) => (
              <div key={row.kind} className="contents">
                <dt>{t(`clickOuts.kind.${row.kind}`)}</dt>
                <dd className="tabular-nums">{row.clicks}</dd>
              </div>
            ))}
          </dl>
        )}
        {/* TASK-339 · the rows behind the counts, and the orders providers reported. */}
        <p className="pt-3 text-sm">
          <Link
            className="text-link underline underline-offset-2"
            href={businessPath(businessId, REFERRALS_SECTION) as Route}
            data-testid="referral-lists-link"
          >
            {t('referrals.link')}
          </Link>
        </p>
      </Panel>
      <AnalyticsExportPanel
        href={analyticsExportHref('business', businessId, range)}
        upgradeHref={businessPath(businessId, 'billing')}
      />
    </>
  );
}
