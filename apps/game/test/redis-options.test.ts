/**
 * `REDIS_URL` → ioredis options (P59). The option that matters is the last one.
 */

import { describe, expect, it } from 'vitest';

import { redisOptionsFrom } from '../src/redis-options.js';

describe('redisOptionsFrom', () => {
  it('waits for a reconnect instead of failing commands — a Redis outage is not a crash', () => {
    expect(redisOptionsFrom('redis://127.0.0.1:6379').maxRetriesPerRequest).toBeNull();
  });

  it('carries host, port, credentials and database, decoded', () => {
    expect(redisOptionsFrom('redis://jeiger:p%40ss%3Aword@redis.data.svc:6380/2')).toEqual({
      host: 'redis.data.svc',
      port: 6380,
      username: 'jeiger',
      password: 'p@ss:word',
      db: 2,
      maxRetriesPerRequest: null,
    });
  });

  it('reads the password-only form the cluster uses, and defaults the port', () => {
    expect(redisOptionsFrom('redis://:local_dev_redis@redis')).toEqual({
      host: 'redis',
      port: 6379,
      password: 'local_dev_redis',
      maxRetriesPerRequest: null,
    });
  });

  it('turns rediss:// into TLS, and refuses anything else', () => {
    expect(redisOptionsFrom('rediss://redis:6379').tls).toEqual({});
    expect(() => redisOptionsFrom('http://redis:6379')).toThrow(/redis:\/\//u);
  });
});
