/**
 * A viewer's ranked candidate ordering, cached (P65 · `DATE-2`; PDD §10
 * "Redis-cached page"; ADR-073 §6). The `FeedOrderCache` shape.
 *
 * The key carries the viewer, the seed and a fingerprint of everything that
 * decided the ordering (filters, weights, pool size), so a changed preference
 * is a different key rather than a stale hit. Every method swallows: a cache
 * blink is a recomputed page, never a failed one — and because the ordering
 * is a deterministic function of the seed, a recomputation is the *same*
 * page. No `KEYS`/`SCAN` invalidation; entries expire
 * (`dating.candidate_cache_seconds`), and exclusions are applied on read.
 */

import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { DatingCandidateSchema, type DatingCandidate } from '@jeiger/contracts';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';

export const CANDIDATE_CACHE_PREFIX = 'dating_candidates';
export const CANDIDATE_CACHE_VERSION = 1;

const StoredOrderSchema = z
  .object({
    v: z.literal(CANDIDATE_CACHE_VERSION),
    seed: z.string().min(1),
    items: z.array(DatingCandidateSchema),
  })
  .strict();

export interface CandidateCacheKey {
  readonly viewerId: string;
  readonly seed: string;
  readonly fingerprint: string;
}

@Injectable()
export class CandidateCache {
  private readonly logger = new Logger(CandidateCache.name);

  constructor(@InjectRedis('cache') private readonly cache: RedisKeyValue) {}

  async read(key: CandidateCacheKey): Promise<DatingCandidate[] | undefined> {
    try {
      const raw = await this.cache.get(redisKey(key));
      if (raw === null) return undefined;
      const parsed = StoredOrderSchema.safeParse(JSON.parse(raw));
      if (!parsed.success || parsed.data.seed !== key.seed) return undefined;
      return parsed.data.items;
    } catch (error) {
      this.logger.debug(
        `candidate cache read failed; recomputing: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return undefined;
    }
  }

  async write(
    key: CandidateCacheKey,
    items: readonly DatingCandidate[],
    ttlSeconds: number,
  ): Promise<void> {
    try {
      await this.cache.set(
        redisKey(key),
        JSON.stringify({ v: CANDIDATE_CACHE_VERSION, seed: key.seed, items }),
        'EX',
        ttlSeconds,
      );
    } catch (error) {
      this.logger.debug(
        `candidate cache write failed; the next page recomputes: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

export function redisKey(key: CandidateCacheKey): string {
  return `${CANDIDATE_CACHE_PREFIX}:${key.viewerId}:${key.seed}:${key.fingerprint}`;
}
