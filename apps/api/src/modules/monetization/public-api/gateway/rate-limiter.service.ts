/**
 * The tier's per-minute limit (feature map §39: "rate limits … per tier").
 *
 * A fixed one-minute window per application in Redis — `INCR` then `EXPIRE` on
 * the first hit, the OTP throttle's pattern (P11). A fixed window allows a burst
 * of twice the limit across a minute boundary; that is the price of one command
 * per call, and the tier's number is a contract about a minute, not a sliding
 * guarantee (ADR-118 §7).
 *
 * **Fails closed.** A call that cannot be counted cannot be limited *or* billed,
 * so an unreachable Redis is a 503 rather than an unmetered free-for-all.
 */

import { Injectable } from '@nestjs/common';

import { InjectRedis } from '../../../../infra/redis/redis.decorators.js';
import { redisKeys } from '../public-api.constants.js';
import { PublicApiRejectedError } from '../public-api.errors.js';
import type { PublicApiRedis } from '../public-api.types.js';

export interface RateDecision {
  readonly limit: number;
  readonly remaining: number;
  /** When the window resets. */
  readonly resetsAt: Date;
}

const WINDOW_MS = 60_000;

@Injectable()
export class RateLimiterService {
  constructor(@InjectRedis('cache') private readonly redis: PublicApiRedis) {}

  /** @throws PublicApiRejectedError `rate_limited` past the limit, `unmetered` without Redis. */
  async take(applicationId: string, limit: number, now = new Date()): Promise<RateDecision> {
    const minute = Math.floor(now.getTime() / WINDOW_MS);
    const resetsAt = new Date((minute + 1) * WINDOW_MS);
    const key = redisKeys.rate(applicationId, minute);
    let count: number;
    try {
      count = await this.redis.incr(key);
      // Two windows' worth, so a clock a few seconds apart across pods cannot
      // expire a live window.
      if (count === 1) await this.redis.expire(key, 2 * (WINDOW_MS / 1000));
    } catch {
      throw new PublicApiRejectedError('unmetered', 'The call could not be counted.');
    }
    if (count > limit) {
      throw new PublicApiRejectedError(
        'rate_limited',
        `This application may make ${String(limit)} calls a minute.`,
        { limit, resetsAt: resetsAt.toISOString() },
      );
    }
    return { limit, remaining: Math.max(0, limit - count), resetsAt };
  }
}
