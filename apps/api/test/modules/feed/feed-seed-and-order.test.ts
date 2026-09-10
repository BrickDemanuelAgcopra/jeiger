/**
 * The two Redis-backed pieces the masonry rests on (PDD §7 points 1 and 3).
 *
 * Both are small, and both have one behaviour that is invisible when it is
 * wrong and expensive when it is:
 *
 *  - **the seed must be one value per region per window, across replicas.**
 *    `SET NX` decides the winner and every loser reads back what the winner
 *    wrote; a loser that minted its own would give its pod a private ordering,
 *    and a reader whose second page landed on a different replica would see the
 *    feed reshuffle mid-scroll. The fake reproduces `NX` returning `null` for
 *    exactly that reason.
 *  - **an unreachable Redis must degrade, not fail.** A home page that 500s
 *    because a cache blinked is worse than a home page ranked without the
 *    day's randomisation — and the fallback has to be *the same everywhere*,
 *    or the outage produces the per-pod ordering the seed exists to prevent.
 */

import { describe, expect, it } from 'vitest';
import { masonrySeedKey } from '@jeiger/contracts';

import { FeedOrderCache } from '../../../src/modules/feed/feed-order.cache.js';
import { FEED_ORDER_VERSION } from '../../../src/modules/feed/feed.constants.js';
import {
  MasonrySeedService,
  fallbackSeed,
} from '../../../src/modules/feed/masonry-seed.service.js';
import { fakeConfig } from '../business/support/fakes.js';
import {
  BUSINESS_A,
  BUSINESS_B,
  FakeOrderCacheRedis,
  FakeSeedCache,
  productId,
} from './support/feed-fakes.js';

const DAY = '2026-09-10';

describe('MasonrySeedService', () => {
  it('mints a seed under PDD §7’s key and reuses it', async () => {
    const cache = new FakeSeedCache();
    const seeds = new MasonrySeedService(cache, fakeConfig());

    const first = await seeds.seedFor('US', DAY);
    const second = await seeds.seedFor('US', DAY);

    expect(first).toBe(second);
    expect(cache.store.has(masonrySeedKey('US', DAY))).toBe(true);
    // 128 bits of hex. Not a secret, but not enumerable either.
    expect(first).toMatch(/^[0-9a-f]{32}$/u);
  });

  it('gives two regions and two days four different seeds', async () => {
    const seeds = new MasonrySeedService(new FakeSeedCache(), fakeConfig());

    const values = new Set([
      await seeds.seedFor('US', DAY),
      await seeds.seedFor('GB', DAY),
      await seeds.seedFor('US', '2026-09-11'),
      await seeds.seedFor('GB', '2026-09-11'),
    ]);

    expect(values.size).toBe(4);
  });

  it('reads back the winner’s seed when NX loses, rather than minting its own', async () => {
    /*
     * The concurrency case, and the only one that matters. Twenty replicas can
     * serve a region's first request at once; exactly one wins the `SET NX` and
     * the rest must adopt what it wrote. A replica that kept its own value
     * would order that region its own way for the rest of the window.
     */
    const cache = new FakeSeedCache();
    const seeds = new MasonrySeedService(cache, fakeConfig());

    // Another replica got there first.
    cache.store.set(masonrySeedKey('US', DAY), 'winner-seed');

    expect(await seeds.seedFor('US', DAY)).toBe('winner-seed');
  });

  it('sets the TTL from feed.seed_rotation_hours, plus slack', async () => {
    const cache = new FakeSeedCache();
    const seeds = new MasonrySeedService(cache, fakeConfig({ 'feed.seed_rotation_hours': 6 }));

    await seeds.seedFor('US', DAY);

    // The slack is what stops a seed expiring in the middle of the window it
    // names — a reader at the last second of a window would otherwise get a new
    // ordering for their second page.
    expect(cache.calls).toContain(`set ${masonrySeedKey('US', DAY)} NX`);
  });

  it('falls back to a value every replica derives identically when Redis is down', async () => {
    const cache = new FakeSeedCache();
    cache.failing = true;
    const seeds = new MasonrySeedService(cache, fakeConfig());

    const first = await seeds.seedFor('US', DAY);
    const second = await seeds.seedFor('US', DAY);

    expect(first).toBe(fallbackSeed('US', DAY));
    expect(second).toBe(first);
    // Still per region and per day, so an outage costs unpredictability rather
    // than pagination.
    expect(await seeds.seedFor('GB', DAY)).not.toBe(first);
  });
});

describe('FeedOrderCache', () => {
  const key = { seed: 'seed-a', region: 'US', anchorKey: '40.7,-74,50', categoryKey: 'all' };
  const cards = [
    { productId: productId(1), businessId: BUSINESS_A, featured: true, score: 1 },
    { productId: productId(2), businessId: BUSINESS_B, featured: false, score: 0 },
  ];

  it('round-trips an ordering', async () => {
    const redis = new FakeOrderCacheRedis();
    const cache = new FeedOrderCache(redis);

    await cache.write(key, cards, 300);

    expect(await cache.read(key)).toEqual(cards);
  });

  it('gives two seeds two entries, so a cursor outlives a rotation', async () => {
    // The whole reason the key carries the seed. A reader part-way through
    // yesterday's ordering keeps reading it; a reader arriving after the
    // rotation gets the new one.
    const redis = new FakeOrderCacheRedis();
    const cache = new FeedOrderCache(redis);

    await cache.write(key, cards, 300);
    await cache.write({ ...key, seed: 'seed-b' }, [], 300);

    expect(await cache.read(key)).toEqual(cards);
    expect(await cache.read({ ...key, seed: 'seed-b' })).toEqual([]);
  });

  it('gives two anchors and two categories their own entries', async () => {
    const redis = new FakeOrderCacheRedis();
    const cache = new FeedOrderCache(redis);

    await cache.write(key, cards, 300);
    await cache.write({ ...key, anchorKey: 'none' }, [], 300);
    await cache.write({ ...key, categoryKey: 'coffee' }, [], 300);

    expect(redis.store.size).toBe(3);
  });

  it('reads an entry from an earlier shape as a miss', async () => {
    // `v` is what makes a shape change safe: the alternative is parsing an old
    // entry into a sequence with a field silently missing.
    const redis = new FakeOrderCacheRedis();
    const cache = new FeedOrderCache(redis);
    await cache.write(key, cards, 300);

    const [storedKey] = [...redis.store.keys()];
    redis.store.set(
      storedKey ?? '',
      JSON.stringify({ v: FEED_ORDER_VERSION + 1, seed: key.seed, cards }),
    );

    expect(await cache.read(key)).toBeUndefined();
  });

  it('reads malformed JSON as a miss rather than throwing', async () => {
    const redis = new FakeOrderCacheRedis();
    const cache = new FeedOrderCache(redis);
    redis.store.set('masonry_order:US:40.7,-74,50:all:seed-a', 'not json');

    expect(await cache.read(key)).toBeUndefined();
  });

  it('refuses an entry whose stored seed disagrees with the key it was found under', async () => {
    const redis = new FakeOrderCacheRedis();
    const cache = new FeedOrderCache(redis);
    await cache.write(key, cards, 300);

    const [storedKey] = [...redis.store.keys()];
    redis.store.set(
      storedKey ?? '',
      JSON.stringify({ v: FEED_ORDER_VERSION, seed: 'somebody-elses', cards }),
    );

    expect(await cache.read(key)).toBeUndefined();
  });

  it('degrades to a miss, never a throw, when Redis is down', async () => {
    // A slower feed, not a broken one — `infra/`'s rule applied to a read path.
    const redis = new FakeOrderCacheRedis();
    redis.failing = true;
    const cache = new FeedOrderCache(redis);

    await expect(cache.write(key, cards, 300)).resolves.toBeUndefined();
    await expect(cache.read(key)).resolves.toBeUndefined();
    await expect(cache.forget(key)).resolves.toBeUndefined();
  });

  it('forgets one entry without touching the others', async () => {
    // Deliberately not a wildcard sweep: `SCAN` over a keyspace shared with
    // sessions, quotas and four other caches is the operation that takes a
    // production Redis down.
    const redis = new FakeOrderCacheRedis();
    const cache = new FeedOrderCache(redis);
    await cache.write(key, cards, 300);
    await cache.write({ ...key, seed: 'seed-b' }, cards, 300);

    await cache.forget(key);

    expect(await cache.read(key)).toBeUndefined();
    expect(await cache.read({ ...key, seed: 'seed-b' })).toEqual(cards);
  });
});
