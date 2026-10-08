/**
 * A licence's per-minute limit, shared by its keys (ADR-172 §6).
 *
 * The public API's fixed one-minute window (ADR-118 §7): `INCR`, then `EXPIRE`
 * on the first hit. **Fails closed** — a call that cannot be counted cannot be
 * limited or billed, so an unreachable Redis is a 503 rather than an unmetered
 * free-for-all.
 */

import { Injectable } from '@nestjs/common';

import { InjectRedis } from '../../../../infra/redis/redis.decorators.js';
import { sdkRedisKeys } from '../sdk.constants.js';
import { SdkGatewayError, type SdkRedis } from '../sdk.types.js';

export interface SdkRateDecision {
  readonly limit: number;
  readonly remaining: number;
  readonly resetsAt: Date;
}

const WINDOW_MS = 60_000;

@Injectable()
export class SdkRateLimiterService {
  constructor(@InjectRedis('cache') private readonly redis: SdkRedis) {}

  /** @throws SdkGatewayError `rate_limited` past the limit, `unmetered` without Redis. */
  async take(licenceId: string, limit: number, now = new Date()): Promise<SdkRateDecision> {
    const minute = Math.floor(now.getTime() / WINDOW_MS);
    const resetsAt = new Date((minute + 1) * WINDOW_MS);
    const key = sdkRedisKeys.rate(licenceId, minute);
    let count: number;
    try {
      count = await this.redis.incr(key);
      // Two windows' worth, so clocks a few seconds apart across pods cannot expire a live window.
      if (count === 1) await this.redis.expire(key, 2 * (WINDOW_MS / 1000));
    } catch {
      throw new SdkGatewayError(
        'unmetered',
        'The call could not be counted, so it was not served.',
      );
    }
    if (count > limit) {
      throw new SdkGatewayError(
        'rate_limited',
        `This licence may make ${String(limit)} calls a minute.`,
        { limit, resetsAt: resetsAt.toISOString() },
      );
    }
    return { limit, remaining: Math.max(0, limit - count), resetsAt };
  }
}
