/**
 * In-memory stand-ins for what `modules/feed` reaches outside itself.
 *
 * Every one is a narrow port in production too — `ProductFeedPort` is three
 * methods, `MediaCardsPort` is one, `RedisKeyValue` is three — which is what
 * makes these a few lines rather than a Testcontainers boot. The integration
 * suite covers the SQL and the real Redis; these cover the rules.
 *
 * `FakeConfigStore` is imported from `modules/business/support/fakes.ts` rather
 * than reimplemented: a second one resolving its own defaults would be exactly
 * the drift these fakes exist to prevent.
 */

import type { CardActionProduct, CardActionTotals, MediaView } from '@jeiger/contracts';

import type {
  CardActionQuery,
  FeaturedProductQuery,
  FeaturedProductRow,
  FeedCandidateQuery,
  FeedCandidateRow,
  FeedCardRow,
  ProductFeedPort,
} from '../../../../src/modules/business/products/product-feed.port.js';
import type { MediaCardsPort } from '../../../../src/modules/content/media/media-cards.port.js';
import type { RedisKeyValue, RedisMultiKeyValue } from '../../../../src/infra/redis/redis.types.js';

export const BUSINESS_A = 'a0000000-0000-4000-8000-00000000000a';
export const BUSINESS_B = 'b0000000-0000-4000-8000-00000000000b';
export const BUSINESS_C = 'c0000000-0000-4000-8000-00000000000c';

export function productId(index: number): string {
  return `d0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

export function mediaId(index: number): string {
  return `e0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

/*
 * ---------------------------------------------------------------------------
 * The product feed port
 * ---------------------------------------------------------------------------
 */

/**
 * A `PRODUCT_FEED` backed by an array, with a call log.
 *
 * The log is what lets a test assert the thing the cache exists for: that a
 * second page of the same ordering does **not** ask for candidates again.
 * `withheld` removes an id from `cards` without removing it from `candidates`,
 * which is how the "a product archived between the ordering and the page is
 * dropped" case is written.
 */
export class FakeProductFeed implements ProductFeedPort {
  readonly candidateCalls: FeedCandidateQuery[] = [];
  readonly cardCalls: string[][] = [];
  /** Ids `cards` refuses to return, standing in for a row that stopped qualifying. */
  withheld = new Set<string>();

  /** What `cardActions` answers with. Empty until a test sets it. */
  cardActionRows: CardActionProduct[] = [];

  constructor(
    private rows: FeedCandidateRow[] = [],
    private cardRows: Map<string, FeedCardRow> = new Map(),
    private featuredRows: FeaturedProductRow[] = [],
  ) {}

  setCandidates(rows: FeedCandidateRow[]): void {
    this.rows = rows;
  }

  setCards(cards: Map<string, FeedCardRow>): void {
    this.cardRows = cards;
  }

  async candidates(query: FeedCandidateQuery): Promise<FeedCandidateRow[]> {
    this.candidateCalls.push(query);
    const narrowed =
      query.anchor === null
        ? this.rows
        : this.rows.filter(
            (row) => row.distanceKm === null || row.distanceKm <= (query.anchor?.radiusKm ?? 0),
          );
    return narrowed.slice(0, query.limit);
  }

  /** What `categoriesInUse` answers. Empty until a test sets it. */
  inUseCategoryIds: string[] = [];

  async categoriesInUse(): Promise<string[]> {
    return [...this.inUseCategoryIds];
  }

  async cards(productIds: readonly string[]): Promise<Map<string, FeedCardRow>> {
    this.cardCalls.push([...productIds]);
    const found = new Map<string, FeedCardRow>();
    for (const id of productIds) {
      if (this.withheld.has(id)) continue;
      const row = this.cardRows.get(id);
      if (row !== undefined) found.set(id, row);
    }
    return found;
  }

  async featured(
    query: FeaturedProductQuery,
  ): Promise<{ items: FeaturedProductRow[]; total: number }> {
    const matching =
      query.businessId === undefined
        ? this.featuredRows
        : this.featuredRows.filter((row) => row.businessId === query.businessId);

    return {
      items: matching.slice(query.offset, query.offset + query.limit),
      total: matching.length,
    };
  }

  /**
   * The counters, summed here rather than stubbed.
   *
   * Summing the rows the fake holds is what makes "the totals are the sum of
   * the leaderboard" an assertion a controller test can make at all — a stubbed
   * pair of numbers would let the controller drop a field and still pass.
   */
  async cardActions(
    query: CardActionQuery,
  ): Promise<{ totals: CardActionTotals; items: CardActionProduct[] }> {
    const sorted = this.cardActionRows.toSorted((a, b) => b[query.sortBy] - a[query.sortBy]);

    const totals: CardActionTotals = {
      likes: sum(this.cardActionRows, 'likes'),
      wishlists: sum(this.cardActionRows, 'wishlists'),
      rates: sum(this.cardActionRows, 'rates'),
      gifts: sum(this.cardActionRows, 'gifts'),
      createEvents: sum(this.cardActionRows, 'createEvents'),
      shares: sum(this.cardActionRows, 'shares'),
      visits: sum(this.cardActionRows, 'visits'),
      products: this.cardActionRows.length,
    };

    return { totals, items: sorted.slice(0, query.limit) };
  }
}

function sum(
  rows: readonly CardActionProduct[],
  field: keyof CardActionTotals & keyof CardActionProduct,
): number {
  return rows.reduce((total, row) => total + row[field], 0);
}

/** One leaderboard row with plausible defaults, overridable per test. */
export function cardActionRow(
  index: number,
  overrides: Partial<CardActionProduct> = {},
): CardActionProduct {
  return {
    productId: productId(index),
    name: `Product ${index}`,
    businessId: BUSINESS_A,
    businessName: 'Joe’s Bakery',
    status: 'active',
    featured: false,
    likes: 0,
    wishlists: 0,
    rates: 0,
    gifts: 0,
    createEvents: 0,
    shares: 0,
    visits: 0,
    lastAggregatedAt: '2026-09-11T00:00:00.000Z',
    ...overrides,
  };
}

/** One candidate with the defaults a fresh product has, overridable per test. */
export function candidateRow(
  index: number,
  overrides: Partial<FeedCandidateRow> = {},
): FeedCandidateRow {
  return {
    productId: productId(index),
    businessId: BUSINESS_A,
    featured: false,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    distanceKm: null,
    imageWidth: 2048,
    engagement: 0,
    ...overrides,
  };
}

/** The card row for the same product, so a fixture can build both from one index. */
export function cardRow(index: number, overrides: Partial<FeedCardRow> = {}): FeedCardRow {
  return {
    productId: productId(index),
    productSlug: `product-${index}`,
    name: `Product ${index}`,
    priceMinor: 1_299,
    currency: 'USD',
    stockStatus: 'in_stock',
    featured: false,
    productUrl: null,
    businessId: BUSINESS_A,
    businessName: 'Joe’s Bakery',
    businessSlug: 'joes-bakery',
    businessWebsite: 'https://joes.example',
    imageId: mediaId(index),
    ...overrides,
  };
}

/*
 * ---------------------------------------------------------------------------
 * The media cards port
 * ---------------------------------------------------------------------------
 */

/**
 * A `MEDIA_CARDS` that renders every id it is given, unless told otherwise.
 *
 * `missing` stands in for an item that is not `approved` — which the real port
 * silently omits — so the "a card whose image is pending moderation is dropped"
 * case can be written without a media pipeline.
 */
export class FakeMediaCards implements MediaCardsPort {
  missing = new Set<string>();
  /** Answered with `sensitive: true` and their public URLs still on (TASK-117m). */
  sensitive = new Set<string>();
  readonly calls: string[][] = [];

  async cardsFor(mediaIds: readonly string[]): Promise<Map<string, MediaView>> {
    this.calls.push([...mediaIds]);
    const views = new Map<string, MediaView>();
    for (const id of mediaIds) {
      if (this.missing.has(id)) continue;
      views.set(id, mediaView(id, this.sensitive.has(id) ? { sensitive: true } : {}));
    }
    return views;
  }
}

/** An approved image with two rungs of the ladder, both with public URLs. */
export function mediaView(id: string, overrides: Partial<MediaView> = {}): MediaView {
  return {
    id,
    ownerType: 'product',
    ownerId: productId(1),
    kind: 'image',
    status: 'approved',
    variants: {
      thumb: {
        name: 'thumb',
        key: `public/${id}/thumb.webp`,
        contentType: 'image/webp',
        bytes: 4_096,
        width: 320,
        height: 400,
        url: `https://cdn.example/${id}/thumb.webp`,
      },
      large: {
        name: 'large',
        key: `public/${id}/large.webp`,
        contentType: 'image/webp',
        bytes: 65_536,
        width: 2_048,
        height: 2_560,
        url: `https://cdn.example/${id}/large.webp`,
      },
    },
    caption: null,
    label: null,
    beforeAfter: null,
    position: 0,
    viewCount: 0,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  } as MediaView;
}

/*
 * ---------------------------------------------------------------------------
 * Redis
 * ---------------------------------------------------------------------------
 */

/**
 * A `RedisKeyValue` with `NX` semantics, because the seed depends on them.
 *
 * `set(..., 'NX')` answers `null` when the key exists, exactly as Redis does —
 * a fake that overwrote would let a broken "read back what the winner wrote"
 * pass, which is the one behaviour that keeps a region on one ordering.
 */
export class FakeSeedCache implements RedisKeyValue {
  readonly store = new Map<string, string>();
  failing = false;
  readonly calls: string[] = [];

  async get(key: string): Promise<string | null> {
    this.calls.push(`get ${key}`);
    if (this.failing) throw new Error('redis is down');
    return this.store.get(key) ?? null;
  }

  async set(
    key: string,
    value: string,
    _token: 'EX',
    _seconds: number,
    nx?: 'NX',
  ): Promise<'OK' | null> {
    this.calls.push(`set ${key}${nx === undefined ? '' : ' NX'}`);
    if (this.failing) throw new Error('redis is down');
    if (nx === 'NX' && this.store.has(key)) return null;
    this.store.set(key, value);
    return 'OK';
  }

  async del(key: string): Promise<number> {
    this.calls.push(`del ${key}`);
    if (this.failing) throw new Error('redis is down');
    return this.store.delete(key) ? 1 : 0;
  }
}

/** The `RedisMultiKeyValue` the ordering cache takes. */
export class FakeOrderCacheRedis implements RedisMultiKeyValue {
  readonly store = new Map<string, string>();
  failing = false;
  readonly calls: { op: 'mget' | 'set' | 'del'; keys: string[] }[] = [];

  async mget(...keys: string[]): Promise<(string | null)[]> {
    this.calls.push({ op: 'mget', keys });
    if (this.failing) throw new Error('redis is down');
    return keys.map((key) => this.store.get(key) ?? null);
  }

  async set(key: string, value: string): Promise<'OK'> {
    this.calls.push({ op: 'set', keys: [key] });
    if (this.failing) throw new Error('redis is down');
    this.store.set(key, value);
    return 'OK';
  }

  async del(...keys: string[]): Promise<number> {
    this.calls.push({ op: 'del', keys });
    if (this.failing) throw new Error('redis is down');
    let removed = 0;
    for (const key of keys) if (this.store.delete(key)) removed += 1;
    return removed;
  }
}

/*
 * ---------------------------------------------------------------------------
 * Flags and entitlements
 * ---------------------------------------------------------------------------
 */

/** A `FlagsService` that answers one flag. `masonry_home_v2` is the only one asked. */
export class FakeFlags {
  /** Keys switched off on their own while `on` holds (TASK-193). */
  private readonly off = new Set<string>();

  constructor(private on = true) {}

  setOn(on: boolean): void {
    this.on = on;
  }

  /** Switch one key off, leaving every other key as `on` says. */
  turnOff(key: string): void {
    this.off.add(key);
  }

  async isOn(key?: string): Promise<boolean> {
    return this.on && (key === undefined || !this.off.has(key));
  }
}

/**
 * An `EntitlementResolver` that answers a fixed decision per key, and records
 * whether it was ever asked to consume.
 *
 * The consume flag is the point: `GET /feed/masonry` renders a screen, and a
 * screen that spent a SuperSwipe by rendering would be the bug `canAll` exists
 * to prevent.
 */
export class FakeEntitlements {
  consumed = false;

  constructor(private readonly denied: ReadonlySet<string> = new Set()) {}

  async canAll(
    _context: unknown,
    keys: readonly string[],
  ): Promise<Record<string, { allowed: boolean; reason?: string }>> {
    const decisions: Record<string, { allowed: boolean; reason?: string }> = {};
    for (const key of keys) {
      decisions[key] = this.denied.has(key)
        ? { allowed: false, reason: 'plan' }
        : { allowed: true };
    }
    return decisions;
  }

  async can(): Promise<{ allowed: boolean }> {
    this.consumed = true;
    return { allowed: true };
  }
}
