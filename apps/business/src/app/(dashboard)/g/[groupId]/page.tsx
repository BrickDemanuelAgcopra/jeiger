/**
 * A group's overview — above all, where it is in §10's approval workflow.
 *
 * `pending → approved/rejected`. A new organizer's first question is "can
 * anybody see my group yet?", and the status name alone does not answer it, so
 * each status carries a sentence (`statusExplanationKey`). The reviewer's notes,
 * policy findings and duplicate score are **not** shown: `GroupResponse` never
 * carries them, because telling a submitter which words a scan flagged is a
 * disclosure of a moderation posture.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { statusExplanationKey } from '@/lib/group-nav';
import { groupDetail, myGroup } from '@/lib/server/groups';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('groups');
  return { title: t('overview.title') };
}

export default async function GroupOverviewPage({
  params,
}: {
  readonly params: Promise<{ groupId: string }>;
}): Promise<React.JSX.Element> {
  const [{ groupId }, t] = await Promise.all([params, getTranslations()]);
  const mine = await myGroup(groupId);
  if (mine === undefined) notFound();

  const detail = await groupDetail(groupId);

  return (
    <>
      <PageHeader title={mine.name} description={t('groups.overview.subtitle')} />

      <Panel title={t('groups.overview.approval')}>
        <div className="space-y-2" data-testid="group-status">
          <Badge tone={mine.status === 'approved' ? 'success' : 'warning'}>
            {t(`groups.status.${mine.status}`)}
          </Badge>
          <p className="text-sm text-foreground-muted">{t(statusExplanationKey(mine.status))}</p>
        </div>
      </Panel>

      <Panel title={t('groups.overview.facts')}>
        {detail.ok ? (
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-foreground-muted">{t('groups.fields.slug')}</dt>
              <dd className="font-mono">{detail.data.slug}</dd>
            </div>
            <div>
              <dt className="text-foreground-muted">{t('groups.fields.membershipPolicy')}</dt>
              <dd>{t(`groups.policy.${detail.data.membershipPolicy}`)}</dd>
            </div>
            <div>
              <dt className="text-foreground-muted">{t('groups.overview.members')}</dt>
              <dd>{mine.memberCount}</dd>
            </div>
            <div>
              <dt className="text-foreground-muted">{t('groups.overview.yourRoles')}</dt>
              <dd className="flex flex-wrap gap-1.5">
                {mine.roles.map((role) => (
                  <Badge key={role} mono size="sm" tone="neutral">
                    {role}
                  </Badge>
                ))}
              </dd>
            </div>
          </dl>
        ) : (
          <ReadNotice reason={detail.reason} />
        )}
      </Panel>
    </>
  );
}
