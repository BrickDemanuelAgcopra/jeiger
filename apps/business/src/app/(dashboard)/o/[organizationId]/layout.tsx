/**
 * The organization console (P101e · `ADS-3`; feature map §27 row 1 "Central
 * dashboard"). Anybody holding nothing at the organization — or at one of its
 * location groups — gets the same 404 as a stranger; the sidebar draws the
 * sections the account's permissions there reach.
 */

import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { OrganizationSidebar } from '@/components/organizations/organization-sidebar';
import { myOrganization } from '@/lib/server/organizations';

export default async function OrganizationConsoleLayout({
  children,
  params,
}: {
  readonly children: React.ReactNode;
  readonly params: Promise<{ organizationId: string }>;
}): Promise<React.JSX.Element> {
  const [{ organizationId }, t] = await Promise.all([params, getTranslations('organizations')]);

  const current = await myOrganization(organizationId);
  if (current === undefined) notFound();
  const { organization } = current;

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="hidden w-56 shrink-0 border-r border-border bg-surface-muted md:block">
        <OrganizationSidebar organizationId={organizationId} permissions={current.permissions} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
          <span className="truncate type-label">{organization.name}</span>
          <Badge size="sm" tone={organization.status === 'active' ? 'success' : 'warning'}>
            {t(`status.${organization.status}`)}
          </Badge>
        </div>

        <main id="main" className="min-w-0 flex-1 space-y-6 p-4 md:p-6">
          {children}
        </main>
      </div>
    </div>
  );
}
