/** The organization's name and description (P101e) — `permission.business.edit` here. */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { OrganizationProfileForm } from '@/components/organizations/organization-forms';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { PageHeader, Panel } from '@/components/panel';
import { ORGANIZATION_EDIT, organizationWritable } from '@/lib/organization-nav';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.profile');
  return { title: t('title') };
}

export default async function OrganizationProfilePage({
  params,
}: {
  readonly params: Promise<{ organizationId: string }>;
}): Promise<React.JSX.Element> {
  const { organizationId } = await params;
  const gate = await gateOrganization(organizationId, ORGANIZATION_EDIT);
  if (!gate.ok) return gate.page;
  const t = await getTranslations('organizations');
  const { organization } = gate.organization;

  return (
    <>
      <PageHeader title={t('profile.title')} description={t('profile.subtitle')} />
      <Panel title={t('profile.title')}>
        {organizationWritable(organization.status) ? (
          <OrganizationProfileForm organization={organization} csrfField={<CsrfField />} />
        ) : (
          <p className="text-sm text-foreground-muted">{t('locations.readOnly')}</p>
        )}
      </Panel>
    </>
  );
}
