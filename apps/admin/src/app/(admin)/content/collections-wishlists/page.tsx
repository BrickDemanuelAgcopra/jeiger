/**
 * Content ▸ Collections/Wishlists (`COL-1`, feature map §40).
 *
 * ## Somebody's own collection is not on this screen, on purpose
 *
 * `COL-1` gives every account default collections — a wishlist, saved places —
 * and they are private or unlisted by default. A console that listed them would
 * be a console that reads what people saved, which no support case needs and
 * which the module's own data-rights contributor treats as personal data.
 *
 * What an administrator decides is which *public* collection is promoted where.
 * That is the editorial slot table, it is the only administrative write in this
 * half of `modules/content`, and it is what this screen is.
 *
 * ## The limits that shape collections are the `collection.*` config family
 *
 * How many a person may have, how many items in one, how many collaborators,
 * whether sharing and following are on at all. They are rows rather than
 * constants, which is why they are edited here rather than deployed.
 */

import type { Metadata } from 'next';
import { Button, Input, Select } from '@jeiger/ui';
import { COLLECTION_EDITORIAL_KINDS } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { SettingsScreen } from '@/components/config/settings-screen';
import { CreateEditorialSlotForm, EditorialSlotRow } from '@/components/content/editorial-slots';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { can } from '@/lib/operator';
import { listEditorialSlots } from '@/lib/server/content';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Collections/Wishlists' };

export default async function CollectionsWishlistsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const kind = one(params['kind']);
  const locationId = one(params['locationId']);

  const [session, slots, settings] = await Promise.all([
    currentSession(),
    listEditorialSlots({ kind, locationId }),
    listConfig(),
  ]);

  const canEdit = session !== undefined && can(session, 'permission.content.moderate');
  const canEditConfig = session !== undefined && can(session, 'permission.config.edit');

  return (
    <>
      <PageHeader
        title="Collections/Wishlists"
        description="Which public collections are promoted, where, and for how long. Somebody's own collections are theirs — this console does not list them, and no support flow reads one."
      />

      <Panel
        title="Editorial slots"
        description="A slot with no location is global and applies everywhere, including inside a city — which is why filtering by city shows both."
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="kind"
              label="Kind"
              defaultValue={kind ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...COLLECTION_EDITORIAL_KINDS.map((value) => ({ value, label: value })),
              ]}
            />
            <Input name="locationId" label="City" mono defaultValue={locationId ?? ''} />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {slots.ok ? (
          slots.data.length === 0 ? (
            <EmptyNotice>
              Nothing is pinned. The table ships empty — an editorial surface with no editor is a
              blank surface, which is the correct default.
            </EmptyNotice>
          ) : (
            <div>
              {slots.data.map((slot) => (
                <EditorialSlotRow
                  key={slot.id}
                  slot={slot}
                  canEdit={canEdit}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={slots.reason} />
        )}
      </Panel>

      {canEdit ? (
        <Panel title="Pin a collection">
          <CreateEditorialSlotForm csrfField={<CsrfField />} />
        </Panel>
      ) : (
        <output className="block text-sm text-foreground-muted">
          You do not hold <span className="font-mono">permission.content.moderate</span>, so the
          slots are shown and offer no controls.
        </output>
      )}

      <SettingsScreen
        settings={settings}
        canEdit={canEditConfig}
        prefixes={['collection.']}
        emptyMessage="No collection settings are catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
