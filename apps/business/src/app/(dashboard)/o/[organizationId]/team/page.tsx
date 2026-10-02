/** The organization's team (P101e · ADR-141) — `permission.team.manage` here. */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { gateOrganization } from '@/components/organizations/organization-gate';
import {
  GrantOrganizationRoleForm,
  OrganizationTeamRoster,
} from '@/components/organizations/organization-team';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { ORGANIZATION_TEAM, organizationWritable } from '@/lib/organization-nav';
import { locationGroupsOf, teamOf } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.team');
  return { title: t('title') };
}

export default async function OrganizationTeamPage({
  params,
}: {
  readonly params: Promise<{ organizationId: string }>;
}): Promise<React.JSX.Element> {
  const { organizationId } = await params;
  const gate = await gateOrganization(organizationId, ORGANIZATION_TEAM);
  if (!gate.ok) return gate.page;

  const [t, tLocations, team, groups] = await Promise.all([
    getTranslations('organizations.team'),
    getTranslations('organizations.locations'),
    teamOf(organizationId),
    locationGroupsOf(organizationId),
  ]);
  const writable = organizationWritable(gate.organization.organization.status);
  const groupList = groups.ok ? groups.data : [];

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('title')}>
        {team.ok ? (
          <OrganizationTeamRoster
            organizationId={organizationId}
            grants={team.data}
            groups={groupList}
            csrfField={<CsrfField />}
          />
        ) : (
          <ReadNotice reason={team.reason} />
        )}
      </Panel>
      <Panel title={t('grantTitle')}>
        {writable ? (
          <GrantOrganizationRoleForm
            organizationId={organizationId}
            groups={groupList}
            csrfField={<CsrfField />}
          />
        ) : (
          <p className="text-sm text-foreground-muted">{tLocations('readOnly')}</p>
        )}
      </Panel>
    </>
  );
}
