/**
 * Businesses ▸ Venues (`BIZ-4`, feature map §7, §40).
 *
 * Which listings can host an event, and what decides whether one is *offered*.
 *
 * ## Venue capability is the owner's switch; eligibility is the platform's
 *
 * `venue_capable` is a column a business sets on its own dashboard, with a
 * capacity and pricing beside it. Whether a venue of that *category* may be
 * booked at all is `category_feature_eligibility` for `venue.book` — PDD §6
 * step 3 — and that is an administrator's decision. The two are on one screen
 * because "why is this venue not appearing in event forms" has both answers,
 * and reading only one of them sends somebody to the wrong person.
 *
 * ## The capability is not toggled here
 *
 * A venue is a business's own commercial decision: capacity, room hire, a
 * deposit. An administrator flipping the column would be publishing a booking
 * offer the business never made. What an administrator changes is the category
 * rule, and that changes the whole category.
 *
 * ## Venue types are the platform's registry (TASK-240, TAX-5, q1347)
 *
 * What kind of place a venue is — a pickleball court, a function room — and
 * the questions each kind asks are rows an administrator keeps
 * (`GET /admin/venue-types`, `permission.taxonomy.read`). The list is drawn
 * here; each type is edited on its own sub-page under this node
 * (`/businesses/venues/types/…`, `permission.taxonomy.edit`), because §40
 * gives venue types no node of its own. A business ticks which types it
 * offers on its dashboard; nothing here edits that. A save lands back here
 * with a closed-list `?done=`, so the list is re-read.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input, formatMoney } from '@jeiger/ui';

import { SettingsScreen } from '@/components/config/settings-screen';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import { listBusinesses } from '@/lib/server/businesses';
import { listConfig, underPrefix } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';
import { listCategories, listCategoryEligibility, listVenueTypes } from '@/lib/server/taxonomy';
import {
  NEW_VENUE_TYPE_PATH,
  VENUE_TYPE_OUTCOMES,
  venueTypeCounts,
  venueTypeOutcomeOf,
  venueTypePath,
} from '@/lib/venue-types';

export const metadata: Metadata = { title: 'Venues' };

export default async function VenuesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const q = one(params['q']);
  const outcome = venueTypeOutcomeOf(params['done']);

  const [session, venues, eligibility, categories, settings, venueTypes] = await Promise.all([
    currentSession(),
    listBusinesses({ venueCapable: true, ...(q === undefined ? {} : { q }) }),
    listCategoryEligibility('venue.book'),
    listCategories(),
    listConfig(),
    listVenueTypes(),
  ]);

  const canEditConfig = session !== undefined && can(session, 'permission.config.edit');
  const canEditTypes = session !== undefined && can(session, 'permission.taxonomy.edit');
  const categoryName = new Map(
    (categories.ok ? categories.data : []).map((row) => [row.id, row.name]),
  );

  return (
    <>
      <PageHeader
        title="Venues"
        description="Listings that can host an event, and the category rules that decide whether one is offered at all. Capability is the business's switch; eligibility is the platform's."
      />

      {outcome === undefined ? null : (
        <output className="block text-sm text-success">{VENUE_TYPE_OUTCOMES[outcome]}</output>
      )}

      <Panel title="Find">
        <form className="flex items-end gap-3">
          <Input name="q" label="Name contains" defaultValue={q ?? ''} containerClassName="w-96" />
          <Button type="submit" variant="secondary">
            Filter
          </Button>
        </form>
      </Panel>

      <Panel
        title="Venue-capable listings"
        description={
          venues.ok ? pageSummary(venues.data.items.length, venues.data.total, 'venues') : undefined
        }
      >
        {venues.ok ? (
          <DataTable
            caption="Listings with venue capability turned on, with their capacity and room-hire pricing."
            empty="No listing has venue capability. A business turns it on from its own dashboard, with a capacity and pricing beside it — an administrator flipping the column would be publishing a booking offer nobody made."
            columns={[
              { key: 'name', header: 'Venue' },
              { key: 'status', header: 'Listing status' },
              { key: 'capacity', header: 'Capacity', numeric: true },
              { key: 'pricing', header: 'Pricing' },
              { key: 'verified', header: 'Verified' },
            ]}
            rows={venues.data.items.map((row) => ({
              key: row.id,
              cells: {
                name: (
                  <Link
                    className="text-link underline underline-offset-2"
                    href={`/businesses/all-pending-claimed/${row.id}` as Route}
                  >
                    {row.name}
                  </Link>
                ),
                status: (
                  <Badge mono size="sm" tone={row.status === 'published' ? 'success' : 'warning'}>
                    {row.status}
                  </Badge>
                ),
                capacity: row.venueCapacity ?? '—',
                pricing: <VenuePrice pricing={row.venuePricing} />,
                verified:
                  row.verifiedAt === null ? (
                    <span className="text-xs text-foreground-subtle">no</span>
                  ) : (
                    <Badge mono size="sm" tone="success">
                      yes
                    </Badge>
                  ),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={venues.reason} />
        )}
      </Panel>

      <Panel
        title="Which categories may be booked"
        description="category_feature_eligibility for venue.book — PDD §6 step 3. The table ships empty, and empty means every category is eligible."
      >
        {eligibility.ok ? (
          <DataTable
            caption="Category rules for the venue.book capability."
            empty="No rule narrows venue.book, so every category is eligible — the shipped state. A rule here is a deliberate narrowing: a dentist is a business, not a venue."
            columns={[
              { key: 'category', header: 'Category' },
              { key: 'enabled', header: 'Decision' },
              { key: 'note', header: 'Note' },
            ]}
            rows={eligibility.data.map((rule) => ({
              key: rule.id,
              cells: {
                category: categoryName.get(rule.categoryId) ?? rule.categoryId,
                enabled: (
                  <Badge mono size="sm" tone={rule.enabled ? 'success' : 'danger'}>
                    {rule.enabled ? 'bookable' : 'not bookable'}
                  </Badge>
                ),
                note: rule.note ?? '—',
              },
            }))}
          />
        ) : (
          <ReadNotice reason={eligibility.reason} />
        )}
        <p className="pt-3 text-sm text-foreground-muted">
          Edited on{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={'/businesses/categories-services-amenities-attributes' as Route}
          >
            Categories/Services/Amenities/Attributes
          </Link>
          , with the rest of the taxonomy — one editor per table.
        </p>
      </Panel>

      <Panel
        title="Venue types"
        description="What kind of place a venue can be, and what each kind asks: facility fields on the business dashboard, event fields in the Create Event form. Ships behind the venue_types flag."
        actions={
          canEditTypes ? (
            <Link
              className="text-link text-sm underline underline-offset-2"
              href={NEW_VENUE_TYPE_PATH as Route}
            >
              New venue type
            </Link>
          ) : undefined
        }
      >
        {venueTypes.ok ? (
          <DataTable
            caption="Venue types, disabled ones included, with how many categories and fields each has."
            empty="No venue type exists, so no venue can say what it offers and the Create Event form asks nothing about the place."
            columns={[
              { key: 'name', header: 'Venue type' },
              { key: 'kind', header: 'Kind' },
              { key: 'status', header: 'Status' },
              { key: 'unit', header: 'Unit' },
              { key: 'categories', header: 'Categories', numeric: true },
              { key: 'event', header: 'Event fields', numeric: true },
              { key: 'facility', header: 'Facility fields', numeric: true },
            ]}
            rows={venueTypes.data.map((row) => {
              const counts = venueTypeCounts(row);
              return {
                key: row.id,
                cells: {
                  name: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={venueTypePath(row.id) as Route}
                    >
                      {row.name}
                    </Link>
                  ),
                  kind: row.kind,
                  status: (
                    <Badge mono size="sm" tone={row.status === 'active' ? 'success' : 'warning'}>
                      {row.status}
                    </Badge>
                  ),
                  unit: row.unitNoun,
                  categories: counts.categories === 0 ? 'all' : counts.categories,
                  event: counts.event,
                  facility: counts.facility,
                },
              };
            })}
          />
        ) : (
          <ReadNotice reason={venueTypes.reason} />
        )}
      </Panel>

      {/*
       * The venue family, plus the Theme rule an event is sent under
       * (`event.min_theme_products`, q1347, owner 2026-11-21): no events
       * console holds `event.` settings, so it sits beside the registry whose
       * event fields the same Send asks for. One screen, so one notice.
       */}
      <SettingsScreen
        settings={settings}
        canEdit={canEditConfig}
        keys={[
          ...(settings.ok ? underPrefix(settings.data, 'business.venue') : []).map(
            (setting) => setting.key,
          ),
          'event.min_theme_products',
        ]}
        emptyMessage="No venue settings are catalogued beyond the capacity ceiling."
      />
    </>
  );
}

/** Room hire and a head charge, as money rather than minor units. */
function VenuePrice({ pricing }: { readonly pricing: unknown }): React.JSX.Element {
  if (pricing === null || typeof pricing !== 'object') {
    return <span className="text-xs text-foreground-subtle">not priced</span>;
  }

  const value = pricing as {
    currency?: string;
    flat?: number;
    perPerson?: number;
    depositPct?: number;
  };
  const currency = value.currency ?? 'USD';
  const parts: string[] = [];

  if (typeof value.flat === 'number') parts.push(`${formatMoney(value.flat, currency)} hire`);
  if (typeof value.perPerson === 'number') {
    parts.push(`${formatMoney(value.perPerson, currency)} a head`);
  }
  if (typeof value.depositPct === 'number') parts.push(`${value.depositPct}% deposit`);

  return parts.length === 0 ? (
    <span className="text-xs text-foreground-subtle">not priced</span>
  ) : (
    <span className="text-xs">{parts.join(' · ')}</span>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
