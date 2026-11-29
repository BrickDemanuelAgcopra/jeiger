/**
 * The masonry, assembled (`HOME-1`, `HOME-2`, `HOME-3`, `HOME-7`; PDD §7).
 *
 * `packages/contracts/test/feed.test.ts` proves the three *rules* — the
 * formula, the shuffle, the arrangement — about the functions. This proves the
 * five decisions the service makes around them, which is where a feed that is
 * correct in the small still goes wrong:
 *
 *  - the ordering is built **once** and paged from, so a second page costs no
 *    ranking and continues the first exactly;
 *  - a cursor names its own seed, so a rotation does not reshuffle a reader
 *    mid-scroll — and a cursor whose position moved restarts rather than
 *    serving a page from a different sequence;
 *  - eligibility is re-checked at hydration, so an archived product leaves the
 *    feed within a request rather than within a cache window;
 *  - the anchor that keys the cache is the anchor that produced the ordering;
 *  - `can()` is asked once per page and **never** consumes.
 *
 * Plus the flag, which gates the whole thing.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MasonryCursorSchema, MasonryPageSchema, decodeCursor } from '@jeiger/contracts';

import { FeedOrderCache } from '../../../src/modules/feed/feed-order.cache.js';
import { FeedRulesService } from '../../../src/modules/feed/feed-rules.service.js';
import { FeedSectionRegistry } from '../../../src/modules/feed/feed-section.registry.js';
import { MasonrySeedService } from '../../../src/modules/feed/masonry-seed.service.js';
import {
  FeedDisabledError,
  MasonryService,
  positionAfter,
  utcDay,
} from '../../../src/modules/feed/masonry.service.js';
import type {
  ServedAdUnit,
  SponsoredUnitsPort,
  SponsoredUnitsRequest,
} from '../../../src/modules/ads/serving/sponsored-units.port.js';
import type { PayoutAccountsPort } from '../../../src/modules/commerce/connect/payout-accounts.port.js';
import { fakeConfig } from '../business/support/fakes.js';
import {
  BUSINESS_A,
  BUSINESS_B,
  BUSINESS_C,
  FakeEntitlements,
  FakeFlags,
  FakeMediaCards,
  FakeOrderCacheRedis,
  FakeProductFeed,
  FakeSeedCache,
  candidateRow,
  cardRow,
  productId,
} from './support/feed-fakes.js';

const NOW = new Date('2026-09-10T12:00:00.000Z');
const GEO = { country: 'US', latitude: 40.712_8, longitude: -74.006 };

interface Harness {
  readonly service: MasonryService;
  readonly products: FakeProductFeed;
  readonly media: FakeMediaCards;
  readonly flags: FakeFlags;
  readonly entitlements: FakeEntitlements;
  readonly seedCache: FakeSeedCache;
  readonly orderRedis: FakeOrderCacheRedis;
}

/**
 * Sixty products across three businesses, a third of them featured.
 *
 * Three businesses rather than one because the adjacency rule needs somewhere
 * to put the alternatives, and twenty featured at 1-in-6 fits in sixty
 * positions with room to spare — the over-supplied case is
 * `packages/contracts/test/feed.test.ts`'s.
 */
function pool(count = 60): {
  candidates: ReturnType<typeof candidateRow>[];
  cards: Map<string, ReturnType<typeof cardRow>>;
} {
  const businesses = [BUSINESS_A, BUSINESS_B, BUSINESS_C];
  const candidates = Array.from({ length: count }, (_unused, index) =>
    candidateRow(index, {
      businessId: businesses[index % businesses.length] ?? BUSINESS_A,
      featured: index % 3 === 0,
    }),
  );
  const cards = new Map(
    candidates.map((candidate, index) => [
      candidate.productId,
      cardRow(index, { businessId: candidate.businessId, featured: candidate.featured }),
    ]),
  );
  return { candidates, cards };
}

function harness(
  overrides: {
    config?: Record<string, unknown>;
    deniedKeys?: string[];
    ads?: SponsoredUnitsPort;
    payouts?: PayoutAccountsPort;
    categories?: { list(filter: { parentId?: string | null }): Promise<{ id: string }[]> };
  } = {},
): Harness {
  const config = fakeConfig(overrides.config ?? {});
  const products = new FakeProductFeed();
  const media = new FakeMediaCards();
  const flags = new FakeFlags();
  const entitlements = new FakeEntitlements(new Set(overrides.deniedKeys ?? []));
  const seedCache = new FakeSeedCache();
  const orderRedis = new FakeOrderCacheRedis();

  const service = new MasonryService(
    products,
    media,
    flags as never,
    new FeedRulesService(config),
    new MasonrySeedService(seedCache, config),
    new FeedOrderCache(orderRedis),
    new FeedSectionRegistry(),
    entitlements as never,
    config,
    overrides.ads,
    overrides.payouts,
    overrides.categories as never,
  );

  return { service, products, media, flags, entitlements, seedCache, orderRedis };
}

/** A payout port whose only payable business is `payable`, counting its reads. */
const payoutsWith = (payable: readonly string[]) => {
  const asked: string[][] = [];
  const port: PayoutAccountsPort = {
    payableAccount: async () => null,
    payableOwners: async (_type, ids) => {
      asked.push([...ids]);
      return new Set(ids.filter((id) => payable.includes(id)));
    },
  };
  return { port, asked };
};

function request(overrides: Record<string, unknown> = {}): Parameters<MasonryService['page']>[0] {
  return {
    principal: null,
    geo: GEO,
    flagContext: {},
    entitlementContext: {},
    now: NOW,
    ...overrides,
  } as Parameters<MasonryService['page']>[0];
}

describe('MasonryService', () => {
  let subject: Harness;

  beforeEach(() => {
    subject = harness();
    const { candidates, cards } = pool();
    subject.products.setCandidates(candidates);
    subject.products.setCards(cards);
  });

  /* ------------------------------------------------------------------ flag */

  describe('masonry_home_v2', () => {
    it('refuses the whole feed when the flag is off, before resolving anything', () => {
      subject.flags.setOn(false);

      return expect(subject.service.page(request())).rejects.toThrow(FeedDisabledError);
    });

    it('asks for no candidates and mints no seed when it is off', async () => {
      // The flag is step 0 for a reason: a build where the v2 feed is off
      // should cost a Redis MGET and nothing more.
      subject.flags.setOn(false);
      await subject.service.page(request()).catch(() => undefined);

      expect(subject.products.candidateCalls).toHaveLength(0);
      expect(subject.seedCache.calls).toHaveLength(0);
    });
  });

  /* ---------------------------------------------------------------- paging */

  describe('pagination', () => {
    it('returns the configured page size and a cursor', async () => {
      const page = await subject.service.page(request());

      // `feed.page_size` defaults to `DEFAULT_PAGE_SIZE`.
      expect(page.items).toHaveLength(20);
      expect(page.hasMore).toBe(true);
      expect(page.nextCursor).not.toBeNull();
    });

    it('continues exactly, with no gap and no repeat', async () => {
      const first = await subject.service.page(request());
      const second = await subject.service.page(request({ cursor: first.nextCursor ?? undefined }));
      const third = await subject.service.page(request({ cursor: second.nextCursor ?? undefined }));

      const walked = [...first.items, ...second.items, ...third.items].map((c) => c.productId);
      expect(walked).toHaveLength(60);
      expect(new Set(walked).size).toBe(60);
      expect(third.hasMore).toBe(false);
      expect(third.nextCursor).toBeNull();
    });

    it('ranks once, then pages from the cached ordering', async () => {
      // The whole reason the ordering is cached: a scroll is one rank, not one
      // per page. If this ever fails, the feed is ranking `feed.max_ranked_items`
      // products on every request of every scroll.
      const first = await subject.service.page(request());
      await subject.service.page(request({ cursor: first.nextCursor ?? undefined }));
      await subject.service.page(request({ cursor: first.nextCursor ?? undefined }));

      expect(subject.products.candidateCalls).toHaveLength(1);
      expect(subject.products.cardCalls).toHaveLength(3);
    });

    it('issues a cursor carrying exactly PDD §7’s three fields', async () => {
      const page = await subject.service.page(request());
      const cursor = decodeCursor(MasonryCursorSchema, page.nextCursor);

      expect(cursor).not.toBeNull();
      expect(Object.keys(cursor ?? {}).toSorted()).toEqual(['lastProductId', 'lastScore', 'seed']);
    });

    it('reads a tampered cursor as the first page rather than failing', async () => {
      const page = await subject.service.page(request({ cursor: 'not-a-cursor' }));
      const fresh = await subject.service.page(request());

      expect(page.items.map((card) => card.productId)).toEqual(
        fresh.items.map((card) => card.productId),
      );
    });

    it('caps a client’s limit rather than letting it name the whole ordering', async () => {
      const page = await subject.service.page(request({ limit: 100 }));

      // `feed.page_size` × 5. A masonry card is images, and a hundred is a
      // hundred URLs to mint.
      expect(page.items.length).toBeLessThanOrEqual(60);
      expect(page.items.length).toBeLessThanOrEqual(20 * 5);
    });
  });

  /* ----------------------------------------------------------- determinism */

  describe('determinism', () => {
    it('serves the same order to two identical requests', async () => {
      const first = await subject.service.page(request());
      const second = await subject.service.page(request());

      expect(second.items.map((c) => c.productId)).toEqual(first.items.map((c) => c.productId));
    });

    it('serves the same order after the cache is cleared, because the seed did not move', async () => {
      // The stronger claim: the ordering is a *function* of the seed and the
      // pool, and the cache is only an optimisation. If clearing it changed the
      // order, the cache would be the source of truth for pagination.
      const first = await subject.service.page(request());
      subject.orderRedis.store.clear();
      const second = await subject.service.page(request());

      expect(second.items.map((c) => c.productId)).toEqual(first.items.map((c) => c.productId));
      expect(subject.products.candidateCalls).toHaveLength(2);
    });

    it('serves a different order under a different seed', async () => {
      // Two fixed seeds, not two minted ones. `shuffleRank` is FNV-1a over
      // `seed:productId`, and its orders are correlated across seeds: 132 of
      // 20,000 random pairs give this pool the same order outright, which is
      // how run 40440321632 failed here (TASK-199c). These two shuffle this
      // pool differently from the first rank on.
      await subject.service.page(request());
      const [seedKey] = [...subject.seedCache.store.keys()];
      if (seedKey === undefined) throw new Error('the first page minted no seed');

      subject.seedCache.store.set(seedKey, '0123456789abcdef0123456789abcdef');
      subject.orderRedis.store.clear();
      const first = await subject.service.page(request());
      subject.seedCache.store.set(seedKey, 'fedcba9876543210fedcba9876543210');
      subject.orderRedis.store.clear();
      const second = await subject.service.page(request());

      expect(second.items.map((c) => c.productId)).not.toEqual(first.items.map((c) => c.productId));
    });
  });

  /* ------------------------------------------------------------- adjacency */

  describe('arrangement', () => {
    it('never places two cards of one business next to each other, across the page boundary', async () => {
      // The boundary is the case an ordering built per page cannot get right.
      const first = await subject.service.page(request());
      const second = await subject.service.page(request({ cursor: first.nextCursor ?? undefined }));

      const walked = [...first.items, ...second.items];
      for (let index = 1; index < walked.length; index += 1) {
        expect(walked[index]?.businessId).not.toBe(walked[index - 1]?.businessId);
      }
    });

    it('spaces featured cards by masonry_featured_ratio, across the page boundary', async () => {
      const first = await subject.service.page(request());
      const second = await subject.service.page(request({ cursor: first.nextCursor ?? undefined }));

      const positions = [...first.items, ...second.items].flatMap((card, index) =>
        card.featured ? [index] : [],
      );
      for (let index = 1; index < positions.length; index += 1) {
        expect((positions[index] ?? 0) - (positions[index - 1] ?? 0)).toBeGreaterThanOrEqual(6);
      }
    });

    it('honours an administrator’s ratio', async () => {
      const tighter = harness({ config: { masonry_featured_ratio: 2 } });
      const { candidates, cards } = pool();
      tighter.products.setCandidates(candidates);
      tighter.products.setCards(cards);

      const page = await tighter.service.page(request());
      const positions = page.items.flatMap((card, index) => (card.featured ? [index] : []));

      expect(positions.length).toBeGreaterThan(1);
      for (let index = 1; index < positions.length; index += 1) {
        expect((positions[index] ?? 0) - (positions[index - 1] ?? 0)).toBeGreaterThanOrEqual(2);
      }
    });
  });

  /* ------------------------------------------------------------- hydration */

  describe('hydration', () => {
    it('drops a card whose product stopped qualifying, without shifting the rest', async () => {
      const first = await subject.service.page(request());
      const dropped = first.items[3]?.productId ?? '';

      subject.orderRedis.store.clear();
      subject.products.withheld.add(dropped);
      // Rebuilt from the same seed and the same pool, so the *ordering* is
      // identical — only the hydration differs.
      const again = await subject.service.page(request());

      expect(again.items.map((c) => c.productId)).not.toContain(dropped);
      expect(again.items).toHaveLength(first.items.length - 1);
      // Everything else kept its relative order.
      expect(again.items.map((c) => c.productId)).toEqual(
        first.items.map((c) => c.productId).filter((id) => id !== dropped),
      );
    });

    it('drops a card whose image is not approved, because HOME-1 is a grid of pictures', async () => {
      const first = await subject.service.page(request());
      const withoutImage = first.items[2];

      subject.media.missing.add(withoutImage?.image.mediaId ?? '');
      subject.orderRedis.store.clear();
      const again = await subject.service.page(request());

      expect(again.items.map((c) => c.productId)).not.toContain(withoutImage?.productId);
    });

    it('drops a card whose image is marked sensitive, even with a public URL (TASK-117m, q633)', async () => {
      // A tile has no room for the cover, and an empty tile is worse than one
      // fewer card. The view still carries its CDN URLs, the state no pipeline
      // path creates today, so this fails if the sensitive check is removed.
      const first = await subject.service.page(request());
      const covered = first.items[1];

      subject.media.sensitive.add(covered?.image.mediaId ?? '');
      subject.orderRedis.store.clear();
      const again = await subject.service.page(request());

      expect(again.items.map((c) => c.productId)).not.toContain(covered?.productId);
      expect(again.items).toHaveLength(first.items.length - 1);
    });

    it('still advances the cursor past a dropped card, so nothing is served twice', async () => {
      // The property that makes dropping safe: the cursor is the last *ordered*
      // position, not the last card served.
      const first = await subject.service.page(request());
      const dropped = first.items[3]?.productId ?? '';

      subject.orderRedis.store.clear();
      subject.products.withheld.add(dropped);
      const shortened = await subject.service.page(request());
      const next = await subject.service.page(
        request({ cursor: shortened.nextCursor ?? undefined }),
      );

      const walked = [...shortened.items, ...next.items].map((c) => c.productId);
      expect(new Set(walked).size).toBe(walked.length);
    });
  });

  /* ------------------------------------------------------------- card body */

  describe('the card', () => {
    it('carries HOME-2’s three fields, both share surfaces and a Visit Site target', async () => {
      const [card] = (await subject.service.page(request())).items;

      expect(card?.name).toMatch(/^Product /u);
      expect(card?.businessName).toBe('Joe’s Bakery');
      expect(card?.priceMinor).toBe(1_299);
      expect(card?.currency).toBe('USD');
      expect(card?.share.url).toBe(`https://jeiger.com/products/${card?.productId}`);
      expect(card?.share.appUrl).toBe(`jeiger://products/${card?.productId}`);
      expect(card?.visitUrl).toBe('https://joes.example');
      expect(card?.image.variants.at(-1)?.width).toBe(2_048);
      // Height ÷ width, from the widest rung — what reserves the tile.
      expect(card?.image.aspect).toBeCloseTo(2_560 / 2_048, 10);
    });

    it('prefers the product’s own URL over the listing’s for Visit Site', async () => {
      /*
       * Every card gets one, rather than one card and a search for it: the
       * ordering is shuffled, so "the product at index 0" is not "the first
       * card on page one" — which is the whole point of the shuffle and would
       * make this assertion depend on the seed.
       *
       * The listing's website is still on every row, so this is genuinely the
       * *preference* being asserted rather than the fallback being absent.
       */
      const { cards } = pool();
      for (const [id, card] of cards) {
        cards.set(id, { ...card, productUrl: `https://joes.example/${card.productSlug}` });
      }
      subject.products.setCards(cards);
      subject.orderRedis.store.clear();

      const [card] = (await subject.service.page(request())).items;

      expect(card?.visitUrl).toBe(`https://joes.example/${card?.productSlug ?? ''}`);
      expect(card?.visitUrl).not.toBe('https://joes.example');
    });

    it('never carries a score', async () => {
      // The ranking is the platform's. Publishing a per-card score would hand
      // every competitor the weight of paid placement.
      const [card] = (await subject.service.page(request())).items;

      expect(card).not.toHaveProperty('score');
    });
  });

  /* --------------------------------------------------------------- actions */

  describe('card actions', () => {
    it('reports a decision for every HOME-3 action, ungated ones included', async () => {
      const page = await subject.service.page(request());

      expect(Object.keys(page.actions).toSorted()).toEqual(
        [
          'open',
          'share',
          'visit',
          'like',
          'wishlist',
          'rate',
          'gift',
          'create-meetup-event',
          'create-date-event',
        ].toSorted(),
      );
      expect(page.actions.share).toEqual({ allowed: true });
      expect(page.actions.like).toEqual({ allowed: true });
    });

    it('carries the refusal a client renders as an upgrade prompt', async () => {
      const gated = harness({ deniedKeys: ['event.create.date'] });
      const { candidates, cards } = pool();
      gated.products.setCandidates(candidates);
      gated.products.setCards(cards);

      const page = await gated.service.page(request());

      expect(page.actions['create-date-event']).toEqual({ allowed: false, reason: 'plan' });
      expect(page.actions['create-meetup-event']).toEqual({ allowed: true });
    });

    it('marks Meetup with the allowance it would spend, peeked beside its own key (TASK-127)', async () => {
      const capped = harness({ deniedKeys: ['events.per_month'] });
      const { candidates, cards } = pool();
      capped.products.setCandidates(candidates);
      capped.products.setCards(cards);

      const page = await capped.service.page(request());

      expect(page.actions['create-meetup-event']).toEqual({ allowed: false, reason: 'plan' });
      expect(capped.entitlements.consumed).toBe(false);
    });

    it('never consumes an allowance by rendering a screen', async () => {
      await subject.service.page(request());

      expect(subject.entitlements.consumed).toBe(false);
    });

    it('resolves them once per page rather than once per card', async () => {
      const page = await subject.service.page(request());

      // One map on the envelope, not one per card.
      expect(page.items[0]).not.toHaveProperty('actions');
      expect(Object.keys(page.actions)).toHaveLength(9);
    });
  });

  /* ------------------------------------------- gift payability (q1302) */

  describe('payable businesses (TASK-193, PRD §12 q1302)', () => {
    const withPayouts = (port: PayoutAccountsPort) => {
      const subjectWith = harness({ payouts: port });
      const { candidates, cards } = pool();
      subjectWith.products.setCandidates(candidates);
      subjectWith.products.setCards(cards);
      return subjectWith;
    };

    it('names the page’s payable businesses, asked once for the page', async () => {
      const { port, asked } = payoutsWith([BUSINESS_C, BUSINESS_A]);
      const page = await withPayouts(port).service.page(request());

      expect(page.payableBusinessIds).toEqual([BUSINESS_A, BUSINESS_C].toSorted());
      expect(asked).toHaveLength(1);
      expect(asked[0]?.toSorted()).toEqual(
        [...new Set(page.items.map((card) => card.businessId))].toSorted(),
      );
      // The wire shape a client parses (the contract-drift rule).
      expect(MasonryPageSchema.safeParse(page).success).toBe(true);
    });

    it('is absent, and nothing is read, while gift_payable_shops is off', async () => {
      const { port, asked } = payoutsWith([BUSINESS_A]);
      const off = withPayouts(port);
      off.flags.turnOff('gift_payable_shops');

      const page = await off.service.page(request());

      expect(page).not.toHaveProperty('payableBusinessIds');
      expect(asked).toEqual([]);
    });

    it('is absent without commerce in the composition root', async () => {
      const page = await subject.service.page(request());

      expect(page).not.toHaveProperty('payableBusinessIds');
    });

    it('is absent, and the page still served, when the payout read fails', async () => {
      const failing = withPayouts({
        payableAccount: async () => null,
        payableOwners: async () => {
          throw new Error('pool exhausted');
        },
      });
      const logger = (failing.service as unknown as { logger: { warn: (m: string) => void } })
        .logger;
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      const page = await failing.service.page(request());

      expect(page.items.length).toBeGreaterThan(0);
      expect(page).not.toHaveProperty('payableBusinessIds');
      expect(warn).toHaveBeenCalledOnce();
    });
  });

  /* ------------------------------------------------------- layout and CMS */

  describe('the envelope', () => {
    it('carries the column ladder, so a home page is one request', async () => {
      const page = await subject.service.page(request());

      expect(page.columns).toEqual({ sm: 2, md: 3, lg: 4, xl: 5, colMinPx: 220, gapPx: 16 });
    });

    it('carries an empty sections array until P90 registers a provider', async () => {
      const page = await subject.service.page(request());

      expect(page.sections).toEqual([]);
    });

    it('names the region whose seed ordered the page', async () => {
      const page = await subject.service.page(request());
      const global = await subject.service.page(request({ geo: {} }));

      expect(page.region).toBe('US');
      expect(global.region).toBe('global');
    });
  });

  /* ---------------------------------------------------------------- anchor */

  describe('the proximity anchor', () => {
    it('rounds, so two readers eleven kilometres apart share one ordering', async () => {
      await subject.service.page(request());
      await subject.service.page(
        request({ geo: { ...GEO, latitude: 40.714_9, longitude: -74.003 } }),
      );

      // One ranking, one cache entry: the second reader hit the first's.
      expect(subject.products.candidateCalls).toHaveLength(1);
      expect(subject.orderRedis.store.size).toBe(1);
    });

    it('gives two distant readers their own orderings', async () => {
      await subject.service.page(request());
      await subject.service.page(
        request({ geo: { country: 'US', latitude: 34.05, longitude: -118.24 } }),
      );

      expect(subject.orderRedis.store.size).toBe(2);
    });

    it('bounds the pool by the configured radius, and by nothing when there is no position', async () => {
      await subject.service.page(request());
      const [withAnchor] = subject.products.candidateCalls;
      expect(withAnchor?.anchor).toEqual({ latitude: 40.7, longitude: -74, radiusKm: 50 });

      await subject.service.page(request({ geo: { country: 'US' } }));
      // A visitor the edge could not place still gets a home page — the pool is
      // simply not narrowed geographically.
      expect(subject.products.candidateCalls.at(-1)?.anchor).toBeNull();
    });
  });

  /* --------------------------------------------------------------- filters */

  describe('the category filter', () => {
    it('is its own ordering, not a filtered view of the unfiltered one', async () => {
      const category = 'f0000000-0000-4000-8000-000000000001';
      await subject.service.page(request());
      await subject.service.page(request({ categoryId: category }));

      expect(subject.products.candidateCalls.at(-1)?.categoryId).toBe(category);
      expect(subject.orderRedis.store.size).toBe(2);
    });

    // TASK-249 · `HOME-1`, `TAX-1`: a root reaches the kinds filed beneath it.
    it('asks for the category and every category below it', async () => {
      const root = 'f0000000-0000-4000-8000-0000000000a0';
      const tree: Record<string, string[]> = {
        [root]: ['f0000000-0000-4000-8000-0000000000a1', 'f0000000-0000-4000-8000-0000000000a2'],
        'f0000000-0000-4000-8000-0000000000a1': ['f0000000-0000-4000-8000-0000000000b1'],
      };
      const withTree = harness({
        categories: {
          list: ({ parentId }) =>
            Promise.resolve((tree[parentId ?? ''] ?? []).map((id) => ({ id }))),
        },
      });
      await withTree.service.page(request({ categoryId: root }));

      const call = withTree.products.candidateCalls.at(-1);
      expect(call?.categoryId).toBe(root);
      expect([...(call?.categoryIds ?? [])].toSorted()).toEqual(
        [root, ...(tree[root] ?? []), 'f0000000-0000-4000-8000-0000000000b1'].toSorted(),
      );
    });

    it('narrows to the one category when the tree cannot be read', async () => {
      const root = 'f0000000-0000-4000-8000-0000000000c0';
      const broken = harness({
        categories: { list: () => Promise.reject(new Error('down')) },
      });
      await broken.service.page(request({ categoryId: root }));

      expect(broken.products.candidateCalls.at(-1)?.categoryIds).toEqual([root]);
    });
  });
});

/*
 * ---------------------------------------------------------------------------
 * The two pure helpers
 * ---------------------------------------------------------------------------
 */

describe('positionAfter', () => {
  const order = [
    { productId: productId(1), businessId: BUSINESS_A, featured: false, score: 3 },
    { productId: productId(2), businessId: BUSINESS_B, featured: false, score: 2 },
    { productId: productId(3), businessId: BUSINESS_C, featured: false, score: 1 },
  ];

  it('continues after the card the cursor names', () => {
    expect(positionAfter(order, { lastScore: 2, lastProductId: productId(2) })).toBe(2);
  });

  it('starts from the top with no cursor', () => {
    expect(positionAfter(order, null)).toBe(0);
  });

  it('restarts when the cursor’s product is no longer in the ordering', () => {
    // The sequence was rebuilt from a pool that no longer contains it.
    // Continuing from a *position* in a different sequence would silently skip
    // whatever moved across it.
    expect(positionAfter(order, { lastScore: 2, lastProductId: productId(9) })).toBe(0);
  });

  it('restarts when the score at that position has changed', () => {
    // The weights or the pool moved. Same argument.
    expect(positionAfter(order, { lastScore: 99, lastProductId: productId(2) })).toBe(0);
  });
});

describe('utcDay', () => {
  it('is UTC, not the server’s zone', () => {
    // Two readers in one region either see the same ordering or "per-region
    // daily seed" means nothing.
    expect(utcDay(new Date('2026-09-10T23:59:59.999Z'))).toBe('2026-09-10');
    expect(utcDay(new Date('2026-09-11T00:00:00.000Z'))).toBe('2026-09-11');
  });
});

function adsFor(
  productIds: string[],
  fail = false,
  owner: ServedAdUnit['owner'] = { type: 'business', id: BUSINESS_A },
  extra: Partial<ServedAdUnit> = {},
) {
  const asked: SponsoredUnitsRequest[] = [];
  const port: SponsoredUnitsPort = {
    unitsFor: async (ask) => {
      asked.push(ask);
      if (fail) throw new Error('the ads module is down');
      return {
        adFree: false,
        upgradePrompt: null,
        units: productIds.map((id, index) => ({
          impressionId: `imp${String(index).padStart(19, '0')}`,
          placement: 'home_masonry',
          campaignId: `campaign-${index}`,
          owner,
          subject: { type: 'product', id },
          headline: 'Ad',
          body: null,
          cta: 'shop',
          imageMediaId: null,
          destination: `/products/${id}`,
          ...extra,
        })),
      };
    },
  };
  return { port, asked };
}

describe('sponsored cards (P79 · ADS-1, ADS-2)', () => {
  function subjectWith(ads: SponsoredUnitsPort): Harness {
    const built = harness({ ads });
    const { candidates, cards } = pool();
    built.products.setCandidates(candidates);
    built.products.setCards(cards);
    return built;
  }

  it('interleaves a labelled sponsored card, never first, with its click tracking', async () => {
    const ads = adsFor([productId(59)]);
    const { service } = subjectWith(ads.port);
    const page = await service.page(request());

    const sponsored = page.items.filter((card) => card.sponsored);
    expect(sponsored).toHaveLength(1);
    expect(sponsored[0]?.productId).toBe(productId(59));
    expect(sponsored[0]?.ad).toEqual({ impressionId: 'imp0000000000000000000' });
    expect(page.items[0]?.sponsored).toBe(false);
    // Every organic card says it is not an advertisement, and carries no tracking.
    expect(
      page.items.filter((card) => !card.sponsored).every((card) => card.ad === undefined),
    ).toBe(true);
    // The auction was told not to repeat what the page already shows.
    expect(ads.asked[0]?.excludeSubjectIds).toContain(page.items[0]?.productId);
    expect(ads.asked[0]?.placement).toBe('home_masonry');
  });

  it('leaves pagination exactly as it was: the cursor names the last organic card', async () => {
    const { service } = subjectWith(adsFor([productId(59)]).port);
    const page = await service.page(request());
    const organic = page.items.filter((card) => !card.sponsored);
    const cursor = decodeCursor(MasonryCursorSchema, page.nextCursor ?? undefined);
    expect(cursor?.lastProductId).toBe(organic.at(-1)?.productId);
    // The next page continues the organic order with no repeat.
    const next = await service.page(request({ cursor: page.nextCursor }));
    const seen = new Set(organic.map((card) => card.productId));
    expect(
      next.items.filter((card) => !card.sponsored).some((card) => seen.has(card.productId)),
    ).toBe(false);
  });

  it('drops a sponsored product that no longer qualifies, like any other card', async () => {
    const { service } = subjectWith(adsFor(['not-a-product']).port);
    const page = await service.page(request());
    expect(page.items.some((card) => card.sponsored)).toBe(false);
  });

  it('draws an organization’s Spotlight as a card, with the creative it was served with (P101g)', async () => {
    // P101c's Spotlight is an organization's unit of a location's product. The
    // feed had kept business-owned units only, so it never drew one.
    const ads = adsFor(
      [productId(59)],
      false,
      { type: 'organization', id: 'org-1' },
      {
        headline: 'Autumn at Soho',
        coBrand: { businessId: BUSINESS_A, name: 'Partner' },
        locationId: BUSINESS_A,
      },
    );
    const { service } = subjectWith(ads.port);
    const page = await service.page(request());
    const sponsored = page.items.filter((card) => card.sponsored);
    expect(sponsored.map((card) => card.productId)).toEqual([productId(59)]);
    expect(sponsored[0]?.ad).toEqual({
      impressionId: 'imp0000000000000000000',
      creative: {
        headline: 'Autumn at Soho',
        body: null,
        cta: 'shop',
        coBrand: { businessId: BUSINESS_A, name: 'Partner' },
      },
    });
  });

  it('draws no card for an organizer’s unit', async () => {
    const { service } = subjectWith(
      adsFor([productId(59)], false, { type: 'organizer', id: 'someone' }).port,
    );
    const page = await service.page(request());
    expect(page.items.some((card) => card.sponsored)).toBe(false);
  });

  it('serves the page without advertising when the ads module fails', async () => {
    const { service } = subjectWith(adsFor([productId(59)], true).port);
    const page = await service.page(request());
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.some((card) => card.sponsored)).toBe(false);
  });
});
