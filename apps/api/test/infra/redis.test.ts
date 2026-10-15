/**
 * The Redis connection policy and the health indicator.
 *
 * The per-role option differences are not cosmetic: BullMQ throws at
 * construction if its connection has a bounded `maxRetriesPerRequest`, and the
 * blocking `XREADGROUP` loop needs the same setting for the same reason. A
 * cache connection with the unbounded setting, on the other hand, turns a Redis
 * outage into requests that hang instead of failing.
 */

import { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';

import {
  redisConnectionName,
  REDIS_ROLES,
  REDIS_TOKENS,
} from '../../src/infra/redis/redis.constants.js';
import {
  redisOptionsFor,
  redisReconnectOnError,
  redisRetryStrategy,
} from '../../src/infra/redis/redis.factory.js';
import { RedisHealthIndicator } from '../../src/infra/redis/redis.health.js';
import type { RedisPinger } from '../../src/infra/redis/redis.types.js';
import { healthIndicatorService } from './support/health.js';

describe('redis roles', () => {
  it('has one token per role and no duplicates', () => {
    const tokens = REDIS_ROLES.map((role) => REDIS_TOKENS[role]);

    expect(new Set(tokens).size).toBe(REDIS_ROLES.length);
  });

  it('names a connection so CLIENT LIST identifies it', () => {
    expect(redisConnectionName('streams', 'jeiger-api-core')).toBe('jeiger-api-core:streams');
  });
});

describe('redisOptionsFor', () => {
  it('bounds retries on the cache connection so an outage fails fast', () => {
    expect(redisOptionsFor('cache', 'svc').maxRetriesPerRequest).toBe(3);
  });

  it.each(['queue', 'streams'] as const)(
    'leaves retries unbounded on the %s connection',
    (role) => {
      // BullMQ requires exactly this; a blocking XREADGROUP needs it too.
      expect(redisOptionsFor(role, 'svc').maxRetriesPerRequest).toBeNull();
    },
  );

  it('queues commands issued before the socket is up, so boot never depends on Redis', () => {
    for (const role of REDIS_ROLES) {
      expect(redisOptionsFor(role, 'svc').enableOfflineQueue).toBe(true);
    }
  });
});

describe('redisReconnectOnError', () => {
  it('reconnects and resends on READONLY, so a socket left on a demoted master recovers', () => {
    expect(
      redisReconnectOnError(new Error("READONLY You can't write against a read only replica.")),
    ).toBe(2);
  });

  it.each([
    'WRONGTYPE Operation against a key holding the wrong kind of value',
    'NOGROUP No such key or consumer group',
    'ERR something READONLY-looking further in',
    'readonly lower case is not the server reply',
    'UNBLOCKED force unblock from blocking operation',
  ])('leaves the connection alone on %j', (message) => {
    expect(redisReconnectOnError(new Error(message))).toBe(false);
  });

  it.each(REDIS_ROLES)('is set on the %s connection', (role) => {
    expect(redisOptionsFor(role, 'svc').reconnectOnError).toBe(redisReconnectOnError);
  });

  it('survives duplicate(), which the event bus and BullMQ use for their blocking clients', () => {
    const shared = new Redis({ ...redisOptionsFor('streams', 'svc'), lazyConnect: true });
    const duplicate = shared.duplicate();

    expect(duplicate.options.reconnectOnError).toBe(redisReconnectOnError);
    duplicate.disconnect();
    shared.disconnect();
  });
});

describe('redisRetryStrategy', () => {
  it('backs off exponentially', () => {
    // Jitter is up to 100ms, so compare floors rather than exact values.
    expect(Math.floor(redisRetryStrategy(1) / 100)).toBeGreaterThanOrEqual(2);
    expect(redisRetryStrategy(4)).toBeGreaterThan(redisRetryStrategy(1));
  });

  it('caps the delay, so a long outage is still noticed within seconds of recovery', () => {
    expect(redisRetryStrategy(50)).toBeLessThanOrEqual(5_100);
  });

  it('jitters, so a fleet does not reconnect in lockstep', () => {
    const delays = new Set(Array.from({ length: 40 }, () => redisRetryStrategy(3)));

    expect(delays.size).toBeGreaterThan(1);
  });
});

describe('RedisHealthIndicator', () => {
  it('is up when PING answers PONG', async () => {
    const redis: RedisPinger = { ping: vi.fn().mockResolvedValue('PONG') };

    await expect(
      new RedisHealthIndicator(redis, healthIndicatorService()).check(),
    ).resolves.toEqual({ redis: expect.objectContaining({ status: 'up' }) });
  });

  it('is down when PING answers anything else', async () => {
    const redis: RedisPinger = { ping: vi.fn().mockResolvedValue('LOADING') };

    await expect(
      new RedisHealthIndicator(redis, healthIndicatorService()).check(),
    ).resolves.toEqual({ redis: expect.objectContaining({ status: 'down' }) });
  });

  it('is down when the connection rejects', async () => {
    const redis: RedisPinger = { ping: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) };

    await expect(
      new RedisHealthIndicator(redis, healthIndicatorService()).check(),
    ).resolves.toEqual({ redis: expect.objectContaining({ status: 'down' }) });
  });
});
