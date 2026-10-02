/**
 * Who works at this listing (`CFG-2`, feature map §38).
 *
 * `permission.team.manage`, scoped — an Owner of one listing cannot see
 * another's roster. The first grant at a new listing comes from the claim flow
 * or from a Super Admin, so there is no bootstrap here and naming an arbitrary
 * uuid gains nothing.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { LeaveOrganizationForm } from '@/components/organizations/organization-forms';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { InviteForm, TeamRoster } from '@/components/team/team-forms';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';
import { businessOrganization } from '@/lib/server/organizations';
import { team } from '@/lib/server/team';

const MANAGE = 'permission.team.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('team');
  return { title: t('title') };
}

export default async function TeamPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const [mine, t] = await Promise.all([membership(businessId), getTranslations('team')]);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const [roster, organization, tOrganization] = await Promise.all([
    team(businessId),
    businessOrganization(businessId),
    getTranslations('organizations.listing'),
  ]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('member')}>
        {roster.ok ? (
          <TeamRoster businessId={businessId} assignments={roster.data} csrfField={<CsrfField />} />
        ) : (
          <ReadNotice reason={roster.reason} />
        )}
      </Panel>
      <Panel title={t('invite')}>
        <InviteForm businessId={businessId} csrfField={<CsrfField />} />
      </Panel>
      {/* P101e · the organization this listing is a location of, and leaving it. */}
      <Panel title={tOrganization('title')}>
        {organization.ok ? (
          <div className="space-y-3">
            <p className="text-sm" data-testid="listing-organization">
              {tOrganization('in', { name: organization.data.name })}
              {organization.data.storeCode === null
                ? ''
                : ` · ${tOrganization('storeCode', { code: organization.data.storeCode })}`}
            </p>
            <LeaveOrganizationForm businessId={businessId} csrfField={<CsrfField />} />
          </div>
        ) : organization.reason === 'not_found' ? (
          <p className="text-sm text-foreground-muted">{tOrganization('none')}</p>
        ) : (
          <ReadNotice reason={organization.reason} />
        )}
      </Panel>
    </>
  );
}
