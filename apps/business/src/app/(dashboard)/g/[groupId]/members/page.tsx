/**
 * Membership — the pending queue, the directory, and the removed and banned
 * (`GRP-2`, feature map §10 "pending queue", "member directory",
 * "remove/ban/reinstate", "custom titles").
 *
 * `permission.membership.manage` at this group. The queue comes first because
 * it is the part somebody is waiting on; each request shows its answers under
 * the questions that asked them.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { gateGroup } from '@/components/groups/group-gate';
import { MemberControls, PendingRequest } from '@/components/groups/people-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { membersIn, questionsOf } from '@/lib/server/groups';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('groups.members');
  return { title: t('title') };
}

export default async function GroupMembersPage({
  params,
}: {
  readonly params: Promise<{ groupId: string }>;
}): Promise<React.JSX.Element> {
  const { groupId } = await params;
  const gate = await gateGroup(groupId, 'permission.membership.manage');
  if (!gate.ok) return gate.page;

  const [t, pending, active, excluded, questions] = await Promise.all([
    getTranslations('groups.members'),
    membersIn(groupId, ['pending']),
    membersIn(groupId, ['active']),
    membersIn(groupId, ['removed', 'banned']),
    questionsOf(groupId),
  ]);
  const prompts = questions.ok ? questions.data : [];

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={t('queue', { count: pending.ok ? pending.data.total : 0 })}>
        {pending.ok ? (
          pending.data.items.length === 0 ? (
            <EmptyNotice>{t('queueEmpty')}</EmptyNotice>
          ) : (
            <div className="divide-y divide-border">
              {pending.data.items.map((member) => (
                <PendingRequest
                  key={member.id}
                  groupId={groupId}
                  member={member}
                  questions={prompts}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={pending.reason} />
        )}
      </Panel>

      <Panel title={t('directory', { count: active.ok ? active.data.total : 0 })}>
        {active.ok ? (
          active.data.items.length === 0 ? (
            <EmptyNotice>{t('directoryEmpty')}</EmptyNotice>
          ) : (
            <div className="divide-y divide-border">
              {active.data.items.map((member) => (
                <MemberControls
                  key={member.id}
                  groupId={groupId}
                  member={member}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={active.reason} />
        )}
      </Panel>

      <Panel title={t('excluded')} description={t('excludedHint')}>
        {excluded.ok ? (
          excluded.data.items.length === 0 ? (
            <EmptyNotice>{t('excludedEmpty')}</EmptyNotice>
          ) : (
            <div className="divide-y divide-border">
              {excluded.data.items.map((member) => (
                <MemberControls
                  key={member.id}
                  groupId={groupId}
                  member={member}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={excluded.reason} />
        )}
      </Panel>
    </>
  );
}
