'use client';

/**
 * The search filters — `SRCH-3`, feature map §5.
 *
 * > "Business filters (open now, price, rating, distance, reservation,
 * > waitlist, RAQ, delivery, accessibility…) and event/group filters (date,
 * > online/in-person, distance, category, time of day)"
 *
 * ## Two sources, and the split is not arbitrary
 *
 * The filters that come from **columns on `businesses`** — open now, price
 * level, rating, distance, venue-capable, has media — are written out below,
 * because they are fields of a table this platform defines and they exist in
 * every installation.
 *
 * Everything else comes from `GET /search/filters`, derived from the taxonomy's
 * `filter_mapping_json`. That is the whole point of that column: an
 * administrator catalogues "outdoor seating" and it becomes a filter with no
 * deployment. `TAX-3` seeds no attributes, so the served half is empty today
 * and this panel shows the six built-in groups — which is the correct, not the
 * degraded, state.
 *
 * ## Every control is a link, and the URL is the state
 *
 * There is no local filter state to get out of step with the address bar. A
 * chip writes the next `URLSearchParams` and navigates; the server re-renders
 * from it. That is what makes a filtered search shareable, bookmarkable and
 * back-button-correct — `SearchQueryDto`'s own header calls it out as the
 * reason the API query is flat, and this is the client half of the same rule.
 *
 * `router.replace` rather than `push` for a *toggle*: twenty chips tried and
 * untried should not be twenty entries somebody has to press Back through.
 * Changing the *query text* does push, because that is a new search.
 */

import { useCallback, useId, useMemo, useTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Icon, cn } from '@jeiger/ui';
import {
  EVENT_FORMATS,
  PRICE_LEVELS,
  SEARCH_ENTITY_TYPES,
  SEARCH_SORTS,
  TIME_OF_DAY_BANDS,
  type SearchFilterPanel as ServedPanel,
} from '@jeiger/contracts';

import {
  activeFilterCount,
  toggleSearchParam,
  withSearchParam,
  type SearchParamName,
} from '@/lib/search-params';

export interface FilterPanelProps {
  /** Derived from the taxonomy. Empty until an administrator catalogues attributes. */
  readonly served: ServedPanel;
  /** Names a filter the URL carried and the schema rejected, so it can be said aloud. */
  readonly ignored: readonly string[];
}

export function FilterPanel({ served, ignored }: FilterPanelProps): React.JSX.Element {
  const t = useTranslations('search.filters');
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const headingId = useId();

  /*
   * Memoised, because every callback below closes over it: a fresh
   * `URLSearchParams` on each render would give every handler a new identity
   * and make `useCallback` pointless — which is what `exhaustive-deps` reports.
   */
  const current = useMemo(() => new URLSearchParams(params.toString()), [params]);

  const navigate = useCallback(
    (next: URLSearchParams) => {
      const query = next.toString();
      startTransition(() => {
        // `replace`, so a filter session is one history entry. See the header.
        router.replace(query.length === 0 ? pathname : `${pathname}?${query}`, { scroll: false });
      });
    },
    [pathname, router],
  );

  const toggle = useCallback(
    (name: SearchParamName, value: string) => navigate(toggleSearchParam(current, name, value)),
    [current, navigate],
  );

  const set = useCallback(
    (name: SearchParamName, value: string | undefined) =>
      navigate(withSearchParam(current, name, value)),
    [current, navigate],
  );

  const has = (name: SearchParamName, value: string): boolean =>
    current
      .getAll(name)
      .flatMap((entry) => entry.split(','))
      .includes(value);

  const applied = activeFilterCount(current);

  return (
    <section
      aria-labelledby={headingId}
      // `aria-busy` while a navigation is in flight, so a screen reader is told
      // the list is being replaced rather than reading a stale one.
      aria-busy={pending}
      className="flex flex-col gap-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="text-heading-sm">
          {t('heading')}
        </h2>
        {applied === 0 ? null : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              // Keep the query text and the sort; drop every filter. "Clear
              // filters" that also cleared what you searched for would be a
              // different button.
              const cleared = new URLSearchParams();
              const text = current.get('q');
              const sort = current.get('sort');
              if (text !== null) cleared.set('q', text);
              if (sort !== null) cleared.set('sort', sort);
              navigate(cleared);
            }}
          >
            <Icon name="x" className="size-4" />
            {t('clear', { count: applied })}
          </Button>
        )}
      </div>

      {ignored.length === 0 ? null : (
        // A filter that silently did nothing is indistinguishable from one that
        // matched everything, so a rejected parameter is said aloud rather than
        // dropped. `<output>` because it is polite and because the a11y rule set
        // prefers the element to `role="status"`.
        <output className="block text-sm text-foreground-muted">
          {t('ignored', { names: [...new Set(ignored)].join(', ') })}
        </output>
      )}

      <Group label={t('types')}>
        {SEARCH_ENTITY_TYPES.map((type) => (
          <Chip
            key={type}
            pressed={has('types', type)}
            onClick={() => toggle('types', type)}
            label={t(`type.${type}`)}
          />
        ))}
      </Group>

      <Group label={t('business')}>
        <Chip
          pressed={current.get('openNow') === 'true'}
          onClick={() => set('openNow', current.get('openNow') === 'true' ? undefined : 'true')}
          label={t('openNow')}
        />
        <Chip
          pressed={current.get('venueCapable') === 'true'}
          onClick={() =>
            set('venueCapable', current.get('venueCapable') === 'true' ? undefined : 'true')
          }
          label={t('venueCapable')}
        />
        <Chip
          pressed={current.get('hasMedia') === 'true'}
          onClick={() => set('hasMedia', current.get('hasMedia') === 'true' ? undefined : 'true')}
          label={t('hasMedia')}
        />
      </Group>

      <Group label={t('price')}>
        {PRICE_LEVELS.map((level) => (
          <Chip
            key={level}
            pressed={has('priceLevels', String(level))}
            onClick={() => toggle('priceLevels', String(level))}
            label={'$'.repeat(level)}
            // The glyphs alone are not a name: "$$" reads as "dollar dollar".
            accessibleName={t('priceLevel', { level })}
          />
        ))}
      </Group>

      <Group label={t('rating')}>
        {[3, 3.5, 4, 4.5].map((minimum) => (
          <Chip
            key={minimum}
            pressed={current.get('minRating') === String(minimum)}
            onClick={() =>
              set(
                'minRating',
                current.get('minRating') === String(minimum) ? undefined : String(minimum),
              )
            }
            label={t('minRating', { rating: minimum })}
          />
        ))}
      </Group>

      <Group label={t('distance')}>
        {[1, 5, 10, 25, 50].map((km) => (
          <Chip
            key={km}
            pressed={current.get('radiusKm') === String(km)}
            onClick={() =>
              set('radiusKm', current.get('radiusKm') === String(km) ? undefined : String(km))
            }
            label={t('withinKm', { km })}
          />
        ))}
      </Group>

      <Group label={t('events')}>
        {EVENT_FORMATS.map((format) => (
          <Chip
            key={format}
            pressed={has('formats', format)}
            onClick={() => toggle('formats', format)}
            label={t(`format.${format}`)}
          />
        ))}
        {TIME_OF_DAY_BANDS.map((band) => (
          <Chip
            key={band}
            pressed={has('timesOfDay', band)}
            onClick={() => toggle('timesOfDay', band)}
            label={t(`timeOfDay.${band}`)}
          />
        ))}
      </Group>

      {/*
        The served half. Empty today and that is the designed state — see the
        header. Rendered from `field`/`kind`/`options` rather than from a
        hard-coded list, so a new attribute needs no deployment.
      */}
      {served.groups.map((group) => (
        <Group key={group.key} label={group.label}>
          {group.filters.map((filter) =>
            filter.kind === 'boolean' ? (
              <Chip
                key={filter.field}
                pressed={hasAttribute(current, filter.field, 'true')}
                onClick={() => navigate(toggleAttribute(current, filter.field, 'true'))}
                label={filter.label}
              />
            ) : (
              filter.options.map((option) => (
                <Chip
                  key={`${filter.field}:${option.key}`}
                  pressed={hasAttribute(current, filter.field, option.key)}
                  onClick={() => navigate(toggleAttribute(current, filter.field, option.key))}
                  label={`${filter.label}: ${option.label}`}
                />
              ))
            ),
          )}
        </Group>
      ))}

      <Group label={t('sort')}>
        {SEARCH_SORTS.map((sort) => (
          <Chip
            key={sort}
            pressed={(current.get('sort') ?? 'relevance') === sort}
            onClick={() => set('sort', sort)}
            label={t(`sortBy.${sort}`)}
          />
        ))}
      </Group>
    </section>
  );
}

/**
 * One labelled set of chips.
 *
 * A `<ul>` inside a `<fieldset>`: the legend names the set and a screen reader
 * announces "list, 5 items", so a reader knows how far the row goes before
 * committing to it. A row of loose buttons reads as five unrelated controls —
 * the argument `FilterBar` in `@jeiger/ui` already makes.
 */
function Group({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{label}</legend>
      <ul className="flex flex-wrap gap-2">{children}</ul>
    </fieldset>
  );
}

/**
 * A filter chip.
 *
 * `aria-pressed` rather than a checkbox, because it is a toggle button that
 * takes effect immediately: a checkbox implies a form somebody submits, and
 * there is none.
 */
function Chip({
  pressed,
  onClick,
  label,
  accessibleName,
}: {
  readonly pressed: boolean;
  readonly onClick: () => void;
  readonly label: string;
  readonly accessibleName?: string;
}): React.JSX.Element {
  return (
    <li>
      <button
        type="button"
        aria-pressed={pressed}
        {...(accessibleName === undefined ? {} : { 'aria-label': accessibleName })}
        onClick={onClick}
        className={cn(
          'rounded-full border px-3 py-1.5 text-sm transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          'motion-reduce:transition-none',
          pressed
            ? 'border-brand bg-brand-soft text-foreground'
            : 'border-border bg-surface text-foreground-muted hover:text-foreground',
        )}
      >
        {label}
      </button>
    </li>
  );
}

/*
 * ---------------------------------------------------------------------------
 * Attribute filters
 * ---------------------------------------------------------------------------
 *
 * Repeated `attr=field:value`, never comma-joined at the parameter level: a
 * terms filter carries its own commas (`attr=parking:street,lot`) and joining
 * would turn one filter into two malformed ones. The API's own `attr` transform
 * makes the same point, and this is the client half of it.
 */

function hasAttribute(params: URLSearchParams, field: string, value: string): boolean {
  return params.getAll('attr').includes(`${field}:${value}`);
}

function toggleAttribute(
  params: URLSearchParams,
  field: string,
  value: string,
): URLSearchParams {
  const entry = `${field}:${value}`;
  const current = params.getAll('attr');
  const next = current.includes(entry)
    ? current.filter((item) => item !== entry)
    : [...current, entry];

  return withSearchParam(params, 'attr', next);
}
