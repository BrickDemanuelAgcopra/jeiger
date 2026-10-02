/** Closing the organization (P101e) — `permission.team.manage` here. */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { CloseOrganizationForm } from '@/components/organizations/organization-forms';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { PageHeader, Panel } from '@/components/panel';
import { ORGANIZATION_TEAM } from '@/lib/organization-nav';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.manage');
  return { title: t('title') };
}

export default async function OrganizationManagePage({
  params,
}: {
  readonly params: Promise<{ organizationId: string }>;
}): Promise<React.JSX.Element> {
  const { organizationId } = await params;
  const gate = await gateOrganization(organizationId, ORGANIZATION_TEAM);
  if (!gate.ok) return gate.page;
  const t = await getTranslations('organizations.manage');

  return (
    <>
      <PageHeader title={t('title')} />
      <Panel title={t('closeTitle')}>
        <CloseOrganizationForm organizationId={organizationId} csrfField={<CsrfField />} />
      </Panel>
    </>
  );
}
