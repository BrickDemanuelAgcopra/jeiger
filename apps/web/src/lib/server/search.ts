import 'server-only';

/**
 * `GET /search` and `GET /search/filters`, as this app consumes them
 * (`SRCH-1`, `SRCH-3`, `SRCH-5`, `BIZ-6`, feature map §5).
 *
 * The mapping from a URL to a query lives in `lib/search-params.ts` and is pure
 * — it runs in the browser too, because the filter panel builds the next URL.
 * This module is the half that needs a network and a token seam.
 *
 * ## The search is anonymous, and stays that way
 *
 * Both routes are `@Public()` and nothing on them reads `request.user`;
 * `SRCH-4`'s personalised ranking is P83's. So no access token is sent, which
 * is what makes {@link filterPanel} cacheable — it is derived from the taxonomy
 * and is identical for every visitor.
 *
 * The *results* are not cached, and the reason is `SRCH-5` rather than
 * personalisation: sponsored slots are pinned to the first page and their
 * scheduling is effective-dated, so a cached first page would keep serving a
 * placement after it expired. A cursor page is not cached either, for the
 * reason `SearchResponseSchema` gives — the cursor encodes a position in one
 * result set.
 */

import { cacheLife, cacheTag } from 'next/cache';
import {
  SearchResponseSchema,
  type SearchFilterPanel,
  type SearchQuery,
  type SearchResponse,
} from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { queryToSearchParams } from '@/lib/search-params';

export const FILTER_PANEL_CACHE_TAG = 'search-filters';

/** An empty page. What every failure resolves to — a search is not worth an error page. */
export const EMPTY_RESULTS: SearchResponse = {
  items: [],
  nextCursor: null,
  hasMore: false,
  total: 0,
};

export interface SearchRequest {
  readonly query: SearchQuery;
  /** The raw `attr=field:value` strings, forwarded untouched. */
  readonly attributes?: readonly string[];
  readonly signal?: AbortSignal | undefined;
}

/**
 * Run a search.
 *
 * The query goes out in exactly the flat form the URL carried it in — one
 * vocabulary end to end, so "which filters are applied" has one answer that a
 * visitor can read off the address bar.
 */
export async function search(request: SearchRequest): Promise<SearchResponse> {
  const params = queryToSearchParams(request.query, request.attributes ?? []);
  const suffix = params.size === 0 ? '' : `?${params.toString()}`;

  try {
    const payload = await apiFetch<unknown>({
      path: `/search${suffix}`,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });

    // Parsed rather than cast: the result list renders `business.openState` and
    // `product.priceMinor` without a second look, and a shape change has to
    // fail here rather than as a blank card.
    const parsed = SearchResponseSchema.safeParse(payload);
    return parsed.success ? parsed.data : EMPTY_RESULTS;
  } catch {
    return EMPTY_RESULTS;
  }
}

/**
 * The filter panel, derived from the taxonomy.
 *
 * Served rather than compiled into this app, which is the whole point of
 * `filter_mapping_json`: an administrator catalogues an attribute and it becomes
 * a filter, with no deployment. `TAX-3` seeds none, so this answers an empty
 * group list today and the panel renders only the filters that come from
 * `businesses` columns — open now, price, rating, distance, venue-capable.
 *
 * `hours`, like `cachedOauthProviders`: a new filter appearing within the hour
 * is not a security boundary, and an administrator who wants it sooner has
 * `updateTag`.
 */
export async function filterPanel(categoryId?: string): Promise<SearchFilterPanel> {
  'use cache';
  cacheLife('hours');
  cacheTag(FILTER_PANEL_CACHE_TAG);

  const suffix = categoryId === undefined ? '' : `?categoryId=${encodeURIComponent(categoryId)}`;

  try {
    return await apiFetch<SearchFilterPanel>({ path: `/search/filters${suffix}` });
  } catch {
    return { groups: [] };
  }
}

/** `SRCH-2`'s trending topics, which is the suggestion source that exists today. */
export async function trendingTopics(): Promise<readonly { id: string; name: string }[]> {
  'use cache';
  cacheLife('minutes');
  cacheTag('trending-topics');

  try {
    const topics = await apiFetch<{ id: string; name: string }[]>({
      path: '/taxonomy/topics/trending',
    });
    return topics.slice(0, 8);
  } catch {
    return [];
  }
}
