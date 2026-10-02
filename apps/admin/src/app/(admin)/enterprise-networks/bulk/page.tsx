/**
 * §40 Enterprise & Networks ▸ Bulk (P101f · `ADS-3`): the import engine. One
 * organization's uploads — what each checked and applied — and the rules an
 * upload is held to (`enterprise.import_max_rows`, the columns, the flag and
 * the plan cell). Read-only: the organization's team checks and applies.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { ORGANIZATION_IMPORT_COLUMNS } from '@jeiger/contracts';
import { Badge } from '@jeiger/ui';
import { z } from 'zod';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EnterpriseSwitches } from '@/components/organizations/enterprise-switches';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import { can } from '@/lib/operator';
import { BULK_PATH, organizationPath } from '@/lib/organization-consoles';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { listOrganizations, organizationImports } from '@/lib/server/organizations';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Bulk' };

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

export default async function OrganizationBulkPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const chosen = z.uuid().safeParse(params['organizationId']);
  const organizationId = chosen.success ? chosen.data : undefined;
  const [session, list, uploads, settings, flags] = await Promise.all([
    currentSession(),
    listOrganizations({ status: undefined, cursor: undefined, limit: 100 }),
    organizationId === undefined ? Promise.resolve(undefined) : organizationImports(organizationId),
    listConfig(),
    listFlags(),
  ]);
  const canEdit = session !== undefined && can(session, 'permission.config.edit');
  const choices = list.ok
    ? list.data.items.map((organization) => ({ id: organization.id, name: organization.name }))
    : [];

  return (
    <>
      <PageHeader
        title="Bulk"
        description="The import engine: an organization’s team uploads a CSV, every upload is checked first and writes nothing, and applying writes each row through the listing’s own services. This console reads what was uploaded and explains the rules."
      />
      <Panel title="Organization">
        {list.ok ? (
          <OrganizationPicker path={BULK_PATH} organizations={choices} selected={organizationId} />
        ) : (
          <ReadNotice reason={list.reason} />
        )}
      </Panel>
      {organizationId === undefined || uploads === undefined ? (
        <EmptyNotice>Choose an organization to see its uploads.</EmptyNotice>
      ) : !uploads.ok ? (
        <ReadNotice reason={uploads.reason} />
      ) : (
        <Panel title="Its uploads">
          <DataTable
            caption="Uploads"
            columns={[
              { key: 'created', header: 'Uploaded' },
              { key: 'status', header: 'Status' },
              { key: 'rows', header: 'Rows ready', numeric: true },
              { key: 'problems', header: 'Problems', numeric: true },
              { key: 'applied', header: 'Applied' },
            ]}
            rows={uploads.data.items.map((upload) => ({
              key: upload.id,
              cells: {
                created: upload.createdAt.slice(0, 16).replace('T', ' '),
                status: (
                  <Badge tone={upload.status === 'applied' ? 'success' : 'neutral'}>
                    {upload.status}
                  </Badge>
                ),
                rows: upload.rowCount,
                problems: upload.problemCount,
                applied:
                  upload.appliedAt === null ? (
                    <Dash />
                  ) : (
                    upload.appliedAt.slice(0, 16).replace('T', ' ')
                  ),
              },
            }))}
            empty={<EmptyNotice>No upload yet.</EmptyNotice>}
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
      <Panel
        title="What an upload may say"
        description="A header row naming these columns; “location” is required — a store code or a listing id — and an empty cell changes nothing (q959). There is no photo column (q960)."
      >
        <p className="font-mono text-xs">{ORGANIZATION_IMPORT_COLUMNS.join(', ')}</p>
      </Panel>
      <EnterpriseSwitches flags={flags} />
      <SettingsScreen
        settings={settings}
        canEdit={canEdit}
        keys={['enterprise.import_max_rows']}
        emptyMessage="No enterprise settings are catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}
