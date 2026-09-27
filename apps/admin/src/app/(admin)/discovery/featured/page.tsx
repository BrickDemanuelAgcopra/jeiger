/**
 * Discovery ▸ Featured (`SRCH-5`; feature map §5 row "Sponsored/featured":
 * "editorial featured results"; P95 · TASK-095).
 *
 * The editorial pins — `search_featured_slots` — over `/admin/search/
 * featured-slots`, the first caller of its four routes. **Not** a paid
 * placement: a bought masonry placement is Home Feed ▸ Featured Products and an
 * Event Boost is Advertising ▸ Boosts/Spotlights; both lift organic ranking only
 * through `ranking.weights.sponsorship`. A slot is pinned by a person with a
 * reason, and matched most-specific first (`rankFeaturedSlots`).
 */

import type { Metadata } from 'next';
import { Badge } from '@jeiger/ui';

import { SettingsScreen } from '@/components/config/settings-screen';
import { CsrfField } from '@/components/csrf-field';
import { EditorLink, Key } from '@/components/dating/rule-panels';
import { FeaturedSlotForm, RetireSlotForm } from '@/components/discovery/discovery-forms';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import { DISCOVERY_CONSOLES } from '@/lib/discovery-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';
import { featuredSlots, searchSettings } from '@/lib/server/search';

export const metadata: Metadata = { title: 'Featured' };

const OUTCOMES = {
  created: 'Pinned.',
  saved: 'Saved.',
  retired: 'Retired.',
} as const;

export default async function FeaturedPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const done = (await searchParams)['done'];
  const outcome =
    typeof done === 'string' && done in OUTCOMES
      ? OUTCOMES[done as keyof typeof OUTCOMES]
      : undefined;
  const [session, slots, view, settings] = await Promise.all([
    currentSession(),
    featuredSlots(),
    searchSettings(),
    listConfig(),
  ]);
  const canEdit = can(session, 'permission.search.edit');

  return (
    <>
      <PageHeader
        title="Featured"
        description="Results pinned by hand to the top of a search — for one phrase, one category, one place, or everywhere — each with the reason it was pinned."
      />
      {outcome === undefined ? null : (
        <output className="block text-sm text-success">{outcome}</output>
      )}

      <Panel
        title="Pinned slots"
        description={
          view.ok
            ? `At most ${view.data.featuredSlotsMax} pinned results show on one page (search.featured_slots_max; 0 turns pinning off).`
            : undefined
        }
      >
        {slots.ok ? (
          <DataTable
            caption="Editorial featured slots, most specific first"
            empty="Nothing is pinned. Every search is ordered by the engine alone."
            columns={[
              { key: 'what', header: 'Pinned' },
              { key: 'where', header: 'Only for' },
              { key: 'position', header: 'Position', numeric: true },
              { key: 'window', header: 'Runs', mono: true },
              { key: 'note', header: 'Why' },
              { key: 'actions', header: 'Actions' },
            ]}
            rows={slots.data.map((slot) => ({
              key: slot.id,
              cells: {
                what: (
                  <span className="flex flex-col">
                    <Badge mono size="sm">
                      {slot.entityType}
                    </Badge>
                    <span className="font-mono text-xs">{slot.entityId}</span>
                  </span>
                ),
                where:
                  slot.query === null && slot.categoryId === null && slot.locationId === null ? (
                    'every search of its type'
                  ) : (
                    <span className="flex flex-col text-xs">
                      {slot.query === null ? null : <span>{`“${slot.query}”`}</span>}
                      {slot.categoryId === null ? null : (
                        <span className="font-mono">{`category ${slot.categoryId}`}</span>
                      )}
                      {slot.locationId === null ? null : (
                        <span className="font-mono">{`place ${slot.locationId}`}</span>
                      )}
                    </span>
                  ),
                position: slot.position,
                window:
                  slot.startsAt === null && slot.endsAt === null ? (
                    <Dash />
                  ) : (
                    `${slot.startsAt?.slice(0, 16) ?? '…'} → ${slot.endsAt?.slice(0, 16) ?? '…'}`
                  ),
                note: slot.note,
                actions: canEdit ? (
                  <RetireSlotForm csrfField={<CsrfField />} slotId={slot.id} />
                ) : (
                  <Dash />
                ),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={slots.reason} />
        )}
      </Panel>

      {canEdit && slots.ok
        ? slots.data.map((slot) => (
            <Panel key={slot.id} title={`Edit the ${slot.entityType} slot ${slot.id.slice(0, 8)}`}>
              <FeaturedSlotForm csrfField={<CsrfField />} slot={slot} />
            </Panel>
          ))
        : null}

      {canEdit ? (
        <Panel
          title="Pin a result"
          description="Empty query, category and place mean every search of that type. Times are UTC."
        >
          <FeaturedSlotForm csrfField={<CsrfField />} />
        </Panel>
      ) : (
        <p className="text-sm text-foreground-muted">
          Pinning, editing and retiring a slot needs <Key>permission.search.edit</Key>.
        </p>
      )}

      <Panel title="Not a paid placement">
        <p className="text-sm text-foreground-muted">
          A bought placement is{' '}
          <EditorLink href="/home-feed/featured-products">Home Feed ▸ Featured Products</EditorLink>{' '}
          or an <EditorLink href="/advertising/boosts-spotlights">Event Boost</EditorLink>; both
          lift a result only through <Key>ranking.weights.sponsorship</Key>. A slot here is chosen
          by a person, is not paid for, and carries its reason.
        </p>
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={DISCOVERY_CONSOLES.featured.keys}
        emptyMessage="search.featured_slots_max is not in the catalogue this API serves."
      />
    </>
  );
}
