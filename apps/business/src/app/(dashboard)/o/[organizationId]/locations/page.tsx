/**
 * The organization's locations (P101e). Readable by anybody the console
 * admits; a store code asks `permission.business.edit`, adding and removing
 * `permission.team.manage` — each control drawn only where it is held, a
 * sentence naming the key where it is not.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { gateOrganization } from '@/components/organizations/organization-gate';
import {
  AddLocationForm,
  FormerLocations,
  LocationTable,
} from '@/components/organizations/organization-locations';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { can } from '@/lib/membership';
import { ORGANIZATION_EDIT, ORGANIZATION_TEAM, organizationWritable } from '@/lib/organization-nav';
import { memberships } from '@/lib/server/memberships';
import { canAtOrganization, locationGroupsOf, locationsOf } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.locations');
  return { title: t('title') };
}

export default async function OrganizationLocationsPage({
  params,
}: {
  readonly params: Promise<{ organizationId: string }>;
}): Promise<React.JSX.Element> {
  const { organizationId } = await params;
  const gate = await gateOrganization(organizationId);
  if (!gate.ok) return gate.page;

  const [t, locations, groups, mine] = await Promise.all([
    getTranslations('organizations.locations'),
    locationsOf(organizationId),
    locationGroupsOf(organizationId),
    memberships(),
  ]);
  const writable = organizationWritable(gate.organization.organization.status);
  const mayEdit = writable && canAtOrganization(gate.organization, ORGANIZATION_EDIT);
  const mayManageTeam = writable && canAtOrganization(gate.organization, ORGANIZATION_TEAM);
  const active = locations.ok
    ? locations.data.filter((location) => location.status === 'active')
    : [];
  const former = locations.ok
    ? locations.data.filter((location) => location.status !== 'active')
    : [];
  const here = new Set(active.map((location) => location.businessId));
  // q956: the API asks `permission.team.manage` at the listing too, so only those are offered.
  const candidates = mine
    .filter((membership) => can(membership, ORGANIZATION_TEAM) && !here.has(membership.id))
    .map((membership) => ({ id: membership.id, name: membership.name }));

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('title')}>
        {!locations.ok ? (
          <ReadNotice reason={locations.reason} />
        ) : (
          <>
            {writable ? null : <p className="text-sm text-foreground-muted">{t('readOnly')}</p>}
            {writable && !mayEdit ? (
              <p className="text-sm text-foreground-muted">
                {t('needEdit', { permission: ORGANIZATION_EDIT })}
              </p>
            ) : null}
            <LocationTable
              organizationId={organizationId}
              locations={active}
              groups={groups.ok ? groups.data : []}
              mayEdit={mayEdit}
              mayManageTeam={mayManageTeam}
              csrfField={<CsrfField />}
            />
          </>
        )}
      </Panel>
      <Panel title={t('addTitle')}>
        {mayManageTeam ? (
          <AddLocationForm
            organizationId={organizationId}
            candidates={candidates}
            csrfField={<CsrfField />}
          />
        ) : (
          <p className="text-sm text-foreground-muted">
            {writable ? t('needTeam', { permission: ORGANIZATION_TEAM }) : t('readOnly')}
          </p>
        )}
      </Panel>
      {former.length === 0 ? null : (
        <Panel title={t('history')}>
          <FormerLocations locations={former} />
        </Panel>
      )}
    </>
  );
}
