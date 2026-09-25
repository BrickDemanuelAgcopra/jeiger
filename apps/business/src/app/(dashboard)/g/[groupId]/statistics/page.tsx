/**
 * Group statistics (`GRP-4`, feature map §10 "Group statistics" — "View").
 *
 * `permission.group.analytics`. The figures are §10's read model, refreshed
 * nightly and on read after `group.statistics_max_age_minutes` (q296); every one
 * is a count about the group rather than about a named person. When no source
 * has answered yet and nothing is stored the API answers 503, which reads here
 * as "not computed yet".
 *
 * Below the table, P89's §34 Organizer dashboard (TASK-089b · `ANA-1`): the
 * same figures **over time** — `GET /groups/:id/analytics` under the same
 * permission, drawn by the component the business console shares, with the CSV
 * behind `analytics.pro` (q714). One page rather than a second node, because
 * both answer "how is this group doing" under one permission, and a node the
 * group nav test compares to §10 would be one nobody asked for.
 */

import type { Metadata } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';

import { analyticsRangeOf, analyticsRangePresetOf } from '@jeiger/contracts';

import { AnalyticsDashboard, AnalyticsRangeNav } from '@/components/analytics/analytics-dashboard';
import { AnalyticsExportPanel } from '@/components/analytics/analytics-export';
import { gateGroup } from '@/components/groups/group-gate';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { analyticsExportHref } from '@/lib/analytics-view';
import { groupConsolePath } from '@/lib/group-nav';
import { groupAnalytics } from '@/lib/server/analytics';
import { statisticsOf } from '@/lib/server/groups';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('groups.statistics');
  return { title: t('title') };
}

const FIGURES = [
  'membersActive',
  'membersJoinedLast30Days',
  'membersLeftLast30Days',
  'discussions',
  'discussionReplies',
  'eventsUpcoming',
  'eventsPast',
  'eventsCancelled',
  'attendance',
  'reviewCount',
] as const;

export default async function GroupStatisticsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ groupId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ groupId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateGroup(groupId, 'permission.group.analytics');
  if (!gate.ok) return gate.page;

  const preset = analyticsRangePresetOf(query.days);
  const range = analyticsRangeOf(preset, new Date());
  const [t, ta, format, stats, dashboard] = await Promise.all([
    getTranslations('groups.statistics'),
    getTranslations('analytics'),
    getFormatter(),
    statisticsOf(groupId),
    groupAnalytics(groupId, range),
  ]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('figures')}>
        {stats.ok ? (
          <div className="space-y-3">
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {FIGURES.map((key) => (
                <div key={key}>
                  <dt className="text-foreground-muted">{t(`labels.${key}`)}</dt>
                  <dd className="type-h3 tabular-nums">{format.number(stats.data[key])}</dd>
                </div>
              ))}
              <div>
                <dt className="text-foreground-muted">{t('labels.rating')}</dt>
                <dd className="type-h3 tabular-nums">
                  {stats.data.rating === null
                    ? t('noRating')
                    : format.number(stats.data.rating, { maximumFractionDigits: 1 })}
                </dd>
              </div>
            </dl>
            <p className="text-xs text-foreground-subtle">
              {t('computedAt', {
                date: format.dateTime(new Date(stats.data.computedAt), {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }),
              })}
            </p>
          </div>
        ) : (
          <EmptyNotice>{t('notYet')}</EmptyNotice>
        )}
      </Panel>

      <section aria-labelledby="group-analytics-heading" className="flex flex-col gap-4">
        <header className="space-y-1">
          <h2 id="group-analytics-heading" className="type-h3">
            {ta('groupTitle')}
          </h2>
          <p className="max-w-3xl text-sm text-foreground-muted">{ta('groupSubtitle')}</p>
        </header>
        <AnalyticsRangeNav path={groupConsolePath(groupId, 'statistics')} preset={preset} />
        {dashboard.ok ? (
          <AnalyticsDashboard data={dashboard.data} />
        ) : (
          <Panel title={ta('groupTitle')}>
            <ReadNotice reason={dashboard.reason} />
          </Panel>
        )}
        <AnalyticsExportPanel href={analyticsExportHref('group', groupId, range)} />
      </section>
    </>
  );
}
