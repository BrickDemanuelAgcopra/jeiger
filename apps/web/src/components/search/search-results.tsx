'use client';

/**
 * The result list, the map, and the link between them (`SRCH-1`, `SRCH-5`,
 * `BIZ-6`, feature map §5).
 *
 * ## The first page is server-rendered and arrives as a prop
 *
 * A search result page is a link — it is bookmarked, shared and crawled — so it
 * has to be complete in the HTML. What this component adds is what genuinely
 * needs the browser: the cursor, the intersection observer, and the hover/focus
 * correspondence between a row and its pin.
 *
 * ## Map and list are two views of the same results, and neither is primary
 *
 * Every result is in the list, including the ones with no coordinates — a
 * product or a person has none, and a map-first layout would simply lose them.
 * The map shows what it can show. Hovering or focusing either side highlights
 * the other, which is the whole benefit of having both.
 *
 * ## Sponsored results are labelled and never reordered here
 *
 * `SRCH-5` is "sponsored/featured results with clear labeling". The pinning is
 * the API's — sponsored slots are fixed to the first page, which is also why
 * the cursor exists — and this component neither hoists nor sinks anything. The
 * label is `BusinessCard`'s, from `sponsored: true` on the card.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { BusinessCard, Button, Skeleton, cn } from '@jeiger/ui';
import {
  trackingPhoneHref,
  type MapBounds,
  type SearchEntityType,
  type SearchQuery,
} from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { reportAdClick } from '@/lib/client/ad-click';
import { queryToSearchParams } from '@/lib/search-params';
import { mappable, resultHref, toBusinessSummary, type SearchResultView } from '@/lib/search-view';
import { SearchMap } from '@/components/search/search-map';

export interface SearchResultsProps {
  readonly query: SearchQuery;
  readonly attributes: readonly string[];
  readonly initialItems: readonly SearchResultView[];
  readonly initialCursor: string | null;
  readonly initialHasMore: boolean;
  readonly total: number;
  /** The viewport the URL asked for, so a shared map link opens where it was. */
  readonly initialBounds?: MapBounds | undefined;
  /** The locale, for distance formatting. */
  readonly locale: string;
}

const SKELETON_COUNT = 4;
const PREFETCH_MARGIN = '600px';

export function SearchResults({
  query,
  attributes,
  initialItems,
  initialCursor,
  initialHasMore,
  total,
  initialBounds,
  locale,
}: SearchResultsProps): React.JSX.Element {
  const t = useTranslations('search');
  const router = useRouter();
  const pathname = usePathname();

  /*
   * The server's page and the client's are kept apart, and that is what makes
   * a new search cheap to reconcile.
   *
   * `initialItems` is whatever the server just rendered; `appended` is what the
   * scroller has fetched since. The list is their concatenation, so a new search
   * needs only to empty `appended` — no copying, and no effect that would paint
   * the previous results once before replacing them.
   *
   * The reset is adjusted during render, which is React's documented way to
   * reset state when a prop changes.
   */
  const [appended, setAppended] = useState<readonly SearchResultView[]>([]);
  const [cursor, setCursor] = useState<string | null>(initialCursor);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [activeId, setActiveId] = useState<string | undefined>(undefined);

  const sentinel = useRef<HTMLDivElement>(null);
  /* See `MasonryFeed`: the observer fires twice on a fast scroll. */
  const inFlight = useRef(false);

  // The cursor identifies the server page; the count and the first id catch the
  // last page, whose cursor is null for every search.
  const pageKey = `${initialCursor ?? ''}|${initialItems.length}|${initialItems[0]?.id ?? ''}`;
  const [lastPageKey, setLastPageKey] = useState(pageKey);

  if (lastPageKey !== pageKey) {
    setLastPageKey(pageKey);
    setAppended([]);
    setCursor(initialCursor);
    setHasMore(initialHasMore);
    setFailed(false);
  }

  const items = appended.length === 0 ? initialItems : [...initialItems, ...appended];

  const loadMore = useCallback(async (): Promise<void> => {
    if (inFlight.current || !hasMore || cursor === null) return;

    inFlight.current = true;
    setLoading(true);

    try {
      const params = queryToSearchParams({ ...query, cursor }, attributes);
      const response = await fetch(`/api/search?${params.toString()}`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error('search');

      const page = (await response.json()) as {
        items?: SearchResultView[];
        nextCursor?: string | null;
        hasMore?: boolean;
      };

      setAppended((current) => [...current, ...(page.items ?? [])]);
      setCursor(page.nextCursor ?? null);
      setHasMore(page.hasMore === true && (page.nextCursor ?? null) !== null);
    } catch {
      setHasMore(false);
      setFailed(true);
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [attributes, cursor, hasMore, query]);

  useEffect(() => {
    const node = sentinel.current;
    if (node === null || !hasMore) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: PREFETCH_MARGIN },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loadMore]);

  /** "Search this area" — a new URL, so the result is a shareable link. */
  const searchArea = useCallback(
    (bounds: MapBounds) => {
      /*
       * `near` and `bounds` are mutually exclusive — `SearchQuerySchema`
       * refuses both — so panning the map *replaces* a near-me search rather
       * than narrowing it. Dropping `cursor` too: it encodes a position in the
       * previous result set.
       */
      const { near: _near, cursor: _cursor, ...rest } = query;
      const params = queryToSearchParams({ ...rest, bounds }, attributes);
      router.push(`${pathname}?${params.toString()}`);
    },
    [attributes, pathname, query, router],
  );

  const formatDistance = useCallback(
    (km: number) =>
      new Intl.NumberFormat(locale, {
        style: 'unit',
        unit: 'kilometer',
        unitDisplay: 'short',
        maximumFractionDigits: 1,
      }).format(km),
    [locale],
  );

  const typeLabel = useCallback((type: SearchEntityType) => t(`filters.type.${type}`), [t]);
  const tAds = useTranslations('ads.slot');
  const coBrandLabel = useCallback((name: string) => tAds('coBrand', { name }), [tAds]);

  const pins = mappable(items).map((result) => ({
    id: result.id,
    name: result.name,
    // `mappable` has already guaranteed this, and TypeScript cannot see that
    // through a filter — so it is asserted once, here, rather than per pin.
    coordinates: result.coordinates as { latitude: number; longitude: number },
    sponsored: result.sponsored,
  }));

  return (
    <div className="flex flex-col gap-6 lg:flex-row-reverse lg:items-start">
      {pins.length === 0 ? null : (
        <SearchMap
          className="lg:sticky lg:top-20 lg:w-1/2"
          pins={pins}
          initialBounds={initialBounds}
          onSearchArea={searchArea}
          activeId={activeId}
          onActiveChange={setActiveId}
          onSelect={(id) => {
            const result = items.find((item) => item.id === id);
            if (result === undefined) return;
            reportAdClick(result.ad?.impressionId);
            router.push(resultHref(result, 'map'));
          }}
        />
      )}

      <div className={cn('flex flex-col gap-3', pins.length === 0 ? 'w-full' : 'lg:w-1/2')}>
        <p className="text-sm text-foreground-muted" aria-live="polite">
          {/* `total` is OpenSearch's tracked hit count and is approximate above
              ten thousand — `SearchResponseSchema` says so, which is why the
              copy says "about" rather than printing it as exact. */}
          {t('resultCount', { count: total })}
        </p>

        {items.length === 0 ? (
          <p className={glassPanel('p-8 text-center text-sm text-foreground-muted')}>
            {t('noResults')}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {items.map((result) => (
              <li
                key={`${result.entityType}:${result.id}`}
                onPointerEnter={() => setActiveId(result.id)}
                onPointerLeave={() => setActiveId(undefined)}
                // The row highlights when its pin is focused. Not a focus
                // handler on the row itself: the row's only focusable thing is
                // the card's stretched link, and `focus-within` catches it
                // without a second listener.
                className={cn(
                  'rounded-lg transition-shadow motion-reduce:transition-none',
                  activeId === result.id && 'ring-2 ring-ring',
                )}
              >
                <BusinessCard
                  business={toBusinessSummary(result, { formatDistance, typeLabel, coBrandLabel })}
                  href={resultHref(result)}
                  // q987 · an enterprise unit's call-tracking number, above the
                  // card's stretched link so it is its own target.
                  {...(result.ad?.trackingPhone === undefined
                    ? {}
                    : {
                        actions: (
                          <a
                            href={trackingPhoneHref(result.ad.trackingPhone)}
                            aria-label={tAds('callNamed', { name: result.name })}
                            className="text-sm font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            data-testid={`search-result-call-${result.slug}`}
                          >
                            {tAds('call')}
                          </a>
                        ),
                      })}
                  // TASK-094a · an auction-placed result reports its click
                  // (`ADS-1`); the link still navigates on its own.
                  {...(result.ad === undefined
                    ? {}
                    : { onSelect: () => reportAdClick(result.ad?.impressionId) })}
                  headingLevel={3}
                  locale={locale}
                />
              </li>
            ))}
          </ul>
        )}

        {loading
          ? Array.from({ length: SKELETON_COUNT }, (_, index) => (
              <Skeleton
                key={`skeleton-${index}`}
                aria-hidden="true"
                className="h-20 w-full rounded-lg"
              />
            ))
          : null}

        {failed ? (
          <p role="alert" className="text-sm text-danger">
            {t('loadFailed')}
          </p>
        ) : null}

        {hasMore ? (
          <>
            <div ref={sentinel} aria-hidden="true" className="h-px w-full" />
            <Button
              type="button"
              variant="secondary"
              className="self-center"
              loading={loading}
              onClick={() => void loadMore()}
            >
              {loading ? t('loading') : t('loadMore')}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}
