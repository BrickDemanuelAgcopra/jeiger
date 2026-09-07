/**
 * Builds the ioredis options for one connection role.
 *
 * Pure and exported so the per-role differences described in
 * `redis.constants.ts` are asserted by a unit test rather than trusted.
 */

import type { RedisOptions } from 'ioredis';

import { redisConnectionName, type RedisRole } from './redis.constants.js';

/**
 * Reconnection backoff: 100ms, 200ms, 400ms … capped at 5s.
 *
 * Capped rather than unbounded because a pod that has been disconnected for an
 * hour should still notice Redis coming back within seconds, and jittered
 * because every pod in a deployment loses the connection at the same instant
 * and would otherwise reconnect in lockstep.
 */
export function redisRetryStrategy(attempt: number): number {
  const backoff = Math.min(100 * 2 ** Math.min(attempt, 6), 5_000);
  return backoff + Math.floor(Math.random() * 100);
}

export function redisOptionsFor(role: RedisRole, serviceName: string): RedisOptions {
  const shared: RedisOptions = {
    connectionName: redisConnectionName(role, serviceName),
    retryStrategy: redisRetryStrategy,
    // Boot must not depend on Redis being reachable (see `infra.module.ts`):
    // commands issued before the socket is up are queued, not rejected.
    enableOfflineQueue: true,
    // The default also auto-pipelines, but saying so keeps the property in
    // review when someone changes these options.
    enableAutoPipelining: true,
  };

  if (role === 'cache') {
    // Bounded, so an outage becomes a failed command and then a 503, instead of
    // a request that occupies a worker until the client times out.
    return { ...shared, maxRetriesPerRequest: 3 };
  }

  // BullMQ and the blocking XREADGROUP loop both require the unbounded setting.
  return { ...shared, maxRetriesPerRequest: null };
}
