/**
 * `/search` — `SRCH-1`, `SRCH-3`, `SRCH-5`, `BIZ-6`, feature map §5.
 *
 * ## The URL is the query, and this page is its renderer
 *
 * `searchParamsToQuery` parses the address bar into the same `SearchQuery` the
 * API validates, and `queryToSearchParams` puts it back — so a filtered,
 * sorted, map-bounded search is a link somebody can send. That is not a nicety:
 * `SearchQueryDto`'s own header gives it as the reason the API's query is flat,
 * and a page that held its filters in component state would break every one of
 * bookmarking, sharing, the back button and crawling.
 *
 * ## Rendered on the server, complete
 *
 * A search result page is indexable content. The first page of results is in
 * the HTML, with its images resolved; the client component adds the cursor, the
 * map and the correspondence between them.
 *
 * ## Browse is what this page *adds* when nothing has been asked (P83d)
 *
 * With no phrase and no filters, `/search` puts feature map §5 row 6's
 * "Browse" above the results: the discovery shelves and the suggested
 * interests. It is the same page rather than a new route because a shelf's
 * "see all" deep-links **into** `/search` with equivalent filters — a shelf
 * does not paginate (PRD §12 q577) — so browsing and searching are two states
 * of one screen and a second route would have had to link back here anyway.
 *
 * The bands are **added to** the search, never substituted for it. The first
 * version substituted, and an end-to-end run said what that costs: the filter
 * panel and the result count disappear, so somebody who wants to filter
 * without typing has nowhere to begin, and `/search` stops being the page its
 * own spec describes.
 *
 * With no `recommendation.weights` row — the shipped state, the key having no
 * default — a shelf is its pool in a stable daily shuffle seeded by
 * `seedDay`. So two readers of one market see the same order today and a
 * different one tomorrow, and a surface tested against a fresh database sees
 * no ordering change when weights are written **unless it re-reads**.
 *
 * ## Images cost one read each, and that is the gap this page lives with
 *
 * `SearchResultCard` carries `imageIds` and there is no batch media endpoint —
 * `MediaCardsPort.cardsFor` is internal to `apps/api`. `cardImages` resolves
 * them concurrently through a `"use cache"` scope that is anonymous by
 * construction, so a repeated result costs nothing after the first visitor.
 * Recorded in PRD §12 as a batch read worth adding.
 */

import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { DISCOVERY_SHELVES } from '@jeiger/contracts';

import { AiHighlightSlot } from '@/components/search/ai-highlight-slot';
import { DiscoveryShelves } from '@/components/search/discovery-shelves';
import { FilterPanel } from '@/components/search/filter-panel';
import { InterpretationChips } from '@/components/search/interpretation-chips';
import { RelatedQueries } from '@/components/search/related-queries';
import { SearchField } from '@/components/search/search-field';
import { SearchResults } from '@/components/search/search-results';
import { SuggestedInterests } from '@/components/search/suggested-interests';
import { activeFilterCount, searchParamsToQuery } from '@/lib/search-params';
import type { SearchResultView } from '@/lib/search-view';
import { relatedQueries, shelves, suggestedInterests } from '@/lib/server/discovery';
import { cmsPathMetadata } from '@/lib/server/cms-metadata';
import { cardImages } from '@/lib/server/media';
import { filterPanel, search, trendingSearches } from '@/lib/server/search';
import { hasSessionCookie } from '@/lib/server/session';
import { glassPanel } from '@/lib/glass';

/**
 * A search page is **not** indexed.
 *
 * Every combination of filters is a distinct URL over the same content, which
 * is the textbook definition of index bloat — and the pages worth indexing are
 * the listings themselves, which carry their own metadata. `follow` stays on so
 * a crawler still reaches those listings through the results.
 *
 * P90b: the title, description and share card are the CMS's SEO entry for
 * `/search` when an editor wrote one — and `robots` is set **after** it, so no
 * entry can make this page indexable.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { ...(await cmsPathMetadata('/search')), robots: { index: false, follow: true } };
}

export default async function SearchPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const resolved = await searchParams;
  const params = toUrlSearchParams(resolved);

  const { query, attributes, ignored } = searchParamsToQuery(params);

  /*
   * `nl` is read off the URL and is deliberately not part of `SearchQuery`:
   * the query is what the URL says the search *is*, and this is a request to
   * guess at more of it. `searchParamsToQuery` therefore ignores it, and a
   * hand-edited `?nl=banana` is simply off.
   */
  const naturalLanguage = params.get('nl') === 'true';

  // Browse, rather than search: nothing typed and nothing filtered.
  const browsing = query.q === undefined && activeFilterCount(params) === 0;
  const point = pointOf(params);

  const [t, locale, signedIn, results, panel, trending, bands, interests, related] =
    await Promise.all([
      getTranslations('search'),
      getLocale(),
      hasSessionCookie(),
      search({ query, attributes, naturalLanguage }),
      filterPanel(query.categoryIds?.[0]),
      trendingSearches(),
      browsing
        ? shelves({ shelves: DISCOVERY_SHELVES, ...(point === undefined ? {} : { point }) })
        : Promise.resolve({ shelves: [], seedDay: '' }),
      browsing ? suggestedInterests() : Promise.resolve([]),
      // Only worth asking once there is a phrase: the relation is between two
      // phrases' result sets, and an empty phrase has none.
      query.q === undefined ? Promise.resolve([]) : relatedQueries(query.q),
    ]);

  const images = await cardImages(
    results.items.map((item) => ({ id: item.id, imageIds: item.imageIds })),
  );

  const items: readonly SearchResultView[] = results.items.map((item) => {
    const image = images.get(item.id);
    return image === undefined ? item : { ...item, imageUrl: image.url, imageSrcSet: image.srcSet };
  });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1 className="type-h1">
          {query.q === undefined ? t('title') : t('titleFor', { query: query.q })}
        </h1>
        <SearchField
          initialQuery={query.q ?? ''}
          trending={(trending?.terms ?? []).map((term) => term.text)}
          signedIn={signedIn}
          naturalLanguage={naturalLanguage}
        />
      </div>

      {results.interpreted === undefined || results.interpreted === null ? null : (
        <InterpretationChips interpreted={results.interpreted} params={params.toString()} />
      )}

      {browsing ? (
        <div className="flex flex-col gap-8">
          <SuggestedInterests interests={interests} />
          <DiscoveryShelves shelves={bands.shelves} params={params.toString()} locale={locale} />
        </div>
      ) : null}

      <AiHighlightSlot query={query} resultCount={results.total} />

      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <div className={glassPanel('lg:sticky lg:top-20 lg:w-64 lg:shrink-0 p-4')}>
          <FilterPanel served={panel} ignored={ignored} />
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-8">
          <SearchResults
            query={query}
            attributes={attributes}
            initialItems={items}
            initialCursor={results.nextCursor}
            initialHasMore={results.hasMore}
            total={results.total}
            {...(query.bounds === undefined ? {} : { initialBounds: query.bounds })}
            locale={locale}
          />

          <RelatedQueries related={related} />
        </div>
      </div>
    </div>
  );
}

/**
 * The reader's point, when `LocationPrompt` has written one into the URL.
 *
 * Both or neither: a lone `lat` is half a point and the API forms one only
 * when it has both, so reading it the same way here keeps "what the URL says"
 * and "what was asked" the same thing.
 */
function pointOf(params: URLSearchParams): { lat: number; lon: number } | undefined {
  const rawLat = params.get('lat');
  const rawLon = params.get('lon');

  /*
   * Both **present**, and that is not the same as both finite.
   *
   * `Number(null)` is `0`, so a first version of this read `(0, 0)` off a URL
   * carrying no point at all and sent it: every reader was placed on Null
   * Island, `near_you` stopped reporting `location_required`, and the band
   * came back empty with no prompt and nothing in any log. Found by rendering
   * the page and looking for the band.
   */
  if (rawLat === null || rawLon === null) return undefined;

  const lat = Number(rawLat);
  const lon = Number(rawLon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  return { lat, lon };
}

/**
 * Next's `searchParams` → a real `URLSearchParams`.
 *
 * Next hands over a record whose values are `string | string[]`, collapsing the
 * repeated-parameter distinction that `attr=` and every list filter depend on.
 * Rebuilding a `URLSearchParams` restores it, and means `lib/search-params.ts`
 * — which also runs in the browser, against the real thing — has one input
 * shape rather than two.
 */
function toUrlSearchParams(record: Record<string, string | string[] | undefined>): URLSearchParams {
  const params = new URLSearchParams();

  for (const [name, value] of Object.entries(record)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const entry of value) params.append(name, entry);
    } else {
      params.append(name, value);
    }
  }

  return params;
}
