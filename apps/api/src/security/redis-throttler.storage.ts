/**
 * The throttler's counters, in Redis, so a limit holds across pods
 * (TASK-109a2, ASVS 2.2.1).
 *
 * `@nestjs/throttler`'s own storage is a `Map` in each process. With api-core
 * scaling to twelve pods in production, the `auth` bucket's twenty a minute was
 * up to 240 a minute for one address — the gap `throttling.module.ts` had noted
 * since P04 and nothing had closed.
 *
 * ## One script, so the count and the block are one decision
 *
 * A fixed window per `(key, throttler)`: `INCR`, `PEXPIRE` on the first hit,
 * and once the count passes the limit a separate block key for
 * `blockDuration`. While the block key lives, a request is refused without
 * counting. The in-memory storage counts a sliding window; a fixed window can
 * let up to twice the limit through across a window boundary, which for a
 * credential-stuffing control is still the right order of magnitude and is
 * what every other counter here already is (`infra/redis/fixed-window.ts`).
 *
 * ## A Redis failure falls back to the old behaviour, not open or closed
 *
 * If the script cannot run, the call is answered by an in-process
 * `ThrottlerStorageService` — exactly the per-pod limit this replaces. Failing
 * open would make a Redis outage a window for a credential-stuffing run;
 * failing closed would make it an outage of sign-in, OTP and every other
 * throttled route at once. The fallback is logged once per outage.
 *
 * ## …and stops asking Redis for a moment after it fails
 *
 * A failed call costs ioredis's own retry and connect delay. Without a pause,
 * every `/auth`, OTP and `/games` request during an outage would pay it before
 * falling back. So after a failure the storage answers from the fallback for
 * {@link REDIS_RETRY_COOLDOWN_MS} without calling Redis, then tries again
 * (TASK-109a3, the prod operator's review of #46).
 */

import { Logger } from '@nestjs/common';
import { ThrottlerStorageService } from '@nestjs/throttler';
import type { ThrottlerStorage } from '@nestjs/throttler';

/** The slice of the client this needs: one `EVAL`. */
export interface RedisScriptRunner {
  eval(script: string, numberOfKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

/** What `ThrottlerStorage.increment` answers (the package does not export the type). */
export interface ThrottleRecord {
  readonly totalHits: number;
  readonly timeToExpire: number;
  readonly isBlocked: boolean;
  readonly timeToBlockExpire: number;
}

export const THROTTLE_KEY_PREFIX = 'throttle:v1';

/** How long a failure keeps the storage off Redis before it tries again. */
export const REDIS_RETRY_COOLDOWN_MS = 5_000;

/**
 * KEYS[1] the hit counter, KEYS[2] the block marker.
 * ARGV[1] ttl ms, ARGV[2] limit, ARGV[3] block duration ms.
 * Answers `{ hits, counterPttl, blockPttl }`; `blockPttl > 0` means refused.
 */
export const THROTTLE_SCRIPT = `
local blocked = redis.call('PTTL', KEYS[2])
if blocked > 0 then
  local hits = tonumber(redis.call('GET', KEYS[1]) or '0')
  return { hits, redis.call('PTTL', KEYS[1]), blocked }
end
local hits = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
if hits > tonumber(ARGV[2]) then
  redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
  return { hits, ttl, tonumber(ARGV[3]) }
end
return { hits, ttl, 0 }
`;

const seconds = (ms: number): number => Math.max(0, Math.ceil(ms / 1_000));

export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly fallback = new ThrottlerStorageService();
  private degraded = false;
  /** Until this instant (ms) the fallback answers without calling Redis. */
  private skipRedisUntil = 0;

  constructor(
    private readonly redis: RedisScriptRunner,
    private readonly now: () => number = Date.now,
  ) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottleRecord> {
    if (this.now() < this.skipRedisUntil) {
      return this.fallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }
    const base = `${THROTTLE_KEY_PREFIX}:${throttlerName}:${key}`;
    try {
      const answer = await this.redis.eval(
        THROTTLE_SCRIPT,
        2,
        `${base}:hits`,
        `${base}:block`,
        ttl,
        limit,
        blockDuration,
      );
      const [hits, counterPttl, blockPttl] = (answer as unknown[]).map(Number) as [
        number,
        number,
        number,
      ];
      if (this.degraded) {
        this.degraded = false;
        this.logger.log('Throttle counters are shared through Redis again.');
      }
      const isBlocked = blockPttl > 0;
      return {
        totalHits: hits,
        timeToExpire: seconds(counterPttl),
        isBlocked,
        timeToBlockExpire: isBlocked ? seconds(blockPttl) : 0,
      };
    } catch (error) {
      this.skipRedisUntil = this.now() + REDIS_RETRY_COOLDOWN_MS;
      if (!this.degraded) {
        this.degraded = true;
        this.logger.warn(
          `Redis is unavailable to the throttler; limits are per-pod until it returns (${
            error instanceof Error ? error.message : String(error)
          }).`,
        );
      }
      return this.fallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }
  }
}
