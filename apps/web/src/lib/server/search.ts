import 'server-only';

/**
 * `GET /search` and `GET /search/filters`, as this app consumes them
 * (`SRCH-1`, `SRCH-3`, `SRCH-5`, `BIZ-6`, feature map §5).
 *
 * The mapping from a URL to a query lives in `lib/search-params.ts` and is pure
 * — it runs in the browser too, because the filter panel builds the next URL.
 * This module is the half that needs a network and a token seam.
 *
 * ## The search reads the session; the filter panel does not
 *
 * `GET /search` is `@Public()` and runs signed out — that is `SRCH-1` — but it
 * reads the caller for two things: `SRCH-5`'s sponsored slots and `SRCH-4`'s
 * `interest` ranking term, which asks `ViewerAffinityRegistry` what taxonomy
 * this reader cares about (P83c). So the token goes out when there is one, and
 * the edge headers go either way — a region-scoped `ranking.scales` and a
 * market rule are both judged from nowhere without them (P75, swept by
 * `edge-forwarding.test.ts`).
 *
 * {@link filterPanel} stays anonymous and cacheable: it is derived from the
 * taxonomy and is identical for every visitor.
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
  InterpretedSearchResponseSchema,
  SearchSuggestionsSchema,
  SearchTrendingSchema,
  type InterpretedSearchResponse,
  type SearchFilterPanel,
  type SearchQuery,
  type SearchSuggestions,
  type SearchTrending,
} from '@jeiger/contracts';

import { apiFetch, type ForwardedHeaders } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';
import { queryToSearchParams } from '@/lib/search-params';

export const FILTER_PANEL_CACHE_TAG = 'search-filters';
export const TRENDING_SEARCHES_CACHE_TAG = 'search-trending';

/** An empty page. What every failure resolves to — a search is not worth an error page. */
export const EMPTY_RESULTS: InterpretedSearchResponse = {
  items: [],
  nextCursor: null,
  hasMore: false,
  total: 0,
};

export interface SearchRequest {
  readonly query: SearchQuery;
  /** The raw `attr=field:value` strings, forwarded untouched. */
  readonly attributes?: readonly string[];
  /**
   * `SRCH-2`'s natural-language pass (`?nl=true`).
   *
   * The phrase is read by a model, resolved against the taxonomy and the
   * geography **this deployment carries**, and whatever survived comes back in
   * `interpreted` so a reader can take it back off. Deliberately not part of
   * `SearchQuery`: the query is what the URL says the search *is*, and this is
   * a request to guess at more of it.
   */
  readonly naturalLanguage?: boolean;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Run a search.
 *
 * The query goes out in exactly the flat form the URL carried it in — one
 * vocabulary end to end, so "which filters are applied" has one answer that a
 * visitor can read off the address bar.
 */
export async function search(request: SearchRequest): Promise<InterpretedSearchResponse> {
  const params = queryToSearchParams(request.query, request.attributes ?? []);
  if (request.naturalLanguage === true) params.set('nl', 'true');
  const suffix = params.size === 0 ? '' : `?${params.toString()}`;

  try {
    const payload = await apiFetch<unknown>({
      path: `/search${suffix}`,
      ...(await viewerContext()),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });

    /*
     * Parsed rather than cast — and with `InterpretedSearchResponseSchema`.
     *
     * The base `SearchResponseSchema` is `.strict()`, so the moment `?nl=true`
     * makes the API answer an extra `interpreted` key, parsing with *that*
     * would fail. And the failure here is silent: every search would have come
     * back as an empty page with nothing saying why. The interpreted schema is
     * the same object with `interpreted` added as `.nullish()`, so it parses a
     * plain search unchanged.
     */
    const parsed = InterpretedSearchResponseSchema.safeParse(payload);
    return parsed.success ? parsed.data : EMPTY_RESULTS;
  } catch {
    return EMPTY_RESULTS;
  }
}

/** The session when there is one, and the edge headers always. */
async function viewerContext(): Promise<{
  accessToken?: string;
  forward: ForwardedHeaders;
}> {
  const [token, forward] = await Promise.all([accessToken(), forwardedFromHeaders()]);
  return token === undefined ? { forward } : { accessToken: token, forward };
}

/**
 * `SRCH-2`'s suggestions (`GET /search/suggest`).
 *
 * Popular phrases, categories and names for a prefix. A phrase reaches this
 * list only above `search.suggestions.minSearches` **and** only if the PII
 * scrubber leaves it unchanged — two rules, because no count fixes a phone
 * number two hundred people searched for (PRD §12 q569). The floor counts
 * searches rather than searchers and cannot count searchers, which the API
 * says plainly; this app publishes what it is handed and adds nothing.
 *
 * Not cached: a prefix query has a long tail and the panel already debounces.
 * A failure is an empty list — a suggestion that did not appear is invisible,
 * while an error under a search box is not.
 */
export async function suggest(prefix: string): Promise<SearchSuggestions> {
  const trimmed = prefix.trim();
  if (trimmed.length === 0) return { suggestions: [] };

  try {
    const parsed = SearchSuggestionsSchema.safeParse(
      await apiFetch<unknown>({
        path: `/search/suggest?q=${encodeURIComponent(trimmed)}`,
        forward: await forwardedFromHeaders(),
      }),
    );
    return parsed.success ? parsed.data : { suggestions: [] };
  } catch {
    return { suggestions: [] };
  }
}

/**
 * `SRCH-2`'s trending searches (`GET /search/trending`).
 *
 * Cached for minutes and anonymously: the window is days wide and the answer
 * is identical for everybody in a region, so a per-visitor read would be a
 * round trip for the same list. A `"use cache"` scope cannot read `headers()`,
 * so this is the **global** answer; a market that wants its own trending list
 * is served by moving this read out of the cache, which is a one-line change
 * and a decision nobody has made yet.
 */
export async function trendingSearches(): Promise<SearchTrending | null> {
  'use cache';
  cacheLife('minutes');
  cacheTag(TRENDING_SEARCHES_CACHE_TAG);

  try {
    const parsed = SearchTrendingSchema.safeParse(
      await apiFetch<unknown>({ path: '/search/trending' }),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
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
