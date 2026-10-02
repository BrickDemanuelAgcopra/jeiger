/**
 * "Your organizations" on the picker (P101e · q962): drawn from
 * `GET /me/organizations` beside the listings `/me/businesses` names, because
 * an organization grant names the organization, not its listings.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { Badge, Button, Card, CardContent } from '@jeiger/ui';
import type { MyOrganization } from '@jeiger/contracts';

import { NEW_ORGANIZATION_PATH, organizationConsolePath } from '@/lib/organization-nav';

export async function OrganizationList({
  organizations,
}: {
  readonly organizations: readonly MyOrganization[];
}): Promise<React.JSX.Element> {
  const t = await getTranslations('organizations');

  return (
    <section aria-labelledby="your-organizations" className="space-y-3 border-t border-border pt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="your-organizations" className="type-h3">
          {t('picker.title')}
        </h2>
        <Button asChild variant="secondary">
          <Link href={NEW_ORGANIZATION_PATH as Route} prefetch={false}>
            {t('picker.create')}
          </Link>
        </Button>
      </div>

      {organizations.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('picker.empty')}</p>
      ) : (
        <ul className="space-y-3">
          {organizations.map(({ organization, roles }) => (
            <li key={organization.id}>
              <Card variant="outline">
                <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
                  <div className="min-w-0 space-y-1">
                    <Link
                      href={organizationConsolePath(organization.id) as Route}
                      prefetch={false}
                      className="type-title text-link underline underline-offset-2"
                    >
                      {organization.name}
                    </Link>
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <Badge
                        size="sm"
                        tone={organization.status === 'active' ? 'success' : 'warning'}
                      >
                        {t(`status.${organization.status}`)}
                      </Badge>
                      <Badge size="sm" tone="neutral">
                        {t('picker.locationCount', { count: organization.locationCount })}
                      </Badge>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1.5">
                    {roles.length === 0 ? (
                      <Badge size="sm" tone="neutral">
                        {t('picker.groupOnly')}
                      </Badge>
                    ) : (
                      roles.map((role) => (
                        <Badge key={role} mono size="sm" tone="neutral">
                          {role}
                        </Badge>
                      ))
                    )}
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
