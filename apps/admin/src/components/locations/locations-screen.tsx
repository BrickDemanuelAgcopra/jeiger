/**
 * One tier of the hierarchy (`GEO-1`, feature map §40 Locations).
 *
 * §40 lists Countries, States, Cities and Neighborhoods as four nodes and
 * `locations` is one table with a `kind`. Four screens differing only in a
 * string would be four places to forget the parent picker, the filter or the
 * "the table ships empty" explanation — so this is the screen and the pages
 * pass a kind.
 *
 * ## The empty state is the normal state, and it says so
 *
 * `locations` ships with no rows: the hierarchy arrives from the GeoNames
 * import or by hand. A console that showed "no results" there would read as a
 * broken filter, so an empty *unfiltered* table says where rows come from and
 * an empty *filtered* one says the filter matched nothing. They are different
 * sentences because they need different actions.
 *
 * ## The filter is a GET form, so a view is a URL
 *
 * An operator working through a country's cities pastes that link into a
 * ticket. A client-side filter would make every one of those links the same
 * page.
 */

import { Badge, Button, Input, Select } from '@jeiger/ui';
import { locationKindRank, type LocationKind } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { LocationForm } from '@/components/locations/location-form';
import { LocationRow } from '@/components/locations/location-row';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import { listLocations, listParentCandidates, type AdminLocation } from '@/lib/server/locations';
import { currentSession } from '@/lib/server/roles';

/** The kind immediately above, whose rows the parent picker offers. */
const PARENT_KIND: Partial<Record<LocationKind, LocationKind>> = {
  state: 'country',
  county: 'state',
  city: 'state',
  neighborhood: 'city',
  postcode: 'city',
};

export interface LocationsSearch {
  readonly q?: string;
  readonly parentId?: string;
  readonly supported?: string;
  readonly featured?: string;
}

export async function LocationsScreen({
  kind,
  title,
  description,
  search,
}: {
  readonly kind: LocationKind;
  readonly title: string;
  readonly description: React.ReactNode;
  readonly search: LocationsSearch;
}): Promise<React.JSX.Element> {
  const parentKind = PARENT_KIND[kind];

  const [session, rows, parents] = await Promise.all([
    currentSession(),
    listLocations({
      kind,
      parentId: search.parentId,
      q: search.q,
      supported: boolish(search.supported),
      featured: boolish(search.featured),
    }),
    parentKind === undefined ? Promise.resolve(undefined) : listParentCandidates(parentKind),
  ]);

  const canEdit = session !== undefined && can(session, 'permission.location.edit');
  const parentRows = parents?.ok === true ? parents.data.items : [];
  const parentNames = new Map(parentRows.map((row) => [row.id, row.name]));

  const filtered =
    search.q !== undefined ||
    search.parentId !== undefined ||
    search.supported !== undefined ||
    search.featured !== undefined;

  return (
    <>
      <PageHeader
        title={title}
        description={description}
        actions={<Badge mono size="sm">{`rank ${locationKindRank(kind)}`}</Badge>}
      />

      <Panel
        title="Find"
        description="A GET form, so the view you are looking at is a link you can paste into a ticket."
      >
        <form className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Input name="q" label="Name contains" defaultValue={search.q ?? ''} />
          {parentKind === undefined ? null : (
            <Select
              name="parentId"
              label={`Under which ${parentKind}`}
              defaultValue={search.parentId ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...parentRows.map((parent) => ({ value: parent.id, label: parent.name })),
              ]}
            />
          )}
          <Select
            name="supported"
            label="Supported"
            defaultValue={search.supported ?? ''}
            options={[
              { value: '', label: '— either —' },
              { value: 'true', label: 'supported' },
              { value: 'false', label: 'unsupported' },
            ]}
          />
          <Select
            name="featured"
            label="Featured"
            defaultValue={search.featured ?? ''}
            options={[
              { value: '', label: '— either —' },
              { value: 'true', label: 'featured' },
              { value: 'false', label: 'not featured' },
            ]}
          />
          <Button type="submit" variant="secondary">
            Filter
          </Button>
        </form>
      </Panel>

      <Panel
        title={title}
        description={
          rows.ok ? pageSummary(rows.data.items.length, rows.data.total, 'rows') : undefined
        }
      >
        {rows.ok ? (
          rows.data.items.length === 0 ? (
            <EmptyNotice>
              {filtered
                ? 'Nothing matched that filter.'
                : 'The locations table ships empty. Rows arrive from the GeoNames import (System ▸ Cron, or POST /admin/locations/import) or are added here by hand.'}
            </EmptyNotice>
          ) : (
            <div>
              {rows.data.items.map((row: AdminLocation) => (
                <LocationRow
                  key={row.id}
                  location={row}
                  kind={kind}
                  parents={parentRows}
                  parentName={row.parentId === null ? undefined : parentNames.get(row.parentId)}
                  canEdit={canEdit}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={rows.reason} />
        )}
      </Panel>

      {canEdit ? (
        <Panel
          title={`Add a ${kind}`}
          description="Slugs are unique under the same parent, so two Springfields in two states are both fine."
        >
          <LocationForm kind={kind} parents={parentRows} csrfField={<CsrfField />} />
        </Panel>
      ) : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.location.read</span> and not{' '}
          <span className="font-mono">permission.location.edit</span>, so this page shows the
          hierarchy and offers no editors.
        </output>
      )}
    </>
  );
}

/** A query-string flag as a boolean, or `undefined` for "either". */
function boolish(value: string | undefined): boolean | undefined {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}
