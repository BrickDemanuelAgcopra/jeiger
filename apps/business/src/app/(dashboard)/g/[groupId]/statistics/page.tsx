/**
 * Group statistics (`GRP-4`, feature map §10 "Group statistics" — "View").
 *
 * `permission.group.analytics`. The figures are §10's read model, refreshed
 * nightly and on read after `group.statistics_max_age_minutes` (q296); every one
 * is a count about the group rather than about a named person. Charts are P89's;
 * this is the table. When no source has answered yet and nothing is stored the
 * API answers 503, which reads here as "not computed yet".
 */

import type { Metadata } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';

import { gateGroup } from '@/components/groups/group-gate';
import { EmptyNotice, PageHeader, Panel } from '@/components/panel';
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
}: {
  readonly params: Promise<{ groupId: string }>;
}): Promise<React.JSX.Element> {
  const { groupId } = await params;
  const gate = await gateGroup(groupId, 'permission.group.analytics');
  if (!gate.ok) return gate.page;

  const [t, format, stats] = await Promise.all([
    getTranslations('groups.statistics'),
    getFormatter(),
    statisticsOf(groupId),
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
    </>
  );
}
