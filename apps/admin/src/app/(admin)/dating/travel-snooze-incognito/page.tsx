/**
 * Dating ▸ Travel/Snooze/Incognito (`DATE-7`, `GEO-3`; feature map §4, §15;
 * P74 — what P70 and P71 left to this task).
 *
 * - **Travel Mode** — the destination catalogue over `/admin/geo/travel-cities`
 *   (`permission.location.read`/`.edit`, the geo database's own permissions),
 *   the `travel_mode` flag and the `geo.travel_mode` grant. A traveller moves
 *   where they *appear*, never the country their rules come from.
 * - **Snooze** — `snooze.durations` through the config editor, the Away
 *   statuses as the `snooze_statuses` catalogue (the same editor Profiles ▸
 *   Prompts & Opening Moves uses), and the `snooze_mode` flag.
 * - **Incognito** — the `dating.incognito` grant; nothing else configures it.
 */

import type { Metadata } from 'next';
import { Button, Input } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { OfferCityForm, TravelCityControls } from '@/components/dating/travel-forms';
import { FlagStates, GrantList, Key, RuleSettings } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { CatalogScreen } from '@/components/profiles/catalog-screen';
import { DataTable } from '@/components/table';
import { DATING_CONSOLES } from '@/lib/dating-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { listTravelCities } from '@/lib/server/dating';
import { listFlags } from '@/lib/server/flags';
import { listLocations } from '@/lib/server/locations';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Travel/Snooze/Incognito' };

export default async function TravelSnoozeIncognitoPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const cityQuery = one(params['city']);
  const [session, travel, settings, flags] = await Promise.all([
    currentSession(),
    listTravelCities(),
    listConfig(),
    listFlags(),
  ]);
  const canEditPlaces = can(session, 'permission.location.edit');
  const candidates = canEditPlaces
    ? await listLocations({ kind: 'city', q: cityQuery, limit: 50 })
    : undefined;
  const offered = new Set(travel.ok ? travel.data.items.map((city) => city.locationId) : []);
  const rules = DATING_CONSOLES['travel-snooze-incognito'];

  return (
    <>
      <PageHeader
        title="Travel/Snooze/Incognito"
        description="Three ways a dater changes who sees them: appearing in another city, stepping away for a while, and being seen only by the people they liked."
      />

      <Panel
        title="Travel Mode destinations"
        description="Where a dater may appear. Only the candidate origin and the search document move; the country their rules come from does not."
      >
        {travel.ok ? (
          <DataTable
            caption="Travel Mode destinations"
            columns={[
              { key: 'name', header: 'City' },
              { key: 'country', header: 'Country', mono: true },
              { key: 'state', header: 'Offered' },
              { key: 'actions', header: 'Actions' },
            ]}
            rows={travel.data.items.map((city) => ({
              key: city.locationId,
              cells: {
                name: city.name,
                country: city.countryCode ?? '—',
                state: city.enabled ? 'yes' : 'paused',
                actions: canEditPlaces ? (
                  <TravelCityControls
                    locationId={city.locationId}
                    name={city.name}
                    enabled={city.enabled}
                    csrfField={<CsrfField />}
                  />
                ) : (
                  <span className="text-xs text-foreground-muted">
                    needs permission.location.edit
                  </span>
                ),
              },
            }))}
            empty="No city is offered, so Travel Mode has nowhere to go. The catalogue ships empty."
          />
        ) : (
          <ReadNotice reason={travel.reason} />
        )}

        <div className="mt-4 border-t border-border pt-4">
          {canEditPlaces && candidates !== undefined ? (
            <div className="space-y-3">
              <form className="grid items-end gap-3 sm:grid-cols-[1fr_auto]">
                <Input name="city" label="Find a city" defaultValue={cityQuery ?? ''} />
                <Button type="submit" size="sm" variant="secondary">
                  Search
                </Button>
              </form>
              {candidates.ok ? (
                <OfferCityForm
                  cities={candidates.data.items
                    .filter((city) => !offered.has(city.id))
                    .map((city) => ({ id: city.id, label: `${city.name} (${city.slug})` }))}
                  csrfField={<CsrfField />}
                />
              ) : (
                <ReadNotice reason={candidates.reason} />
              )}
            </div>
          ) : (
            <EmptyNotice>
              Offering, pausing and removing a destination needs <Key>permission.location.edit</Key>
              , which you do not hold.
            </EmptyNotice>
          )}
        </div>
      </Panel>

      <FlagStates flags={rules.flags} result={flags} />
      <GrantList grants={rules.grants}>
        <Key>geo.travel_mode</Key> sells Travel Mode; <Key>dating.incognito</Key> sells Incognito —
        seen only by people the dater liked, decided per viewer at read time and kept off the RPS
        leaderboards. Turning Incognito off is never gated, and a lapsed plan turns it off.
      </GrantList>

      <Panel title="Snooze">
        <p className="text-sm text-foreground-muted">
          A snoozed dater is hidden from candidates and Discover, their match timers pause, and
          their chats stay writable; a timed snooze ends by itself. The durations offered are{' '}
          <Key>snooze.durations</Key> below; the Away statuses a dater may show are the{' '}
          <Key>snooze_statuses</Key> catalogue, edited here with the same editor every content
          catalogue uses.
        </p>
      </Panel>
      <RuleSettings
        console="travel-snooze-incognito"
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
      />
      <CatalogScreen
        catalog="snooze_statuses"
        locale={one(params['locale']) ?? 'en'}
        offered={['snooze_statuses']}
      />
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
