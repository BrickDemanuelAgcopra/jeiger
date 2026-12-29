/**
 * The organization's overview (P101e): its status explained, its counts, and
 * what the viewer holds here. Every section's own page says what it asks.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { gateOrganization } from '@/components/organizations/organization-gate';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { organizationBrandPageUrl } from '@/lib/organization-nav';
import { consumerSiteUrl } from '@/lib/server/env';
import { locationGroupsOf } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.overview');
  return { title: t('title') };
}

export default async function OrganizationOverviewPage({
  params,
}: {
  readonly params: Promise<{ organizationId: string }>;
}): Promise<React.JSX.Element> {
  const { organizationId } = await params;
  const gate = await gateOrganization(organizationId);
  if (!gate.ok) return gate.page;
  const { organization, roles, locationGroupIds } = gate.organization;

  const [t, groups] = await Promise.all([
    getTranslations('organizations'),
    locationGroupsOf(organizationId),
  ]);
  const brandPage = organizationBrandPageUrl(consumerSiteUrl(), organization);

  return (
    <>
      <PageHeader
        title={organization.name}
        description={t(`statusExplained.${organization.status}`)}
      />
      <Panel title={t('overview.title')}>
        <dl className="grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="text-sm text-foreground-muted">{t('overview.locations')}</dt>
            <dd className="type-h3" data-testid="organization-location-count">
              {organization.locationCount}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-foreground-muted">{t('overview.groups')}</dt>
            <dd className="type-h3">
              {groups.ok ? groups.data.length : <ReadNotice reason={groups.reason} />}
            </dd>
          </div>
        </dl>
      </Panel>
      <Panel title={t('overview.brandPage')}>
        <p className="max-w-2xl text-sm text-foreground-muted">{t('overview.brandPageHint')}</p>
        {brandPage === null ? (
          organization.status === 'active' ? null : (
            <p className="mt-3 text-sm" data-testid="organization-brand-page-closed">
              {t('overview.brandPageClosed')}
            </p>
          )
        ) : (
          <p className="mt-3 text-sm">
            <a
              href={brandPage}
              target="_blank"
              rel="noreferrer"
              className="font-medium underline underline-offset-4"
              data-testid="organization-brand-page"
            >
              {t('overview.brandPageOpen')}
            </a>
          </p>
        )}
      </Panel>
      <Panel title={t('overview.yourAccess')}>
        {roles.length === 0 && locationGroupIds.length > 0 ? (
          <p className="max-w-2xl text-sm text-foreground-muted">{t('overview.groupOnly')}</p>
        ) : (
          <div className="space-y-2">
            <p className="type-label">{t('overview.roles')}</p>
            <div className="flex flex-wrap gap-1.5">
              {roles.length === 0 ? (
                <span className="text-sm text-foreground-muted">{t('overview.noRoles')}</span>
              ) : (
                roles.map((role) => (
                  <Badge key={role} mono size="sm" tone="neutral">
                    {role}
                  </Badge>
                ))
              )}
            </div>
          </div>
        )}
      </Panel>
    </>
  );
}
