/**
 * Organizer roles (`GRP-3`, feature map §10 "Roles: Primary Organizer,
 * Co-Organizer, Assistant Organizer, Event Organizer, Event Host" — "Assign").
 *
 * `permission.group.roles`, which only the Primary Organizer holds: a
 * Co-Organizer who could assign roles could assign themselves a stronger one.
 * The four assignable roles are `ASSIGNABLE_GROUP_ROLES`; the Primary Organizer
 * role is moved by a transfer, on the Manage page, and never granted here.
 *
 * A role goes to somebody **in** the group, so the picker offers active members
 * by name rather than asking for an account id.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { gateGroup } from '@/components/groups/group-gate';
import { GrantOrganizerForm, OrganizerRoster } from '@/components/groups/people-forms';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { membersIn, organizersOf } from '@/lib/server/groups';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('groups.organizers');
  return { title: t('title') };
}

export default async function GroupOrganizersPage({
  params,
}: {
  readonly params: Promise<{ groupId: string }>;
}): Promise<React.JSX.Element> {
  const { groupId } = await params;
  const gate = await gateGroup(groupId, 'permission.group.roles');
  if (!gate.ok) return gate.page;

  const [t, roster, members] = await Promise.all([
    getTranslations('groups.organizers'),
    organizersOf(groupId),
    membersIn(groupId, ['active']),
  ]);

  const activeMembers = members.ok ? members.data.items : [];
  const names = Object.fromEntries(
    activeMembers.flatMap((member) =>
      member.displayName === null ? [] : [[member.userId, member.displayName] as const],
    ),
  );

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('current')}>
        {roster.ok ? (
          <OrganizerRoster
            groupId={groupId}
            assignments={roster.data}
            names={names}
            csrfField={<CsrfField />}
          />
        ) : (
          <ReadNotice reason={roster.reason} />
        )}
      </Panel>
      <Panel title={t('assign')}>
        <GrantOrganizerForm groupId={groupId} members={activeMembers} csrfField={<CsrfField />} />
      </Panel>
    </>
  );
}
