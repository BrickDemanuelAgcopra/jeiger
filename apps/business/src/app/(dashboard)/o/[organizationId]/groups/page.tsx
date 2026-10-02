/**
 * Location groups (P101e). Readable by anybody the console admits; creating,
 * renaming, changing members and deleting ask `permission.team.manage`.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { gateOrganization } from '@/components/organizations/organization-gate';
import {
  CreateLocationGroupForm,
  LocationGroupCard,
} from '@/components/organizations/organization-groups';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { ORGANIZATION_TEAM, organizationWritable } from '@/lib/organization-nav';
import { canAtOrganization, locationGroupsOf, locationsOf } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.groups');
  return { title: t('title') };
}

export default async function OrganizationGroupsPage({
  params,
}: {
  readonly params: Promise<{ organizationId: string }>;
}): Promise<React.JSX.Element> {
  const { organizationId } = await params;
  const gate = await gateOrganization(organizationId);
  if (!gate.ok) return gate.page;

  const [t, groups, locations] = await Promise.all([
    getTranslations('organizations.groups'),
    locationGroupsOf(organizationId),
    locationsOf(organizationId),
  ]);
  const mayChange =
    organizationWritable(gate.organization.organization.status) &&
    canAtOrganization(gate.organization, ORGANIZATION_TEAM);
  const active = locations.ok
    ? locations.data.filter((location) => location.status === 'active')
    : [];

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      {mayChange ? (
        <Panel title={t('createTitle')}>
          <CreateLocationGroupForm organizationId={organizationId} csrfField={<CsrfField />} />
        </Panel>
      ) : (
        <p className="text-sm text-foreground-muted">
          {t('needTeam', { permission: ORGANIZATION_TEAM })}
        </p>
      )}
      <Panel title={t('title')}>
        {!groups.ok ? (
          <ReadNotice reason={groups.reason} />
        ) : groups.data.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <div className="space-y-4">
            {groups.data.map((group) => (
              <LocationGroupCard
                key={group.id}
                organizationId={organizationId}
                group={group}
                locations={active}
                mayChange={mayChange}
                csrfField={<CsrfField />}
              />
            ))}
          </div>
        )}
      </Panel>
    </>
  );
}
