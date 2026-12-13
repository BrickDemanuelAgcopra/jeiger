/**
 * The masonry against a real PostgreSQL and a real Redis (`HOME-1`, PDD §7).
 *
 * P23's three acceptance criteria, end to end, plus the two eligibility rules
 * that only a database can prove:
 *
 * 1. **Determinism** — the same seed produces the same order, a different seed
 *    does not, and the ordering survives the cache being cleared. The unit
 *    suite proves this about the functions; here it is proved about the whole
 *    path, including the SQL that selects the pool.
 * 2. **Adjacency** — no two consecutive cards share a business and featured
 *    cards are spaced by `masonry_featured_ratio`, **across page boundaries**.
 * 3. **Cursor continuity** — walking the feed page by page yields every ranked
 *    product exactly once, with no gap and no repeat.
 *
 * And the two the fakes cannot:
 *
 * - **the `ST_DWithin` radius**, which is real PostGIS over a `geography`
 *   cast — a fake filtering on a number it was handed proves nothing about the
 *   geometry;
 * - **the eligibility join**, which is the Trust & Safety property: a live
 *   product on a listing that is not `published` must be absent from the home
 *   page, not merely ranked low.
 *
 * The schema is built once and rows are truncated between tests, and Redis is
 * flushed of this suite's own keys only — the arrangement
 * `products.integration.test.ts` and `entitlement.integration.test.ts` explain.
 */

import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MASONRY_GLOBAL_REGION, masonrySeedKey } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateMediaTables1789001000000 } from '../../src/migrations/1789001000000-CreateMediaTables.js';
import { CreateProfileTables1789001100000 } from '../../src/migrations/1789001100000-CreateProfileTables.js';
import { AddEmailChangeTokens1789002100000 } from '../../src/migrations/1789002100000-AddEmailChangeTokens.js';
import { CreateBusinessTables1789001200000 } from '../../src/migrations/1789001200000-CreateBusinessTables.js';
import { CreateProductTables1789001300000 } from '../../src/migrations/1789001300000-CreateProductTables.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { CreateBusinessPageUpgrades1789006300000 } from '../../src/migrations/1789006300000-CreateBusinessPageUpgrades.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { ProductFeedSource } from '../../src/modules/business/products/product-feed.source.js';
import { EventDraftStore } from '../../src/modules/event/drafts/event-draft.store.js';
import { FeedOrderCache } from '../../src/modules/feed/feed-order.cache.js';
import { FeedRulesService } from '../../src/modules/feed/feed-rules.service.js';
import { FeedSectionRegistry } from '../../src/modules/feed/feed-section.registry.js';
import { MasonrySeedService } from '../../src/modules/feed/masonry-seed.service.js';
import { MasonryService } from '../../src/modules/feed/masonry.service.js';
import { fakeConfig } from '../modules/business/support/fakes.js';
import { FakeEntitlements, FakeFlags, FakeMediaCards } from '../modules/feed/support/feed-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const COUNTRY = 'cccccccc-0000-4000-8000-00000000000a';
const CITY = 'cccccccc-0000-4000-8000-00000000000c';
const CATEGORY = 'dddddddd-0000-4000-8000-00000000000a';
const OTHER_CATEGORY = 'dddddddd-0000-4000-8000-00000000000b';
const NOW = new Date('2026-09-10T12:00:00.000Z');

/** London, and a point 200 km away. The radius default is 50 km. */
const LONDON = { latitude: 51.5, longitude: -0.12 };
const EDINBURGH = { latitude: 55.95, longitude: -3.19 };

describe('the masonry feed', () => {
  let dataSource: DataSource;
  let redis: Redis;
  let masonry: MasonryService;
  let feedSource: ProductFeedSource;
  let businessIds: string[];

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
    redis.disconnect();
  });

  beforeAll(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');

    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new CreateMediaTables1789001000000().up(runner);
      await new CreateProfileTables1789001100000().up(runner);
      // P30 gives `user_tokens` its payload columns, which the `UserToken`
      // entity now declares — a chain that stops short fails on the first
      // `issue()` with "column payload_encrypted does not exist".
      await new AddEmailChangeTokens1789002100000().up(runner);
      await new CreateBusinessTables1789001200000().up(runner);
      // P82 · `PAGE-1`: `BusinessRow` declares `logo_media_id`, `cta_json` and
      // `slideshow_media_ids`, so a suite that maps the entity needs the columns
      // whether or not it reads them (the P69 rule — nine suites needed it then).
      await new CreateBusinessPageUpgrades1789006300000().up(runner);
      await new CreateProductTables1789001300000().up(runner);
      await new CreateEventDrafts1789001600000().up(runner);
      // P43 adds `event_drafts.match_id` (reserved for P69's Suggest a Date) at
      // the end of the event migration, and `EventDraft` declares it — so a
      // chain that stops at P23 fails every `insert()` with "column match_id
      // does not exist". It went unnoticed because no integration run happened
      // between P43 and this gate; the event tables have no foreign keys out of
      // their own group, so adding it here costs nothing but the DDL.
      await new CreateEventTables1789002500000().up(runner);
      await new EventVisibility1789016900000().up(runner);
      await new EventThemeQuantity1789012860000().up(runner);
      await new EventThemeVariant1789018240000().up(runner);
      // P100b: `events.network_id` / `network_group_ids`, which the entity maps.
      await new NetworkEvents1789009500000().up(runner);
      await new SuggestADate1789004600000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  beforeEach(async () => {
    await dataSource.query('TRUNCATE products, businesses, media, event_drafts CASCADE');
    await dataSource.query('DELETE FROM categories');
    await dataSource.query('DELETE FROM locations');
    // Only this suite's keys, so a parallel worker's Redis is untouched.
    const keys = await redis.keys('masonry_*');
    if (keys.length > 0) await redis.del(...keys);

    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code) VALUES ($1, 'country', 'United Kingdom', 'united-kingdom', 'GB')`,
      [COUNTRY],
    );
    await dataSource.query(
      `INSERT INTO locations (id, kind, parent_id, name, slug) VALUES ($1, 'city', $2, 'London', 'london')`,
      [CITY, COUNTRY],
    );
    await dataSource.query(
      `INSERT INTO categories (id, kind, name, slug) VALUES ($1, 'business', 'Cafés', 'cafes'), ($2, 'business', 'Bars', 'bars')`,
      [CATEGORY, OTHER_CATEGORY],
    );

    feedSource = new ProductFeedSource(dataSource);
    const config = fakeConfig();

    masonry = new MasonryService(
      feedSource,
      new FakeMediaCards(),
      new FakeFlags() as never,
      new FeedRulesService(config),
      new MasonrySeedService(redis as never, config),
      new FeedOrderCache(redis as never),
      new FeedSectionRegistry(),
      new FakeEntitlements() as never,
      config,
    );

    businessIds = [];
  });

  /* --------------------------------------------------------------- fixtures */

  async function seedBusiness(
    slug: string,
    options: { status?: string; point?: { latitude: number; longitude: number } } = {},
  ): Promise<string> {
    const point = options.point ?? LONDON;
    const [row] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO businesses (slug, name, status, location_id, geom)
       VALUES ($1, $2, $3, $4, ST_SetSRID(ST_MakePoint($5, $6), 4326))
       RETURNING id`,
      [slug, slug, options.status ?? 'published', CITY, point.longitude, point.latitude],
    );
    const id = row?.id ?? '';
    businessIds.push(id);
    return id;
  }

  /**
   * A product with one approved image, so it is masonry-eligible.
   *
   * The product is inserted **first** and the media second, owned by it. Not
   * tidiness: `media` is unique on `(owner_type, owner_id, position)`, so
   * hanging every product's card image off the *business* would collide on
   * position 0 the moment a shop had two products — which is what happened the
   * first time this suite ran, and is also the ownership `MEDIA_OWNER_TYPES`
   * actually defines for a product photo.
   */
  async function seedProduct(
    businessId: string,
    slug: string,
    options: {
      featured?: boolean;
      status?: string;
      withImage?: boolean;
      categoryId?: string;
      createdAt?: string;
      engagement?: number;
      imageWidth?: number;
      stockStatus?: string;
    } = {},
  ): Promise<string> {
    const [product] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO products (business_id, slug, name, currency, status, featured, images,
                             category_id, created_at, stock_status)
       VALUES ($1, $2, $3, 'GBP', $4, $5, '{}'::uuid[], $6, $7, $8)
       RETURNING id`,
      [
        businessId,
        slug,
        slug,
        options.status ?? 'active',
        options.featured ?? false,
        options.categoryId ?? CATEGORY,
        options.createdAt ?? '2026-09-01T00:00:00Z',
        options.stockStatus ?? 'in_stock',
      ],
    );
    const id = product?.id ?? '';

    if (options.withImage !== false) {
      const [media] = await dataSource.query<{ id: string }[]>(
        `INSERT INTO media (owner_type, owner_id, kind, status, original_key, original_mime,
                            content_hash, byte_size, width, height, position, uploaded_by)
         VALUES ('product', $1, 'image', 'approved', $2, 'image/webp', $3, 1000, $4, 1200, 0,
                 '00000000-0000-4000-8000-000000000001')
         RETURNING id`,
        [id, `key-${slug}`, `hash-${slug}`, options.imageWidth ?? 2048],
      );
      await dataSource.query(`UPDATE products SET images = ARRAY[$1::uuid] WHERE id = $2`, [
        media?.id ?? '',
        id,
      ]);
    }

    if (options.engagement !== undefined) {
      await dataSource.query(
        `INSERT INTO product_stats (product_id, likes, wishlists, create_events)
         VALUES ($1, $2, 0, 0)`,
        [id, options.engagement],
      );
    }
    return id;
  }

  /** Sixty products across three London businesses, a third featured. */
  async function seedPool(count = 60): Promise<void> {
    const shops = await Promise.all([
      seedBusiness('shop-a'),
      seedBusiness('shop-b'),
      seedBusiness('shop-c'),
    ]);

    // `created_at` is stamped explicitly per index rather than left to `now()`,
    // so these can be written in parallel and still produce a pool whose
    // recency order is the fixture's, not the database's insert order.
    await Promise.all(
      Array.from({ length: count }, async (_unused, index) =>
        seedProduct(shops[index % shops.length] ?? '', `product-${index}`, {
          featured: index % 3 === 0,
          createdAt: new Date(Date.parse('2026-09-01T00:00:00Z') + index * 60_000).toISOString(),
        }),
      ),
    );
  }

  function request(overrides: Record<string, unknown> = {}) {
    return {
      principal: null,
      geo: { country: 'GB', ...LONDON },
      flagContext: {},
      entitlementContext: {},
      now: NOW,
      ...overrides,
    } as Parameters<MasonryService['page']>[0];
  }

  /*
   * -------------------------------------------------- criterion 1: determinism
   */

  describe('determinism', () => {
    it('serves the identical order to two identical requests', async () => {
      await seedPool();

      const first = await masonry.page(request());
      const second = await masonry.page(request());

      expect(second.items.map((card) => card.productId)).toEqual(
        first.items.map((card) => card.productId),
      );
    });

    it('serves the identical order after the cached ordering is dropped', async () => {
      /*
       * The stronger claim, and the one that makes the cursor safe: the
       * ordering is a *function* of the seed and the pool, and the cache is
       * only an optimisation. If clearing it changed the order, the cache would
       * be the source of truth for pagination and every eviction would be a
       * reshuffle.
       */
      await seedPool();
      const first = await masonry.page(request());

      const orderKeys = await redis.keys('masonry_order:*');
      await redis.del(...orderKeys);

      const second = await masonry.page(request());
      expect(second.items.map((card) => card.productId)).toEqual(
        first.items.map((card) => card.productId),
      );
    });

    it('serves a different order under a different seed', async () => {
      await seedPool();
      const first = await masonry.page(request());

      await redis.del(masonrySeedKey('GB', '2026-09-10'), ...(await redis.keys('masonry_order:*')));

      const second = await masonry.page(request());
      expect(second.items.map((card) => card.productId)).not.toEqual(
        first.items.map((card) => card.productId),
      );
      // A new seed reshuffles the feed; it does not filter it.
      expect(second.items).toHaveLength(first.items.length);
    });

    it('mints one seed per region per day, under PDD §7’s key', async () => {
      await seedPool();
      await masonry.page(request());
      await masonry.page(request({ geo: {} }));

      expect(await redis.get(masonrySeedKey('GB', '2026-09-10'))).toMatch(/^[0-9a-f]{32}$/u);
      expect(await redis.get(masonrySeedKey(MASONRY_GLOBAL_REGION, '2026-09-10'))).toMatch(
        /^[0-9a-f]{32}$/u,
      );
    });
  });

  /*
   * ---------------------------------------------------- criterion 2: adjacency
   */

  describe('adjacency and the featured interleave', () => {
    it('never places two cards of one business next to each other, across pages', async () => {
      await seedPool();

      const first = await masonry.page(request());
      const second = await masonry.page(request({ cursor: first.nextCursor ?? undefined }));
      const walked = [...first.items, ...second.items];

      expect(walked.length).toBeGreaterThan(20);
      for (let index = 1; index < walked.length; index += 1) {
        expect(walked[index]?.businessId).not.toBe(walked[index - 1]?.businessId);
      }
    });

    it('spaces featured cards by masonry_featured_ratio, across pages', async () => {
      await seedPool();

      const first = await masonry.page(request());
      const second = await masonry.page(request({ cursor: first.nextCursor ?? undefined }));
      const positions = [...first.items, ...second.items].flatMap((card, index) =>
        card.featured ? [index] : [],
      );

      expect(positions.length).toBeGreaterThan(1);
      for (let index = 1; index < positions.length; index += 1) {
        expect((positions[index] ?? 0) - (positions[index - 1] ?? 0)).toBeGreaterThanOrEqual(6);
      }
    });
  });

  /*
   * --------------------------------------------- criterion 3: cursor continuity
   */

  describe('cursor continuity', () => {
    it('walks the whole feed exactly once', async () => {
      await seedPool();

      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;

      /*
       * Sequential by construction: each page's cursor *is* the previous page's
       * output, so there is nothing to run in parallel. `pages < 10` is the
       * guard against a broken cursor looping forever rather than a bound on
       * the feed.
       */
      do {
        // oxlint-disable-next-line no-await-in-loop
        const page = await masonry.page(request({ cursor }));
        seen.push(...page.items.map((card) => card.productId));
        cursor = page.nextCursor ?? undefined;
        pages += 1;
      } while (cursor !== undefined && pages < 10);

      expect(seen).toHaveLength(60);
      expect(new Set(seen).size).toBe(60);
      expect(pages).toBe(3);
    });

    it('restarts rather than serving a page from a rebuilt ordering', async () => {
      /*
       * The cursor carries `lastScore` for exactly this. If the sequence moved
       * underneath, continuing from a *position* in a different one would
       * silently skip whatever crossed it — a reader who never sees forty cards
       * has no way to know.
       */
      await seedPool();
      const first = await masonry.page(request());

      // A different ordering under the same cursor: new seed, new arrangement.
      await redis.del(masonrySeedKey('GB', '2026-09-10'), ...(await redis.keys('masonry_order:*')));

      const second = await masonry.page(request({ cursor: first.nextCursor ?? undefined }));
      expect(second.items).toHaveLength(20);
    });

    it('reports the last page honestly', async () => {
      await seedPool(25);

      const first = await masonry.page(request());
      const second = await masonry.page(request({ cursor: first.nextCursor ?? undefined }));

      expect(first.hasMore).toBe(true);
      expect(second.items).toHaveLength(5);
      expect(second.hasMore).toBe(false);
      expect(second.nextCursor).toBeNull();
    });
  });

  /*
   * ---------------------------------------------------------- what the SQL does
   */

  describe('eligibility', () => {
    it('keeps a suspended listing’s catalogue off the home page', async () => {
      // The Trust & Safety property, and the reason the join to `businesses` is
      // in the pool query rather than only in `ProductStore.search`.
      const live = await seedBusiness('live-shop');
      const suspended = await seedBusiness('suspended-shop', { status: 'suspended' });
      await seedProduct(live, 'visible');
      await seedProduct(suspended, 'hidden');

      const candidates = await feedSource.candidates({ anchor: null, limit: 100 });

      expect(candidates.map((row) => row.businessId)).toEqual([live]);
    });

    it('excludes a draft, pending, rejected or archived product', async () => {
      const shop = await seedBusiness('shop');
      await seedProduct(shop, 'live');
      await Promise.all(
        ['draft', 'pending', 'rejected', 'archived'].map(async (status) =>
          seedProduct(shop, `not-live-${status}`, { status }),
        ),
      );

      expect(await feedSource.candidates({ anchor: null, limit: 100 })).toHaveLength(1);
    });

    it('excludes a product with no picture, because HOME-1 is a grid of pictures', async () => {
      const shop = await seedBusiness('shop');
      await seedProduct(shop, 'with-photo');
      await seedProduct(shop, 'no-photo', { withImage: false });

      const candidates = await feedSource.candidates({ anchor: null, limit: 100 });

      expect(candidates).toHaveLength(1);
    });

    it('excludes a discontinued product and keeps an out-of-stock one (TASK-117a)', async () => {
      const shop = await seedBusiness('shop');
      const gone = await seedProduct(shop, 'gone', { stockStatus: 'discontinued' });
      const back = await seedProduct(shop, 'back-soon', { stockStatus: 'out_of_stock' });

      const candidates = await feedSource.candidates({ anchor: null, limit: 100 });
      const cards = await feedSource.cards([gone, back]);

      expect(candidates.map((row) => row.productId)).toEqual([back]);
      expect([...cards.keys()]).toEqual([back]);
    });

    it('drops a permanently closed listing’s catalogue, only once the closure is approved and in effect (TASK-117a)', async () => {
      const closed = await seedBusiness('closed-for-good');
      const asking = await seedBusiness('asking-to-close');
      const later = await seedBusiness('closing-next-year');
      const reopened = await seedBusiness('reopened-shop');
      const pausing = await seedBusiness('closed-for-a-week');
      const products = await Promise.all(
        [closed, asking, later, reopened, pausing].map(async (id, i) =>
          seedProduct(id, `item-${String(i)}`),
        ),
      );
      const closure = async (
        businessId: string,
        kind: 'permanent' | 'temporary',
        status: 'approved' | 'requested' | 'reopened',
        startsOn: string,
      ): Promise<void> => {
        await dataSource.query(
          `INSERT INTO business_closures (business_id, kind, starts_on, ends_on, status, decided_at)
           VALUES ($1, $2, $3::date, $4::date, $5, $6)`,
          [
            businessId,
            kind,
            startsOn,
            kind === 'temporary' ? '2999-01-01' : null,
            status,
            status === 'requested' ? null : new Date(),
          ],
        );
      };
      await closure(closed, 'permanent', 'approved', '2026-01-01');
      await closure(asking, 'permanent', 'requested', '2026-01-01');
      await closure(later, 'permanent', 'approved', '2999-01-01');
      await closure(reopened, 'permanent', 'reopened', '2026-01-01');
      // A temporary closure is the hours engine's ("closed today"), not the feed's.
      await closure(pausing, 'temporary', 'approved', '2026-01-01');

      const candidates = await feedSource.candidates({ anchor: null, limit: 100 });
      const cards = await feedSource.cards(products);

      expect(new Set(candidates.map((row) => row.businessId))).toEqual(
        new Set([asking, later, reopened, pausing]),
      );
      expect(cards.has(products[0] ?? '')).toBe(false);
      expect(cards.size).toBe(4);
    });

    it('narrows to a category when one is asked for', async () => {
      const shop = await seedBusiness('shop');
      await seedProduct(shop, 'cafe-thing', { categoryId: CATEGORY });
      await seedProduct(shop, 'bar-thing', { categoryId: OTHER_CATEGORY });

      expect(
        await feedSource.candidates({ anchor: null, categoryId: OTHER_CATEGORY, limit: 100 }),
      ).toHaveLength(1);
    });

    // TASK-273: the kinds a visitor is shown are the ones with an eligible product.
    it('names the categories an eligible product is filed under, and no other', async () => {
      const shop = await seedBusiness('in-use-shop');
      const hidden = await seedBusiness('in-use-hidden', { status: 'suspended' });
      await seedProduct(shop, 'shown-thing', { categoryId: CATEGORY });
      await seedProduct(shop, 'draft-thing', { categoryId: OTHER_CATEGORY, status: 'draft' });
      await seedProduct(shop, 'bare-thing', { categoryId: OTHER_CATEGORY, withImage: false });
      await seedProduct(hidden, 'hidden-thing', { categoryId: OTHER_CATEGORY });

      expect(await feedSource.categoriesInUse()).toEqual([CATEGORY]);
    });

    // TASK-249: a root's subtree, as the masonry service resolves it.
    it('takes every category of a subtree when one is given', async () => {
      const shop = await seedBusiness('tree-shop');
      await seedProduct(shop, 'room-thing', { categoryId: CATEGORY });
      await seedProduct(shop, 'court-thing', { categoryId: OTHER_CATEGORY });

      expect(
        await feedSource.candidates({
          anchor: null,
          categoryId: CATEGORY,
          categoryIds: [CATEGORY, OTHER_CATEGORY],
          limit: 100,
        }),
      ).toHaveLength(2);
    });
  });

  describe('the radius, in real PostGIS', () => {
    it('bounds the pool to the anchor’s radius and measures the distance', async () => {
      const near = await seedBusiness('near-shop', { point: LONDON });
      const far = await seedBusiness('far-shop', { point: EDINBURGH });
      await seedProduct(near, 'nearby');
      await seedProduct(far, 'distant');

      const bounded = await feedSource.candidates({
        anchor: { ...LONDON, radiusKm: 50 },
        limit: 100,
      });

      expect(bounded.map((row) => row.businessId)).toEqual([near]);
      expect(bounded[0]?.distanceKm).toBeCloseTo(0, 1);
    });

    it('includes both when the radius reaches, with real distances', async () => {
      const near = await seedBusiness('near-shop', { point: LONDON });
      const far = await seedBusiness('far-shop', { point: EDINBURGH });
      await seedProduct(near, 'nearby');
      await seedProduct(far, 'distant');

      const wide = await feedSource.candidates({
        anchor: { ...LONDON, radiusKm: 1_000 },
        limit: 100,
      });
      const distances = wide.map((row) => row.distanceKm ?? 0).toSorted((a, b) => a - b);

      expect(wide).toHaveLength(2);
      // London to Edinburgh is roughly 530 km.
      expect(distances[1]).toBeGreaterThan(500);
      expect(distances[1]).toBeLessThan(560);
    });

    it('leaves the pool unbounded when the request resolved no position', async () => {
      const far = await seedBusiness('far-shop', { point: EDINBURGH });
      await seedProduct(far, 'distant');

      const unbounded = await feedSource.candidates({ anchor: null, limit: 100 });

      expect(unbounded).toHaveLength(1);
      expect(unbounded[0]?.distanceKm).toBeNull();
    });
  });

  describe('the signals', () => {
    it('reads the engagement sum from product_stats, and zero for a product with no row', async () => {
      const shop = await seedBusiness('shop');
      await seedProduct(shop, 'popular', { engagement: 42 });
      await seedProduct(shop, 'quiet');

      const candidates = await feedSource.candidates({ anchor: null, limit: 100 });
      const sums = candidates.map((row) => row.engagement).toSorted((a, b) => a - b);

      expect(sums).toEqual([0, 42]);
    });

    it('reads the card image’s width, and leaves it null when the image is not approved', async () => {
      const shop = await seedBusiness('shop');
      await seedProduct(shop, 'sharp', { imageWidth: 4_000 });
      await seedProduct(shop, 'blurry', { imageWidth: 300 });
      await dataSource.query(`UPDATE media SET status = 'pending' WHERE width = 300`);

      const candidates = await feedSource.candidates({ anchor: null, limit: 100 });
      const widths = candidates.map((row) => row.imageWidth);

      expect(widths).toContain(4_000);
      // Still a candidate — `products.images` names it — but with no width, so
      // it scores zero on quality rather than disappearing from the pool.
      expect(widths).toContain(null);
    });
  });

  describe('the featured console', () => {
    it('lists what holds paid placement, with the business that bought it', async () => {
      const shop = await seedBusiness('shop');
      await seedProduct(shop, 'live-featured', { featured: true });
      await seedProduct(shop, 'plain');

      const page = await feedSource.featured({ limit: 10, offset: 0 });

      expect(page.total).toBe(1);
      expect(page.items[0]?.name).toBe('live-featured');
      expect(page.items[0]?.businessName).toBe('shop');
      expect(page.items[0]?.status).toBe('active');
    });

    it('cannot show placement pointing at a product that is not live, because the database forbids one', async () => {
      /*
       * P20's `products_featured_check` — `NOT featured OR status = 'active'` —
       * is why this query needs no status filter and why the console can never
       * show money taken for a card nobody sees. Asserted here rather than
       * assumed: the *reason* the query is unfiltered is this constraint, and a
       * later prompt relaxing it would silently make the console wrong.
       */
      const shop = await seedBusiness('shop');
      const product = await seedProduct(shop, 'featured', { featured: true });

      await expect(
        dataSource.query(`UPDATE products SET status = 'archived' WHERE id = $1`, [product]),
      ).rejects.toThrow(/products_featured_check/u);
    });

    it('narrows to one business, and pages', async () => {
      const first = await seedBusiness('shop-one');
      const second = await seedBusiness('shop-two');
      await seedProduct(first, 'a', { featured: true });
      await seedProduct(first, 'b', { featured: true });
      await seedProduct(second, 'c', { featured: true });

      expect(await feedSource.featured({ businessId: first, limit: 10, offset: 0 })).toMatchObject({
        total: 2,
      });
      expect(await feedSource.featured({ limit: 2, offset: 2 })).toMatchObject({
        total: 3,
      });
      expect((await feedSource.featured({ limit: 2, offset: 2 })).items).toHaveLength(1);
    });
  });

  /*
   * -------------------------------------------------- the draft `HOME-4` opens
   */

  describe('event_drafts', () => {
    const USER = '00000000-0000-4000-8000-0000000000aa';

    it('refuses a second open draft for the same person, product and type', async () => {
      // Property 1 of the migration: the partial unique index is what makes a
      // repeated tap one row rather than a table that grows with the feed's
      // traffic.
      const shop = await seedBusiness('shop');
      const product = await seedProduct(shop, 'mug');
      const store = new EventDraftStore(dataSource);

      await store.insert({
        createdBy: USER,
        type: 'meetup',
        fromProductId: product,
        themeProductIds: [product],
        venueBusinessId: shop,
        categoryId: CATEGORY,
        currency: 'GBP',
      });

      await expect(
        store.insert({
          createdBy: USER,
          type: 'meetup',
          fromProductId: product,
          themeProductIds: [product],
          venueBusinessId: shop,
          categoryId: CATEGORY,
          currency: 'GBP',
        }),
      ).rejects.toThrow(/event_drafts_open_unique/u);
    });

    it('allows a second draft once the first has become an event', async () => {
      // The index is partial on `converted_event_id IS NULL` so that somebody
      // who ran a Date Event from a product in March can run another in April.
      const shop = await seedBusiness('shop');
      const product = await seedProduct(shop, 'mug');
      const store = new EventDraftStore(dataSource);

      const first = await store.insert({
        createdBy: USER,
        type: 'date',
        fromProductId: product,
        themeProductIds: [product],
        venueBusinessId: shop,
        categoryId: CATEGORY,
        currency: 'GBP',
      });
      await dataSource.query(
        `UPDATE event_drafts SET converted_event_id = gen_random_uuid() WHERE id = $1`,
        [first.id],
      );

      await expect(
        store.insert({
          createdBy: USER,
          type: 'date',
          fromProductId: product,
          themeProductIds: [product],
          venueBusinessId: shop,
          categoryId: CATEGORY,
          currency: 'GBP',
        }),
      ).resolves.toBeDefined();
    });

    it('refuses a draft with no theme at all', async () => {
      // Property 2. The whole point of the row is the Theme it carries.
      await expect(
        dataSource.query(
          `INSERT INTO event_drafts (created_by, type, from_product_id, theme_product_ids, currency)
           VALUES ($1, 'meetup', gen_random_uuid(), '{}'::uuid[], 'GBP')`,
          [USER],
        ),
      ).rejects.toThrow(/event_drafts_source_check/u);
    });

    it('refuses a type outside the catalogue’s two', async () => {
      // Property 4, written from `EVENT_DRAFT_TYPES` rather than by hand.
      await expect(
        dataSource.query(
          `INSERT INTO event_drafts (created_by, type, from_product_id, theme_product_ids, currency)
           VALUES ($1, 'party', gen_random_uuid(), ARRAY[gen_random_uuid()], 'GBP')`,
          [USER],
        ),
      ).rejects.toThrow(/event_drafts_type_check/u);
    });

    it('erases a person’s drafts and leaves everybody else’s', async () => {
      const shop = await seedBusiness('shop');
      const product = await seedProduct(shop, 'mug');
      const store = new EventDraftStore(dataSource);
      const other = '00000000-0000-4000-8000-0000000000bb';

      await Promise.all(
        [USER, other].map(async (owner) =>
          store.insert({
            createdBy: owner,
            type: 'meetup',
            fromProductId: product,
            themeProductIds: [product],
            venueBusinessId: shop,
            categoryId: CATEGORY,
            currency: 'GBP',
          }),
        ),
      );

      expect(await store.deleteForUser(USER)).toBe(1);
      expect(await store.allForUser(USER)).toEqual([]);
      expect(await store.allForUser(other)).toHaveLength(1);
    });
  });
});
