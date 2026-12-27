/**
 * What the product screen shows under a product (owner, 2026-12-26, TASK-304):
 * more from the same business, then an endless "More to explore".
 *
 * "Related" is the masonry feed narrowed to the product's own category, and the
 * whole feed once that runs out — so the grid never ends at three cards, and
 * the ranking, the region and the sponsored rules stay the server's. No new
 * endpoint: both reads are the ones Home already makes.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FeedProduct, MasonryCard, MasonryColumnLadder } from '@jeiger/contracts';

import { productSearch } from './api/discovery';
import { FEED_DISABLED, masonryPage } from './api/feed';
import { productPhotos } from './product-photos';

/** Cards in the "More from …" row. */
const FROM_BUSINESS = 8;
/** New cards one call tries to come back with: about a screen and a half. */
const ENOUGH_CARDS = 8;
/** Pages it may read to find them. */
const MAX_PAGES_PER_LOAD = 3;

export interface RelatedCards {
  readonly cards: readonly MasonryCard[];
  readonly ladder: MasonryColumnLadder | null;
  readonly loading: boolean;
  readonly loadMore: () => void;
}

interface Reading {
  readonly businessId: string | null;
  /** Where the next page comes from; `null` when there is nothing left. */
  source: Source | null;
  readonly seen: Set<string>;
  busy: boolean;
}

interface Source {
  readonly categoryId: string | null;
  readonly cursor: string | undefined;
}

/** `product` is null until the screen has read it; the first page waits for it. */
export function useRelatedCards(
  product: {
    readonly id: string;
    readonly businessId: string;
    readonly categoryId: string | null;
  } | null,
): RelatedCards {
  const productId = product?.id ?? null;
  const businessId = product?.businessId ?? null;
  const categoryId = product?.categoryId ?? null;
  const [cards, setCards] = useState<readonly MasonryCard[]>([]);
  const [ladder, setLadder] = useState<MasonryColumnLadder | null>(null);
  const [loading, setLoading] = useState(true);
  /** This product's own reading: a new product starts a new one, and the old one's answers drop. */
  const reading = useRef<Reading | null>(null);

  const loadMore = useCallback(() => {
    const now = reading.current;
    if (now === null || now.busy || now.source === null) return;
    now.busy = true;
    const run = async (): Promise<void> => {
      const fresh: MasonryCard[] = [];
      for (let page = 0; page < MAX_PAGES_PER_LOAD && fresh.length < ENOUGH_CARDS; page += 1) {
        const from: Source | null = now.source;
        if (from === null) break;
        // oxlint-disable-next-line no-await-in-loop -- each page's cursor is the last one's answer
        const answer = await masonryPage({
          ...(from.cursor === undefined ? {} : { cursor: from.cursor }),
          ...(from.categoryId === null ? {} : { categoryId: from.categoryId }),
        });
        if (reading.current !== now) return;
        if (answer === FEED_DISABLED) {
          now.source = null;
          break;
        }
        setLadder(answer.columns);
        for (const card of answer.items) {
          // The business's own products are in the row above this grid.
          if (now.seen.has(card.productId) || card.businessId === now.businessId) continue;
          now.seen.add(card.productId);
          fresh.push(card);
        }
        now.source = nextSource(from, answer.hasMore ? answer.nextCursor : null);
      }
      if (fresh.length > 0) setCards((current) => [...current, ...fresh]);
    };
    void run()
      .catch(() => {
        // The product stands without its related cards; no retry on every scroll.
        now.source = null;
      })
      .finally(() => {
        now.busy = false;
        if (reading.current === now) setLoading(false);
      });
  }, []);

  useEffect(() => {
    if (productId === null) return undefined;
    reading.current = {
      businessId,
      source: { categoryId, cursor: undefined },
      seen: new Set([productId]),
      busy: false,
    };
    // oxlint-disable-next-line react/set-state-in-effect -- a new product's grid starts empty
    setCards([]);
    loadMore();
    return () => {
      reading.current = null;
    };
  }, [businessId, categoryId, loadMore, productId]);

  return { cards, ladder, loading, loadMore };
}

/** The next page of this source, else the whole feed after the category, else nothing. */
function nextSource(from: Source, nextCursor: string | null): Source | null {
  if (nextCursor !== null) return { categoryId: from.categoryId, cursor: nextCursor };
  return from.categoryId === null ? null : { categoryId: null, cursor: undefined };
}

/** The business's other live products, with their photos; none when it cannot be read. */
export function useMoreFromBusiness(
  businessId: string | null,
  productId: string | null,
  pixels: number,
): readonly FeedProduct[] {
  const [products, setProducts] = useState<readonly FeedProduct[]>([]);

  useEffect(() => {
    if (businessId === null || productId === null) return undefined;
    let live = true;
    const read = async (): Promise<void> => {
      const page = await productSearch({ businessId, limit: FROM_BUSINESS + 1 });
      const others = page.items.filter((item) => item.id !== productId).slice(0, FROM_BUSINESS);
      const photos = await productPhotos(
        others.flatMap((item) => (item.imageId === null ? [] : [item.imageId])),
        pixels,
      );
      if (!live) return;
      setProducts(
        others.map((item) => {
          const photo = photos.find((entry) => entry.id === item.imageId && !entry.sensitive);
          const card = {
            id: item.id,
            name: item.name,
            business: item.businessName,
            priceMinor: item.priceMinor ?? 0,
            currency: item.currency,
          };
          return photo === undefined ? card : Object.assign(card, { imageUrl: photo.url });
        }),
      );
    };
    void read().catch(() => undefined);
    return () => {
      live = false;
    };
  }, [businessId, productId, pixels]);

  return products;
}

export interface RelatedBusiness {
  readonly slug: string;
  readonly name: string;
  readonly imageUrl: string | undefined;
}

/** The businesses behind the related cards, each once, in the feed's order. */
export function relatedBusinesses(
  cards: readonly MasonryCard[],
  ownId: string,
  limit = 10,
): readonly RelatedBusiness[] {
  const found = new Map<string, RelatedBusiness>();
  for (const card of cards) {
    if (card.businessId === ownId || found.has(card.businessId)) continue;
    if (found.size === limit) break;
    found.set(card.businessId, {
      slug: card.businessSlug,
      name: card.businessName,
      imageUrl: card.image.variants[0]?.url,
    });
  }
  return [...found.values()];
}
