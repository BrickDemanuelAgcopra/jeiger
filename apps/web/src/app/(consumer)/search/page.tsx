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

import { AiHighlightSlot } from '@/components/search/ai-highlight-slot';
import { FilterPanel } from '@/components/search/filter-panel';
import { SearchField } from '@/components/search/search-field';
import { SearchResults } from '@/components/search/search-results';
import { searchParamsToQuery } from '@/lib/search-params';
import type { SearchResultView } from '@/lib/search-view';
import { cardImages } from '@/lib/server/media';
import { filterPanel, search, trendingTopics } from '@/lib/server/search';
import { categories } from '@/lib/server/taxonomy';

/**
 * A search page is **not** indexed.
 *
 * Every combination of filters is a distinct URL over the same content, which
 * is the textbook definition of index bloat — and the pages worth indexing are
 * the listings themselves, which carry their own metadata. `follow` stays on so
 * a crawler still reaches those listings through the results.
 */
export const metadata: Metadata = {
  robots: { index: false, follow: true },
};

export default async function SearchPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const resolved = await searchParams;
  const params = toUrlSearchParams(resolved);

  const { query, attributes, ignored } = searchParamsToQuery(params);

  const [t, locale, results, panel, trending, categoryList] = await Promise.all([
    getTranslations('search'),
    getLocale(),
    search({ query, attributes }),
    filterPanel(query.categoryIds?.[0]),
    trendingTopics(),
    categories('business'),
  ]);

  const images = await cardImages(
    results.items.map((item) => ({ id: item.id, imageIds: item.imageIds })),
  );

  const items: readonly SearchResultView[] = results.items.map((item) => {
    const image = images.get(item.id);
    return image === undefined
      ? item
      : { ...item, imageUrl: image.url, imageSrcSet: image.srcSet };
  });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1 className="text-heading-lg">
          {query.q === undefined ? t('title') : t('titleFor', { query: query.q })}
        </h1>
        <SearchField
          initialQuery={query.q ?? ''}
          trending={trending}
          categories={categoryList.map((category) => ({ id: category.id, label: category.name }))}
        />
      </div>

      <AiHighlightSlot query={query} resultCount={results.total} />

      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <div className="lg:sticky lg:top-20 lg:w-64 lg:shrink-0">
          <FilterPanel served={panel} ignored={ignored} />
        </div>

        <div className="min-w-0 flex-1">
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
        </div>
      </div>
    </div>
  );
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
function toUrlSearchParams(
  record: Record<string, string | string[] | undefined>,
): URLSearchParams {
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
