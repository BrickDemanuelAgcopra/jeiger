/**
 * The organization console (P101e · `ADS-3`; feature map §27 row 1 "Central
 * dashboard"). Anybody holding nothing at the organization — or at one of its
 * location groups — gets the same 404 as a stranger; the sidebar draws the
 * sections the account's permissions there reach.
 */

import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge, glassFrames } from '@jeiger/ui';

import { glassAs } from '@/components/glass';
import { OrganizationSidebar } from '@/components/organizations/organization-sidebar';
import { MobileNav } from '@/components/shell/mobile-nav';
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
    <div className="flex min-h-0 flex-1 gap-3 p-3">
      {/*
       * The sidebar and the bar above the page are floating glass panels
       * (TASK-117u); the sidebar stays in view under the sticky header.
       */}
      <aside className="hidden w-56 shrink-0 md:block">
        <div
          className={glassAs(
            glassFrames.tall,
            'sticky top-20 max-h-[calc(100dvh-5.75rem)] overflow-y-auto',
          )}
        >
          <OrganizationSidebar organizationId={organizationId} permissions={current.permissions} />
        </div>
      </aside>
      <MobileNav title={organization.name}>
        <OrganizationSidebar organizationId={organizationId} permissions={current.permissions} />
      </MobileNav>

      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div
          className={glassAs(glassFrames.strip, 'flex-row flex-wrap items-center gap-2 px-4 py-2')}
        >
          <span className="truncate type-label">{organization.name}</span>
          <Badge size="sm" tone={organization.status === 'active' ? 'success' : 'warning'}>
            {t(`status.${organization.status}`)}
          </Badge>
        </div>

        <main id="main" className="min-w-0 flex-1 space-y-6 px-1 py-3 md:px-3">
          {children}
        </main>
      </div>
    </div>
  );
}
