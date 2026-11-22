'use client';

/**
 * `EVT-4`: "Venue = registered business via search over venue-capable
 * profiles" (P52, feature map §11 "Search & pick").
 *
 * The search goes through `/api/venues` with the slot the organizer has chosen
 * — start, duration and the party size (everyone on the list plus the
 * organizer) — so each result carries P44's availability *hint*. A hint, never
 * a filter: an unavailable venue is still listed and still pickable, because
 * the venue decides each request; the badge is what tells the organizer it is
 * likely to decline.
 *
 * TASK-240: with the flag `venue_types` on, a "Venue type" select beside the
 * box narrows the search to venues offering that type (`venueTypeId`, a real
 * filter), and each result shows what it offers as chips.
 */

import { useActionState, useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, Input } from '@jeiger/ui';
import type { VenueAvailabilityStatus, VenueResult } from '@jeiger/contracts';

import { setEventVenue } from '@/actions/event.actions';
import { EVENT_ADDRESS_ID, EventFields } from '@/components/events/event-fields';
import { FormError } from '@/components/forms/form-parts';
import { SearchMap } from '@/components/search/search-map';
import {
  VenueTypeChips,
  VenueTypeSelect,
  type VenueTypeOption,
} from '@/components/events/venue-type-fields';

export interface CurrentVenue {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly coordinates: { readonly latitude: number; readonly longitude: number } | null;
}

export interface VenuePickerProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly current: CurrentVenue | null;
  readonly startsAt: string | null;
  readonly durationMin: number | null;
  readonly partySize: number;
  readonly locked: boolean;
  /** The active venue types to filter by; `null` while the flag `venue_types` is off. */
  readonly venueTypes?: readonly VenueTypeOption[] | null;
}

/** How a hint reads as a badge tone. */
export function availabilityTone(
  status: VenueAvailabilityStatus,
): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'available') return 'success';
  if (status === 'unstated') return 'neutral';
  if (status === 'over_capacity' || status === 'blackout' || status === 'past') return 'danger';
  return 'warning';
}

export function VenuePicker(props: VenuePickerProps): React.JSX.Element {
  const { csrf, eventId, current, startsAt, durationMin, partySize, locked } = props;
  const venueTypes = props.venueTypes ?? null;
  const t = useTranslations('events.venue');
  const router = useRouter();
  const resultsId = useId();
  const typeFilterId = useId();
  const [typeFilter, setTypeFilter] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<readonly VenueResult[] | undefined>(undefined);
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [result, formAction, pending] = useActionState(setEventVenue, undefined);

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  const search = async (): Promise<void> => {
    setSearching(true);
    setSearchFailed(false);
    const params = new URLSearchParams({ limit: '10' });
    if (query.trim().length > 0) params.set('q', query.trim());
    if (venueTypes !== null && typeFilter.length > 0) params.set('venueTypeId', typeFilter);
    if (startsAt !== null) {
      params.set('startsAt', startsAt);
      if (durationMin !== null) params.set('durationMin', String(durationMin));
      params.set('partySize', String(Math.max(1, partySize)));
    }
    try {
      const response = await fetch(`/api/venues?${params.toString()}`);
      if (!response.ok) {
        setSearchFailed(true);
        return;
      }
      const page = (await response.json()) as { items: VenueResult[] };
      setResults(page.items);
    } catch {
      setSearchFailed(true);
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {current === null ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-sm">
            <span className="text-foreground-muted">{t('current')}: </span>
            <a
              href={`/biz/${encodeURIComponent(current.slug)}`}
              className="font-semibold underline underline-offset-4"
              data-testid="event-venue"
            >
              {current.name}
            </a>
          </p>
          {current.coordinates === null ? null : (
            <div className="h-56 overflow-hidden rounded-md border border-border">
              <SearchMap
                pins={[
                  {
                    id: current.id,
                    name: current.name,
                    coordinates: current.coordinates,
                    sponsored: false,
                  },
                ]}
                onSearchArea={() => undefined}
                searchable={false}
                className="h-full"
              />
            </div>
          )}
          {locked ? null : (
            <form action={formAction}>
              <EventFields csrf={csrf} eventId={eventId} />
              <input type="hidden" name="venueBusinessId" value="" />
              <Button type="submit" variant="secondary" size="sm" loading={pending}>
                {t('clear')}
              </Button>
            </form>
          )}
        </div>
      )}

      {locked ? null : (
        <div className="flex flex-col gap-3">
          {startsAt === null ? (
            <p className="text-xs text-foreground-muted">{t('setDateForAvailability')}</p>
          ) : null}
          <div className="flex flex-wrap items-end gap-2">
            <Input
              label={t('searchLabel')}
              value={query}
              onChange={(change) => setQuery(change.target.value)}
              onKeyDown={(key) => {
                if (key.key === 'Enter') {
                  key.preventDefault();
                  void search();
                }
              }}
              containerClassName="min-w-48 flex-1"
              aria-controls={resultsId}
            />
            {venueTypes === null || venueTypes.length === 0 ? null : (
              <div className="min-w-48 flex-1">
                <VenueTypeSelect
                  id={typeFilterId}
                  label={t('typeFilter')}
                  emptyLabel={t('anyType')}
                  types={venueTypes}
                  value={typeFilter}
                  onChange={setTypeFilter}
                />
              </div>
            )}
            <Button
              type="button"
              variant="secondary"
              loading={searching}
              onClick={() => void search()}
            >
              {t('search')}
            </Button>
          </div>
          <FormError result={result} />
          {searchFailed ? (
            <p role="alert" className="text-sm text-danger">
              {t('searchFailed')}
            </p>
          ) : null}
          <div id={resultsId} aria-live="polite">
            {results === undefined ? null : results.length === 0 ? (
              // TASK-134: an empty search offers the address box, so the form
              // never dead-ends on a city with no registered venue yet.
              <p className="text-sm text-foreground-muted" data-testid="venue-none">
                {t('noResults')}{' '}
                <a
                  href={`#${EVENT_ADDRESS_ID}`}
                  className="font-medium text-foreground underline"
                  onClick={(click) => {
                    const box = document.getElementById(EVENT_ADDRESS_ID);
                    if (box === null) return;
                    click.preventDefault();
                    box.scrollIntoView({ block: 'center' });
                    box.focus();
                  }}
                >
                  {t('useAddress')}
                </a>
              </p>
            ) : (
              <ul className="flex flex-col gap-2" aria-label={t('results')}>
                {results.map((venue) => (
                  <li
                    key={venue.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3"
                  >
                    <div className="flex flex-col gap-1">
                      <span className="text-sm font-semibold">{venue.name}</span>
                      <span className="flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
                        {venue.venueCapacity === null
                          ? null
                          : t('capacity', { n: venue.venueCapacity })}
                        {venue.availability === null ? null : (
                          <Badge tone={availabilityTone(venue.availability.status)} size="sm">
                            {t(`availability.${venue.availability.status}`)}
                            {venue.availability.remainingCapacity === null
                              ? ''
                              : ` · ${t('remaining', { n: venue.availability.remainingCapacity })}`}
                          </Badge>
                        )}
                        {/* TASK-241e: how far the listing has proved it is who it says. */}
                        {venue.tier === undefined ? null : (
                          <Badge
                            tone={venue.tier === 'listed' ? 'neutral' : 'success'}
                            size="sm"
                            data-testid="venue-tier"
                          >
                            {t(`tiers.${venue.tier}`)}
                          </Badge>
                        )}
                        {/* TASK-241f: a place takes no booking; the event is only held there. */}
                        {venue.bookable === false ? (
                          <Badge tone="neutral" size="sm" data-testid="venue-location-only">
                            {t('locationOnly')}
                          </Badge>
                        ) : null}
                      </span>
                      {venueTypes === null ? null : <VenueTypeChips types={venue.venueTypes} />}
                    </div>
                    <form action={formAction}>
                      <EventFields csrf={csrf} eventId={eventId} />
                      <input type="hidden" name="venueBusinessId" value={venue.id} />
                      <Button
                        type="submit"
                        size="sm"
                        loading={pending}
                        aria-label={t('pick', { name: venue.name })}
                      >
                        {t('choose')}
                      </Button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
