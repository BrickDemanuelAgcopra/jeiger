/**
 * Readiness for Redis (PDD §5.1).
 *
 * Pings the *cache* connection only. All three connections address the same
 * server, so three pings would report one fact three times and triple the cost
 * of a probe the kubelet runs every few seconds.
 */

import { Injectable } from '@nestjs/common';
import { HealthIndicatorService, type HealthCheckAttempt } from '@nestjs/terminus';

import { STORE_HEALTH_CACHE_MS, STORE_HEALTH_TIMEOUT_MS } from '../health-timeouts.js';
import { InjectRedis } from './redis.decorators.js';
import type { RedisPinger } from './redis.types.js';

@Injectable()
export class RedisHealthIndicator {
  constructor(
    @InjectRedis('cache') private readonly redis: RedisPinger,
    private readonly health: HealthIndicatorService,
  ) {}

  check(): HealthCheckAttempt<'redis'> {
    return this.health
      .check('redis')
      .attempt(async () => {
        const reply = await this.redis.ping();
        if (reply !== 'PONG') {
          throw new Error(`PING answered ${reply}, expected PONG`);
        }
      })
      .withTimeout(STORE_HEALTH_TIMEOUT_MS)
      .cacheFor(STORE_HEALTH_CACHE_MS);
  }
}
