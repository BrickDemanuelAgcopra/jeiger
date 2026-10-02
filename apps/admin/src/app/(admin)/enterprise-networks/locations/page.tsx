/**
 * §40 Enterprise & Networks ▸ Locations (P101f · `ADS-3`): one organization's
 * locations — current and former, with store codes — chosen from the list.
 * Read-only: a listing joins when both its team and the organization's agree
 * (q956), and leaves when either says so.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { z } from 'zod';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import { LOCATIONS_PATH, organizationPath } from '@/lib/organization-consoles';
import { listOrganizations, organizationLocations } from '@/lib/server/organizations';

export const metadata: Metadata = { title: 'Locations' };

/** The organizations to choose between: active and suspended, newest first, one page. */
function OrganizationPicker({
  path,
  organizations,
  selected,
}: {
  readonly path: string;
  readonly organizations: readonly { readonly id: string; readonly name: string }[];
  readonly selected: string | undefined;
}): React.JSX.Element {
  return (
    <form
      method="get"
      action={path}
      className="flex flex-wrap items-end gap-2"
      aria-label="Choose an organization"
    >
      <div className="space-y-1 text-sm">
        <label htmlFor="organization-picker" className="block type-label">
          Organization
        </label>
        <select
          id="organization-picker"
          name="organizationId"
          defaultValue={selected ?? ''}
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
        >
          <option value="">Choose…</option>
          {organizations.map((organization) => (
            <option key={organization.id} value={organization.id}>
              {organization.name}
            </option>
          ))}
        </select>
      </div>
      <button type="submit" className="rounded-md border border-border px-3 py-2 text-sm">
        Show
      </button>
    </form>
  );
}

export default async function OrganizationLocationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const chosen = z.uuid().safeParse(params['organizationId']);
  const organizationId = chosen.success ? chosen.data : undefined;
  const [list, locations] = await Promise.all([
    listOrganizations({ status: undefined, cursor: undefined, limit: 100 }),
    organizationId === undefined
      ? Promise.resolve(undefined)
      : organizationLocations(organizationId),
  ]);
  const choices = list.ok
    ? list.data.items
        .filter((organization) => organization.status !== 'closed')
        .map((organization) => ({ id: organization.id, name: organization.name }))
    : [];

  return (
    <>
      <PageHeader
        title="Locations"
        description="The listings each organization runs. A listing is a location of one organization at a time; its store code names it in bulk uploads. Its own team manages them — this console reads."
      />
      <Panel title="Organization">
        {list.ok ? (
          <OrganizationPicker
            path={LOCATIONS_PATH}
            organizations={choices}
            selected={organizationId}
          />
        ) : (
          <ReadNotice reason={list.reason} />
        )}
      </Panel>
      {organizationId === undefined || locations === undefined ? (
        <EmptyNotice>Choose an organization to see its locations.</EmptyNotice>
      ) : !locations.ok ? (
        <ReadNotice reason={locations.reason} />
      ) : (
        <Panel title="Its locations">
          <DataTable
            caption="Locations"
            columns={[
              { key: 'listing', header: 'Listing' },
              { key: 'code', header: 'Store code', mono: true },
              { key: 'status', header: 'Status' },
              { key: 'groups', header: 'Location groups', numeric: true },
            ]}
            rows={locations.data.items.map((location) => ({
              key: location.id,
              cells: {
                listing: location.businessName ?? location.businessId,
                code: location.storeCode ?? <Dash />,
                status: location.status,
                groups: location.locationGroupIds.length,
              },
            }))}
            empty={<EmptyNotice>No listing has ever been a location.</EmptyNotice>}
          />
          <p className="pt-2 text-sm">
            <Link
              className="text-link underline underline-offset-2"
              href={organizationPath(organizationId) as Route}
            >
              The organization’s page
            </Link>
          </p>
        </Panel>
      )}
    </>
  );
}
