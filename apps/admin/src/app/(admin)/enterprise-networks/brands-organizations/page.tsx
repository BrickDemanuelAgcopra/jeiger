/**
 * §40 Enterprise & Networks ▸ Brands/Organizations (P101f · `ADS-3`): every
 * organization by status, over `GET /admin/organizations`. Reading needs
 * `permission.enterprise.read`; the page decides nothing — each organization's
 * own page suspends and reinstates.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EnterpriseSwitches } from '@/components/organizations/enterprise-switches';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { can } from '@/lib/operator';
import {
  ENTERPRISE_CONFIG_KEYS,
  ORGANIZATION_QUEUES,
  ORGANIZATIONS_PATH,
  organizationPath,
  organizationQueueOf,
  organizationStatusTone,
} from '@/lib/organization-consoles';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { listOrganizations } from '@/lib/server/organizations';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Brands/Organizations' };

function href(queue: string, cursor?: string): Route {
  const search = new URLSearchParams();
  if (queue !== ORGANIZATION_QUEUES[0].id) search.set('queue', queue);
  if (cursor !== undefined) search.set('cursor', cursor);
  const query = search.toString();
  return (query === '' ? ORGANIZATIONS_PATH : `${ORGANIZATIONS_PATH}?${query}`) as Route;
}

export default async function OrganizationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const pick = (name: string): string | undefined =>
    typeof params[name] === 'string' ? params[name] : undefined;
  const queue = organizationQueueOf(pick('queue'));
  const cursor = pick('cursor');

  const [session, page, settings, flags] = await Promise.all([
    currentSession(),
    listOrganizations({ status: queue.status, cursor }),
    listConfig(),
    listFlags(),
  ]);
  const canEdit = session !== undefined && can(session, 'permission.config.edit');

  return (
    <>
      <PageHeader
        title="Brands/Organizations"
        description="Brand accounts over several listings, run by their own teams. An organization is active from founding; this console reads it and can suspend or reinstate it. Seeing it needs permission.enterprise.read; deciding needs permission.enterprise.manage."
      />

      <Panel title="Organizations">
        <nav aria-label="Organization state" className="mb-4 flex flex-wrap gap-4 text-sm">
          {ORGANIZATION_QUEUES.map((tab) => (
            <Link
              key={tab.id}
              href={href(tab.id)}
              aria-current={tab.id === queue.id ? 'page' : undefined}
              className={
                tab.id === queue.id
                  ? 'font-medium text-foreground'
                  : 'text-link underline underline-offset-2'
              }
            >
              {tab.label}
            </Link>
          ))}
        </nav>

        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : (
          <>
            <DataTable
              caption={`Organizations — ${queue.label.toLowerCase()}`}
              columns={[
                { key: 'name', header: 'Organization' },
                { key: 'status', header: 'Status' },
                { key: 'locations', header: 'Active locations', numeric: true },
                { key: 'created', header: 'Founded' },
              ]}
              rows={page.data.items.map((organization) => ({
                key: organization.id,
                cells: {
                  name: (
                    <Link
                      href={organizationPath(organization.id) as Route}
                      className="text-link underline underline-offset-2"
                    >
                      {organization.name}
                    </Link>
                  ),
                  status: (
                    <Badge tone={organizationStatusTone(organization.status)}>
                      {organization.status}
                    </Badge>
                  ),
                  locations: organization.locationCount,
                  created: organization.createdAt.slice(0, 16).replace('T', ' '),
                },
              }))}
              empty={<EmptyNotice>No organization is in this state.</EmptyNotice>}
            />
            <nav aria-label="Pages" className="flex gap-4 pt-3 text-sm">
              {cursor === undefined ? null : (
                <Link href={href(queue.id)} className="text-link underline underline-offset-2">
                  First page
                </Link>
              )}
              {page.data.nextCursor === null ? null : (
                <Link
                  href={href(queue.id, page.data.nextCursor)}
                  className="text-link underline underline-offset-2"
                >
                  Next page
                </Link>
              )}
            </nav>
          </>
        )}
      </Panel>

      <EnterpriseSwitches flags={flags} />

      <SettingsScreen
        settings={settings}
        canEdit={canEdit}
        keys={[...ENTERPRISE_CONFIG_KEYS]}
        emptyMessage="No enterprise settings are catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}
