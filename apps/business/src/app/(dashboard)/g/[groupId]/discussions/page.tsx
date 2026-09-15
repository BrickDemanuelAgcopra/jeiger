/**
 * Discussion moderation (`GRP-4`, feature map §10 "Group discussions … delete,
 * lock, report" — "Moderate").
 *
 * `permission.discussion.moderate` at this group. Two panels: the group's open
 * reports — which Trust & Safety has already received first (`TRUST_REPORTS`,
 * ADR-058) — and the board, newest first, with lock and remove on each
 * discussion. A removal leaves a tombstone so the replies keep their context.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { gateGroup } from '@/components/groups/group-gate';
import { DiscussionModeration, ReportDecision } from '@/components/groups/moderation-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { boardOf, openReportsOf } from '@/lib/server/groups';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('groups.moderation');
  return { title: t('title') };
}

export default async function GroupModerationPage({
  params,
}: {
  readonly params: Promise<{ groupId: string }>;
}): Promise<React.JSX.Element> {
  const { groupId } = await params;
  const gate = await gateGroup(groupId, 'permission.discussion.moderate');
  if (!gate.ok) return gate.page;

  const [t, reports, board] = await Promise.all([
    getTranslations('groups.moderation'),
    openReportsOf(groupId),
    boardOf(groupId),
  ]);
  const titles = new Map(
    board.ok ? board.data.items.map((item) => [item.id, item.title] as const) : [],
  );

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={t('reports')}>
        {reports.ok ? (
          reports.data.length === 0 ? (
            <EmptyNotice>{t('reportsEmpty')}</EmptyNotice>
          ) : (
            <div className="divide-y divide-border">
              {reports.data.map((report) => (
                <ReportDecision
                  key={report.id}
                  groupId={groupId}
                  report={report}
                  subject={titles.get(report.discussionId) ?? null}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={reports.reason} />
        )}
      </Panel>

      <Panel title={t('board')}>
        {board.ok ? (
          board.data.items.length === 0 ? (
            <EmptyNotice>{t('boardEmpty')}</EmptyNotice>
          ) : (
            <div className="divide-y divide-border">
              {board.data.items.map((discussion) => (
                <DiscussionModeration
                  key={discussion.id}
                  groupId={groupId}
                  discussion={discussion}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={board.reason} />
        )}
      </Panel>
    </>
  );
}
