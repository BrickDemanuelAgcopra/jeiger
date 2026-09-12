/**
 * Locations ▸ Service Areas (`GEO-2`, feature map §40).
 *
 * ## This screen is a lookup, not a list, and the API is why
 *
 * `GET /admin/service-areas` requires both `ownerType` and `ownerId`. That is
 * not an oversight to work around: a service area belongs to one owner, the
 * table is indexed on `(owner_type, owner_id)`, and a "every service area"
 * page would be a sequential scan on every render of a table that grows with
 * the number of businesses. So the screen asks whose, and the URL carries it —
 * which also means the view an operator is looking at is a link.
 *
 * ## It reads and does not write
 *
 * A service area is a business's or an organizer's own statement about where
 * they work, edited from their dashboard (P33). An administrator changing one
 * from here would be silently redrawing somebody's coverage, and the console
 * has no story for telling them. `permission.location.edit` does allow it at
 * the API, and if a support case ever needs it, the route is
 * `PUT /admin/service-areas/:id` — deliberately not wired to a button here.
 */

import type { Metadata } from 'next';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { SERVICE_AREA_OWNER_TYPES } from '@jeiger/contracts';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { listServiceAreas } from '@/lib/server/locations';

export const metadata: Metadata = { title: 'Service Areas' };

export default async function ServiceAreasPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const ownerType = one(params['ownerType']) ?? SERVICE_AREA_OWNER_TYPES[0];
  const ownerId = one(params['ownerId']);

  const areas = ownerId === undefined ? undefined : await listServiceAreas(ownerType, ownerId);

  return (
    <>
      <PageHeader
        title="Service Areas"
        description="Where a business or an organizer says it works — a named location, a radius around a point, or a drawn boundary. GEO-2 resolves a request against these."
      />

      <Panel
        title="Whose"
        description="The API answers per owner, because the table is indexed that way and a platform-wide scan is not a page."
      >
        <form className="grid items-end gap-3 sm:grid-cols-[12rem_1fr_auto]">
          <Select
            name="ownerType"
            label="Owner type"
            defaultValue={ownerType}
            options={SERVICE_AREA_OWNER_TYPES.map((value) => ({ value, label: value }))}
          />
          <Input
            name="ownerId"
            label="Owner id"
            mono
            defaultValue={ownerId ?? ''}
            hint="A business id, or a user id for an organizer."
          />
          <Button type="submit" variant="secondary">
            Look up
          </Button>
        </form>
      </Panel>

      {areas === undefined ? (
        <Panel title="Areas">
          <EmptyNotice>
            Name an owner above. There is deliberately no &ldquo;all service areas&rdquo; view.
          </EmptyNotice>
        </Panel>
      ) : (
        <Panel title="Areas" description={`${ownerType} ${ownerId ?? ''}`}>
          {areas.ok ? (
            <DataTable
              caption="Service areas for this owner, with how each one is expressed."
              empty="This owner has declared no service areas. Requests fall back to the platform default radius."
              columns={[
                { key: 'label', header: 'Label' },
                { key: 'shape', header: 'Shape' },
                { key: 'locationId', header: 'Location', mono: true },
                { key: 'centre', header: 'Centre', mono: true },
                { key: 'id', header: 'Id', mono: true },
              ]}
              rows={areas.data.map((area) => ({
                key: area.id,
                cells: {
                  label: area.label ?? <span className="text-foreground-subtle">—</span>,
                  shape: (
                    <div className="flex flex-wrap gap-1.5">
                      {area.locationId === null ? null : (
                        <Badge mono size="sm">
                          named location
                        </Badge>
                      )}
                      {area.radiusM === null ? null : (
                        <Badge
                          mono
                          size="sm"
                        >{`${Math.round(area.radiusM / 1000)} km radius`}</Badge>
                      )}
                      {area.hasPolygon ? (
                        <Badge mono size="sm">
                          drawn boundary
                        </Badge>
                      ) : null}
                      {area.locationId === null && area.radiusM === null && !area.hasPolygon ? (
                        <Badge mono size="sm" tone="warning">
                          empty
                        </Badge>
                      ) : null}
                    </div>
                  ),
                  locationId: area.locationId ?? '—',
                  centre:
                    area.center === null
                      ? '—'
                      : `${area.center.latitude.toFixed(4)}, ${area.center.longitude.toFixed(4)}`,
                  id: area.id,
                },
              }))}
            />
          ) : (
            <ReadNotice reason={areas.reason} />
          )}
        </Panel>
      )}

      <Panel title="Editing one">
        <p className="text-sm text-foreground-muted">
          A service area is the owner&rsquo;s own statement about where they work, edited from the
          business dashboard. This console reads them so a support case can answer &ldquo;why did
          this business not appear in that search&rdquo;, and offers no editor — an administrator
          redrawing somebody&rsquo;s coverage with no way to tell them is not a thing the product
          has a story for.
        </p>
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
