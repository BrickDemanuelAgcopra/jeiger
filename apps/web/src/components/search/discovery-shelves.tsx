/**
 * `SRCH-4`'s discovery bands — feature map §5 row 6 (P83d · TASK-083d).
 *
 * A **server** component: a shelf is a list of cards with links and no
 * interactivity of its own, and the one control that needs a browser — the
 * "share my location" prompt that fills `near_you` — is its own client island
 * beside it.
 *
 * ## A shelf's name is a promise, and "see all" keeps it
 *
 * A shelf does not paginate (PRD §12 q577): promising a position in an
 * ordering that rotates daily and moves when a reader joins a group is a
 * promise nothing can keep. So "see all" deep-links into `/search` with the
 * filters that come closest to the shelf's pool — a page that already exists
 * and already pages correctly — and the link says which search it is, rather
 * than implying the same list continues.
 *
 * Two shelves have no honest equivalent and get no link: `recommended` is a
 * personal ordering with no filter that reproduces it, and `near_you` needs a
 * point `/search` would have to be given anyway.
 *
 * ## An unavailable shelf is not an empty one
 *
 * `near_you` without a point answers `unavailableReason: 'location_required'`,
 * which is a different statement from "nothing near you" and is rendered
 * differently: an invitation, not a shrug.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import type { DiscoveryShelf, DiscoveryShelfKey } from '@jeiger/contracts';

import { BusinessCard } from '@jeiger/ui';
import type { SearchEntityType } from '@jeiger/contracts';

import { LocationPrompt } from '@/components/search/location-prompt';
import { cardImages } from '@/lib/server/media';
import { resultHref, toBusinessSummary, type SearchResultView } from '@/lib/search-view';

/**
 * Where "see all" goes, per shelf.
 *
 * Each is the closest honest `/search` — the shelf's *pool*, which is what its
 * name promises, expressed as filters. `recommended` and `near_you` are
 * deliberately absent: see the header.
 */
const SEE_ALL: Partial<Record<DiscoveryShelfKey, Route>> = {
  hot_and_new: '/search?sort=newest' as Route,
  popular: '/search?sort=rating' as Route,
  suggested_events: '/search?types=event' as Route,
  suggested_groups: '/search?types=group' as Route,
};

export async function DiscoveryShelves({
  shelves,
  params,
  locale,
}: {
  readonly shelves: readonly DiscoveryShelf[];
  /** The current address bar, so "Use my location" keeps everything else. */
  readonly params: string;
  readonly locale: string;
}): Promise<React.JSX.Element | null> {
  const [t, search] = await Promise.all([
    getTranslations('search.discovery'),
    getTranslations('search'),
  ]);

  /*
   * The same two formatters `SearchResults` builds, so a card on a shelf and a
   * card in a result list are the same card — `toBusinessSummary` is the one
   * place in this app that reads a result's four optional blocks, and a second
   * implementation here would be a second answer to "what does a product card
   * say under its name".
   */
  const formatDistance = (km: number): string =>
    new Intl.NumberFormat(locale, {
      style: 'unit',
      unit: 'kilometer',
      unitDisplay: 'short',
      maximumFractionDigits: 1,
    }).format(km);
  const typeLabel = (type: SearchEntityType): string => search(`filters.type.${type}`);

  const drawn = shelves.filter(
    (shelf) => shelf.items.length > 0 || shelf.unavailableReason !== null,
  );
  if (drawn.length === 0) return null;

  // Every card on every shelf, resolved in one batch through the shared
  // `"use cache"` layer rather than per shelf — the search page's own rule.
  const images = await cardImages(
    drawn.flatMap((shelf) => shelf.items.map((item) => ({ id: item.id, imageIds: item.imageIds }))),
  );

  return (
    <div className="flex flex-col gap-8" data-testid="discovery-shelves">
      {drawn.map((shelf) => (
        <section
          key={shelf.key}
          aria-labelledby={`shelf-${shelf.key}`}
          data-testid={`shelf-${shelf.key}`}
          className="flex flex-col gap-3"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id={`shelf-${shelf.key}`} className="type-h3 text-base">
              {t(`shelf.${shelf.key}`)}
            </h2>
            {SEE_ALL[shelf.key] === undefined ? null : (
              <Link
                href={SEE_ALL[shelf.key] as Route}
                className="text-sm underline underline-offset-4"
              >
                {t(`seeAll.${shelf.key}`)}
              </Link>
            )}
          </div>

          {shelf.unavailableReason === 'location_required' ? (
            <LocationPrompt params={params} />
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {shelf.items.map((item) => {
                const image = images.get(item.id);
                const view: SearchResultView =
                  image === undefined
                    ? item
                    : { ...item, imageUrl: image.url, imageSrcSet: image.srcSet };
                return (
                  <li key={`${item.entityType}:${item.id}`}>
                    <BusinessCard
                      business={toBusinessSummary(view, { formatDistance, typeLabel })}
                      href={resultHref(view)}
                      headingLevel={3}
                      locale={locale}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
