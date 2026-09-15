/**
 * Group settings — details, privacy and the membership questions (`GRP-1`,
 * `GRP-2`).
 *
 * The section is `permission.group.edit`; privacy inside it is
 * `permission.group.privacy`, which only the Primary Organizer holds because
 * §10 calls going private permanent. A Co-Organizer therefore sees the privacy
 * panel explain that, rather than a form the API would refuse.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { gateGroup } from '@/components/groups/group-gate';
import { EditGroupForm, PrivacyForm, QuestionsForm } from '@/components/groups/group-forms';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { canAtGroup, groupDetail, questionsOf } from '@/lib/server/groups';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('groups.settings');
  return { title: t('title') };
}

export default async function GroupSettingsPage({
  params,
}: {
  readonly params: Promise<{ groupId: string }>;
}): Promise<React.JSX.Element> {
  const { groupId } = await params;
  const gate = await gateGroup(groupId, 'permission.group.edit');
  if (!gate.ok) return gate.page;

  const [t, detail, questions] = await Promise.all([
    getTranslations('groups.settings'),
    groupDetail(groupId),
    questionsOf(groupId),
  ]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      {detail.ok ? (
        <>
          <Panel title={t('details')}>
            <EditGroupForm group={detail.data} csrfField={<CsrfField />} />
          </Panel>
          <Panel title={t('privacy')}>
            <PrivacyForm
              group={detail.data}
              csrfField={<CsrfField />}
              mayChange={canAtGroup(gate.group, 'permission.group.privacy')}
            />
          </Panel>
        </>
      ) : (
        <ReadNotice reason={detail.reason} />
      )}
      <Panel title={t('questions')}>
        {questions.ok ? (
          <QuestionsForm groupId={groupId} questions={questions.data} csrfField={<CsrfField />} />
        ) : (
          <ReadNotice reason={questions.reason} />
        )}
      </Panel>
    </>
  );
}
