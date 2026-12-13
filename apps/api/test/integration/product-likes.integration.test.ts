/* oxlint-disable no-await-in-loop -- presses are sequential on purpose: each asserts the one before */
/**
 * Like, Wishlist and Rate as the viewer's own state, against a real PostgreSQL
 * and Redis (TASK-181 · `HOME-3`, PRD §12 q1292).
 *
 * `ProductActionService` over the real `product_likes` table, the real
 * collections and reviews (`QuickActionsService` → `CollectionService` /
 * `ReviewService` → their stores) and a real Redis for the daily like ceiling.
 * Cassandra, the queue and the product read are the unit fakes: the log's CQL
 * has its own suite, and what is proved here is what a fake cannot — the
 * insert's `ON CONFLICT`, the rollback that keeps a refused like from being
 * kept, the Redis counter that a repeat must not move, the collection row the
 * collections page reads, the scale `ReviewService` refuses, and the
 * migration's `down`.
 */

import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateMediaTables1789001000000 } from '../../src/migrations/1789001000000-CreateMediaTables.js';
import { CreateProfileTables1789001100000 } from '../../src/migrations/1789001100000-CreateProfileTables.js';
import { CreateBusinessTables1789001200000 } from '../../src/migrations/1789001200000-CreateBusinessTables.js';
import { CreateProductTables1789001300000 } from '../../src/migrations/1789001300000-CreateProductTables.js';
import { CreateSearchTables1789001400000 } from '../../src/migrations/1789001400000-CreateSearchTables.js';
import { CreateCollectionsAndReviews1789001500000 } from '../../src/migrations/1789001500000-CreateCollectionsAndReviews.js';
import { CollectionItemVariant1789018230000 } from '../../src/migrations/1789018230000-CollectionItemVariant.js';
import { CreateBusinessPageUpgrades1789006300000 } from '../../src/migrations/1789006300000-CreateBusinessPageUpgrades.js';
import { CreateReviewRecognition1789006900000 } from '../../src/migrations/1789006900000-CreateReviewRecognition.js';
import { CreateProductLikes1789012600000 } from '../../src/migrations/1789012600000-CreateProductLikes.js';
import { ProductActionService } from '../../src/modules/business/products/product-action.service.js';
import { ProductLikeStore } from '../../src/modules/business/products/product-like.store.js';
import { CollectionService } from '../../src/modules/content/collections/collection.service.js';
import { CollectionStore } from '../../src/modules/content/collections/collection.store.js';
import { QuickActionsService } from '../../src/modules/content/quick-actions.service.js';
import { ReviewAggregateService } from '../../src/modules/content/reviews/review-aggregate.service.js';
import { ReviewService } from '../../src/modules/content/reviews/review.service.js';
import { ReviewStore } from '../../src/modules/content/reviews/review.store.js';
import { ContentSubjectRegistry } from '../../src/modules/content/subjects/content-subject.registry.js';
import { fakeConfig } from '../modules/business/support/fakes.js';
import {
  ACTOR_PRINCIPAL,
  FakeCassandra,
  FakeQueue,
  productRow,
} from '../modules/business/support/product-fakes.js';
import {
  FakeCatalog,
  FakeCollectionEvents,
  FakeMediaLookup,
  FakeNotifications,
  FakeReviewEvents,
  FakeSubject,
} from '../modules/content/support/content-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const LIKED = '66666666-6666-4666-8666-666666666661';
const WISHED = '66666666-6666-4666-8666-666666666662';
const RATED = '66666666-6666-4666-8666-666666666663';
const UNTOUCHED = '66666666-6666-4666-8666-666666666664';
const OTHER_PRINCIPAL = { ...ACTOR_PRINCIPAL, id: '22222222-2222-4222-8222-222222222222' };

/** `ProductService` narrowed to the two reads the action service makes; every product live. */
class LiveProducts {
  async getPublic(id: string) {
    return productRow({ id, status: 'active' });
  }

  async get(id: string) {
    return productRow({ id, status: 'active' });
  }
}

describe('Like, Wishlist and Rate as state, on PostgreSQL and Redis (TASK-181)', () => {
  let dataSource: DataSource;
  let redis: Redis;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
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
      await new CreateBusinessTables1789001200000().up(runner);
      await new CreateBusinessPageUpgrades1789006300000().up(runner);
      await new CreateProductTables1789001300000().up(runner);
      await new CreateSearchTables1789001400000().up(runner);
      await new CreateCollectionsAndReviews1789001500000().up(runner);
      await new CollectionItemVariant1789018230000().up(runner);
      // `ReviewRow` declares the `recommendation_*` columns (the P69 rule).
      await new CreateReviewRecognition1789006900000().up(runner);
      await new CreateProductLikes1789012600000().up(runner);
    } finally {
      await runner.release();
    }

    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
  }, 180_000);

  afterAll(async () => {
    await redis?.quit();
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE product_likes, collection_items, collections, reviews, review_aggregates CASCADE',
    );
    await redis.flushdb();
  });

  function build(configOverrides: Record<string, unknown> = {}) {
    const config = fakeConfig(configOverrides);
    const subjects = new ContentSubjectRegistry();
    subjects.register(new FakeSubject('product'));

    const collectionStore = new CollectionStore(dataSource);
    const collections = new CollectionService(
      dataSource,
      collectionStore,
      config,
      subjects,
      new FakeNotifications() as never,
      new FakeCollectionEvents() as never,
    );
    const reviewStore = new ReviewStore(dataSource);
    const reviews = new ReviewService(
      dataSource,
      reviewStore,
      new ReviewAggregateService(reviewStore, config),
      config,
      subjects,
      new FakeCatalog() as never,
      new FakeNotifications() as never,
      new FakeReviewEvents() as never,
      new FakeMediaLookup() as never,
      undefined,
    );
    const content = new QuickActionsService(collections, collectionStore, reviews, reviewStore);
    const cassandra = new FakeCassandra();
    const likes = new ProductLikeStore(dataSource);
    const actions = new ProductActionService(
      cassandra as never,
      new FakeQueue() as never,
      redis as never,
      config,
      new LiveProducts() as never,
      {} as never,
      content,
      likes,
    );
    return { actions, cassandra, collections, likes };
  }

  /** What the daily like ceiling has spent today, across every key. */
  async function spent(): Promise<number> {
    const keys = await redis.keys('*');
    let total = 0;
    for (const key of keys) total += Number(await redis.get(key));
    return total;
  }

  const likeRows = async (): Promise<number> =>
    Number((await dataSource.query('SELECT count(*)::int AS n FROM product_likes'))[0].n);

  it('likes twice: one row, one charge of the ceiling, one log row', async () => {
    const { actions, cassandra } = build();

    await actions.setLike(LIKED, ACTOR_PRINCIPAL, 'GB', true);
    const again = await actions.setLike(LIKED, ACTOR_PRINCIPAL, 'GB', true);

    expect(again).toEqual({ liked: true, likeCount: 1 });
    expect(await likeRows()).toBe(1);
    expect(await spent()).toBe(1);
    expect(cassandra.batches).toHaveLength(1);
  });

  it('likes twice at once: still one row and one charge', async () => {
    const { actions } = build();

    await Promise.all([
      actions.setLike(LIKED, ACTOR_PRINCIPAL, null, true),
      actions.setLike(LIKED, ACTOR_PRINCIPAL, null, true),
    ]);

    expect(await likeRows()).toBe(1);
    expect(await spent()).toBe(1);
  });

  it('un-likes, then likes again: one row, and the new like spends the ceiling', async () => {
    const { actions } = build();

    await actions.setLike(LIKED, ACTOR_PRINCIPAL, null, true);
    expect(await actions.setLike(LIKED, ACTOR_PRINCIPAL, null, false)).toEqual({
      liked: false,
      likeCount: 0,
    });
    expect(await likeRows()).toBe(0);
    expect(await actions.setLike(LIKED, ACTOR_PRINCIPAL, null, false)).toEqual({
      liked: false,
      likeCount: 0,
    });

    expect(await actions.setLike(LIKED, ACTOR_PRINCIPAL, null, true)).toEqual({
      liked: true,
      likeCount: 1,
    });
    expect(await likeRows()).toBe(1);
    expect(await spent()).toBe(2);
  });

  it('keeps no row for a like the ceiling refused (the transaction rolls back)', async () => {
    const { actions } = build({ 'product.likes_per_user_per_day': 1 });

    await actions.setLike(LIKED, ACTOR_PRINCIPAL, null, true);
    await expect(actions.setLike(WISHED, ACTOR_PRINCIPAL, null, true)).rejects.toMatchObject({
      reason: 'rate_limited',
    });

    expect(await likeRows()).toBe(1);
    // A repeat of the like that landed is not a new like, so it is not refused.
    await expect(actions.setLike(LIKED, ACTOR_PRINCIPAL, null, true)).resolves.toEqual({
      liked: true,
      likeCount: 1,
    });
  });

  it('counts people', async () => {
    const { actions } = build();

    await actions.setLike(LIKED, ACTOR_PRINCIPAL, null, true);
    const second = await actions.setLike(LIKED, OTHER_PRINCIPAL, null, true);

    expect(second.likeCount).toBe(2);
  });

  it('adds to and removes from the Wishlist the collections page reads', async () => {
    const { actions, collections } = build();
    const wishlistItems = async () => {
      const mine = await collections.listMine(ACTOR_PRINCIPAL.id);
      const wishlist = mine.find((view) => view.collection.kind === 'wishlist');
      if (wishlist === undefined) throw new Error('no Wishlist');
      return (await collections.items(wishlist.collection.id, ACTOR_PRINCIPAL)).map(
        (item) => item.entityId,
      );
    };

    expect(await actions.setWishlist(WISHED, ACTOR_PRINCIPAL, null, true)).toEqual({
      wished: true,
      wishlistCount: 1,
    });
    await actions.setWishlist(WISHED, ACTOR_PRINCIPAL, null, true);
    expect(await wishlistItems()).toEqual([WISHED]);

    expect(await actions.setWishlist(WISHED, ACTOR_PRINCIPAL, null, false)).toEqual({
      wished: false,
      wishlistCount: 0,
    });
    expect(await wishlistItems()).toEqual([]);
    expect(await actions.setWishlist(WISHED, ACTOR_PRINCIPAL, null, false)).toEqual({
      wished: false,
      wishlistCount: 0,
    });
  });

  it('answers a mixed page in one call', async () => {
    const { actions } = build();
    await actions.setLike(LIKED, ACTOR_PRINCIPAL, null, true);
    await actions.setWishlist(WISHED, ACTOR_PRINCIPAL, null, true);
    await actions.rate(RATED, ACTOR_PRINCIPAL, null, 4);
    // Somebody else's state is not this viewer's.
    await actions.setLike(WISHED, OTHER_PRINCIPAL, null, true);
    await actions.rate(LIKED, OTHER_PRINCIPAL, null, 2);

    const page = await actions.viewerState(ACTOR_PRINCIPAL, [LIKED, WISHED, RATED, UNTOUCHED]);

    expect(page).toEqual({
      ratingScaleMax: 5,
      items: [
        { productId: LIKED, liked: true, wished: false, myRating: null },
        { productId: WISHED, liked: false, wished: true, myRating: null },
        { productId: RATED, liked: false, wished: false, myRating: 4 },
        { productId: UNTOUCHED, liked: false, wished: false, myRating: null },
      ],
    });
  });

  it('upserts the rating, and refuses one outside `review.rating_scale_max`', async () => {
    const { actions } = build({ 'review.rating_scale_max': 5 });

    await actions.rate(RATED, ACTOR_PRINCIPAL, null, 3);
    await actions.rate(RATED, ACTOR_PRINCIPAL, null, 5);
    await expect(actions.rate(RATED, ACTOR_PRINCIPAL, null, 6)).rejects.toMatchObject({
      reason: 'invalid',
    });

    const rows = await dataSource.query('SELECT rating FROM reviews WHERE entity_id = $1', [RATED]);
    expect(rows).toEqual([{ rating: 5 }]);
    expect((await actions.viewFor(RATED, ACTOR_PRINCIPAL)).myRating).toBe(5);
  });

  it('takes the scale from config, so a wider one is accepted', async () => {
    const { actions } = build({ 'review.rating_scale_max': 10 });

    await expect(actions.rate(RATED, ACTOR_PRINCIPAL, null, 8)).resolves.toEqual({ myRating: 8 });
    expect((await actions.viewerState(ACTOR_PRINCIPAL, [RATED])).ratingScaleMax).toBe(10);
  });

  it('erases and exports a person’s likes through the store', async () => {
    const { actions, likes } = build();
    await actions.setLike(LIKED, ACTOR_PRINCIPAL, null, true);
    await actions.setLike(LIKED, OTHER_PRINCIPAL, null, true);

    expect((await likes.likesBy(ACTOR_PRINCIPAL.id)).map((row) => row.productId)).toEqual([LIKED]);
    expect(await likes.deleteLikesBy(ACTOR_PRINCIPAL.id)).toBe(1);
    expect(await likes.count(LIKED)).toBe(1);
  });

  it('migrates down and up again', async () => {
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateProductLikes1789012600000().down(runner);
      expect(await runner.hasTable('product_likes')).toBe(false);
      await new CreateProductLikes1789012600000().up(runner);
      expect(await runner.hasTable('product_likes')).toBe(true);
    } finally {
      await runner.release();
    }
  });
});
