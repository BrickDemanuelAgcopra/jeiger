/**
 * The arranged ordering of one region's masonry, cached in Redis.
 *
 * This is what makes PDD §7's cursor work. The feed ranks and arranges a whole
 * pool **once**, stores the resulting sequence, and pages by position in it —
 * so:
 *
 *  - the featured interleave and the "never adjacent from the same business"
 *    rule hold *across page boundaries*, which they cannot if each page is
 *    arranged on its own (1-in-6 would become 1-in-6-per-page);
 *  - a reader's second page continues their first exactly, with no gap and no
 *    repeat, because the sequence did not move under them;
 *  - `feed.max_ranked_items` products are ranked per region per window rather
 *    than per request, which is what the k6 pagination baseline measures.
 *
 * ## Keyed by the seed, not by the day
 *
 * The key carries the seed itself, so an ordering **outlives the seed that made
 * it**. A reader who started scrolling before a rotation keeps reading their
 * own ordering — their cursor names that seed, and the entry is still there —
 * while a reader arriving after it gets the new one. Keying by date instead
 * would reshuffle mid-scroll for everyone at the same instant, which is the
 * one thing PDD §7's "stable for a user within a day" rules out.
 *
 * The anchor and the category are in the key for a duller reason: they change
 * which products are in the pool and how near they are, so two requests with
 * different ones are two different orderings and must not share an entry.
 *
 * ## An unreachable Redis is a slower feed, not a broken one
 *
 * Every method swallows. A miss on read means "rank it again", which is what a
 * cold cache means anyway; a failure on write means the next request pays the
 * same cost. The caller never learns the difference, and a home page does not
 * 500 because a cache blinked — `infra/`'s rule, applied to a read path.
 *
 * ## Size
 *
 * One entry is `feed.max_ranked_items` × roughly fifty bytes — about 50 kB at
 * the shipped thousand — held for `feed.order_cache_seconds` per distinct
 * region, anchor and category. Stored as one JSON string rather than a Redis
 * list because the whole sequence is read at once (to find the cursor's
 * position) and because `RedisMultiKeyValue` is the port `ConfigStore` and
 * `FlagsService` already use; a list would mean widening the narrow port for a
 * read that is a single `GET` either way.
 */

import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import { InjectRedis } from '../../infra/redis/redis.decorators.js';
import type { RedisMultiKeyValue } from '../../infra/redis/redis.types.js';
import { FEED_ORDER_KEY_PREFIX, FEED_ORDER_VERSION } from './feed.constants.js';

/** One position in the arranged ordering. */
export interface OrderedCard {
  readonly productId: string;
  readonly businessId: string;
  readonly featured: boolean;
  readonly score: number;
}

/**
 * The stored form.
 *
 * `v` is what makes a shape change safe: an entry written by an earlier build
 * fails the schema, reads as a miss, and is rebuilt — rather than being parsed
 * into a sequence with a field missing. `ConfigStore`'s cache entries carry the
 * same field for the same reason.
 */
const StoredOrderSchema = z
  .object({
    v: z.literal(FEED_ORDER_VERSION),
    seed: z.string().min(1),
    cards: z.array(
      z
        .object({
          productId: z.string().min(1),
          businessId: z.string().min(1),
          featured: z.boolean(),
          score: z.number(),
        })
        .strict(),
    ),
  })
  .strict();

/** What identifies one ordering. Every field changes the pool or its ranking. */
export interface FeedOrderKey {
  readonly seed: string;
  readonly region: string;
  /** The resolved place the proximity term measures from, or `none`. */
  readonly anchorKey: string;
  /** The category filter, or `all`. */
  readonly categoryKey: string;
}

@Injectable()
export class FeedOrderCache {
  private readonly logger = new Logger(FeedOrderCache.name);

  constructor(@InjectRedis('cache') private readonly cache: RedisMultiKeyValue) {}

  async read(key: FeedOrderKey): Promise<OrderedCard[] | undefined> {
    try {
      const [raw] = await this.cache.mget(redisKey(key));
      if (raw === null || raw === undefined) return undefined;

      const parsed = StoredOrderSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return undefined;

      // The seed is in the key, so this can only differ after a hash collision
      // or a hand-edited entry. Checking costs nothing and the alternative is
      // serving one seed's ordering under another's cursor.
      if (parsed.data.seed !== key.seed) return undefined;

      return parsed.data.cards;
    } catch (error) {
      this.logger.debug?.(
        `masonry order cache read failed: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return undefined;
    }
  }

  async write(key: FeedOrderKey, cards: readonly OrderedCard[], ttlSeconds: number): Promise<void> {
    try {
      await this.cache.set(
        redisKey(key),
        JSON.stringify({ v: FEED_ORDER_VERSION, seed: key.seed, cards }),
        'EX',
        ttlSeconds,
      );
    } catch (error) {
      this.logger.debug?.(
        `masonry order cache write failed: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * Drop one region's cached orderings — what an administrator's rule change
   * needs.
   *
   * Best-effort and **not** a wildcard sweep: `KEYS`/`SCAN` over a keyspace
   * shared with sessions, quotas and four other caches is the operation that
   * takes a production Redis down, and the entries expire on their own within
   * `feed.order_cache_seconds` anyway. So `/admin/feed/rules` reports how soon
   * a change becomes visible rather than pretending it is instant, and this
   * method exists for the tests and for a targeted invalidation.
   */
  async forget(key: FeedOrderKey): Promise<void> {
    try {
      await this.cache.del(redisKey(key));
    } catch {
      // Nothing to do: the entry expires by itself.
    }
  }
}

function redisKey(key: FeedOrderKey): string {
  return `${FEED_ORDER_KEY_PREFIX}:${key.region}:${key.anchorKey}:${key.categoryKey}:${key.seed}`;
}
