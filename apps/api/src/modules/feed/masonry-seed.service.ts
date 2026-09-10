/**
 * `masonry_seed:{region}:{date}` — PDD §7 point 1, in Redis.
 *
 * > "A per-region daily seed (`masonry_seed:{region}:{date}`) drives a
 * > deterministic shuffle so pagination is stable for a user within a day."
 *
 * The seed is the only random thing in the whole feed, and it is drawn **once
 * per region per window** rather than per request — which is the entire point.
 * Everything downstream is a pure function of it, so two readers in one region
 * see the same ordering, one reader's second page continues their first, and
 * "same seed → same order" is a property rather than a hope.
 *
 * ## `SET NX` is the concurrency control, and nothing else is needed
 *
 * Twenty API replicas can serve the first request of a region's day at once.
 * `SET key value EX ttl NX` makes exactly one of them the writer; the rest read
 * back what it wrote. No lock, no leader, no coordination — and the read-back
 * is what stops two replicas ordering the same region two ways for the rest of
 * the day.
 *
 * ## An unreachable Redis is a working feed, not a 500
 *
 * `infra/`'s first rule: boot never depends on a store being reachable, and a
 * store that goes away degrades the feature rather than the request. A seed
 * that cannot be stored falls back to the **date and region themselves** — a
 * value every replica derives identically without talking to anything, so the
 * feed stays deterministic and stays consistent across pods for as long as the
 * outage lasts. The one thing lost is unpredictability, which is a ranking
 * nicety; the alternative is a home page that 500s because a cache blinked.
 *
 * ## The window is configurable but the *key* is daily
 *
 * `feed.seed_rotation_hours` is the TTL, because `HOME-7` lists "randomization
 * seed" as an administrator's. The key still carries a UTC date, as PDD writes
 * it, so an operator who shortens the window gets a new seed under the same
 * day's key rather than a key nobody can name. A seed shorter than a day is
 * therefore a *rotation*, and a cursor issued against the old one keeps working
 * because the arranged order is cached under the seed itself — see
 * `feed-order.cache.ts`.
 */

import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { MASONRY_GLOBAL_REGION, masonrySeedKey } from '@jeiger/contracts';

import { InjectRedis } from '../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../infra/redis/redis.types.js';
import { ConfigStore } from '../config/config-store.service.js';
import { SEED_BYTES, SEED_TTL_SLACK_SECONDS } from './feed.constants.js';

@Injectable()
export class MasonrySeedService {
  private readonly logger = new Logger(MasonrySeedService.name);

  constructor(
    @InjectRedis('cache') private readonly cache: RedisKeyValue,
    private readonly config: ConfigStore,
  ) {}

  /**
   * The seed this region is ordering by right now.
   *
   * @param region an ISO-3166 alpha-2 country, or `global` when the request
   *   resolved none. Never a value the caller supplied — see the controller.
   * @param today  the UTC date, passed in so a test can move it and so two
   *   calls within one request cannot straddle midnight.
   */
  async seedFor(region: string, today: string): Promise<string> {
    const key = masonrySeedKey(region, today);

    try {
      const existing = await this.cache.get(key);
      if (existing !== null && existing.length > 0) return existing;

      const ttl = await this.ttlSeconds(region);
      const minted = randomBytes(SEED_BYTES).toString('hex');

      // `NX` loses when another replica got there first, and Redis answers
      // `null` rather than `OK`. Reading back is what keeps one region on one
      // ordering; minting locally on a lost race would give this pod its own.
      const won = await this.cache.set(key, minted, 'EX', ttl, 'NX');
      if (won === 'OK') return minted;

      return (await this.cache.get(key)) ?? minted;
    } catch (error) {
      this.logger.warn(
        `masonry seed for ${region} is unavailable; falling back to the deterministic one: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return fallbackSeed(region, today);
    }
  }

  /**
   * How long this region's seed lives.
   *
   * The configured rotation plus a little, so a seed does not expire in the
   * middle of the window it names: without the slack, a reader who started a
   * page at second 86 399 of a 24-hour window would get a new ordering for
   * their second page. The arranged order outlives its seed by design (see
   * `feed-order.cache.ts`), and this is the other half of that.
   *
   * A config read that throws leaves the whole call in the catch above, which
   * is the right place for it: without a rotation there is no seed to store.
   */
  private async ttlSeconds(region: string): Promise<number> {
    const hours = await this.config.get(
      'feed.seed_rotation_hours',
      region === MASONRY_GLOBAL_REGION ? {} : { region },
    );
    return hours * 3_600 + SEED_TTL_SLACK_SECONDS;
  }
}

/**
 * The seed to use when Redis cannot be reached.
 *
 * Derived from the two things every replica already knows, so an outage
 * degrades the feed to "the same order everywhere, deterministically" rather
 * than to "a different order per pod" — which would break pagination outright,
 * because a reader's second request lands on a different replica.
 */
export function fallbackSeed(region: string, today: string): string {
  return `fallback:${region}:${today}`;
}
