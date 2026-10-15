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

/**
 * After a Sentinel failover, reconnect a socket that is still talking to the
 * demoted node (TASK-108w).
 *
 * `redis-haproxy` routes *new* connections to the new master, but a socket
 * opened before the failover stays on the old one, now a replica, and every
 * write on it answers `-READONLY`. ioredis never reconnects on its own, because
 * the socket is healthy. On staging rc.7 every consumer group logged "Read loop
 * error: READONLY …" thousands of times, and BullMQ did the same, until the
 * pods were restarted.
 *
 * `2` means disconnect, reconnect, and resend the command that failed, so the
 * caller sees the reply from the new master and not the error. Only READONLY
 * qualifies. Any other error is the command's own answer, and reconnecting on
 * it would turn an ordinary `WRONGTYPE` into a reconnect storm. `false`, not
 * `0`, because the ioredis type allows `boolean | 1 | 2`.
 */
export function redisReconnectOnError(error: Error): false | 2 {
  return error.message.startsWith('READONLY') ? 2 : false;
}

export function redisOptionsFor(role: RedisRole, serviceName: string): RedisOptions {
  const shared: RedisOptions = {
    connectionName: redisConnectionName(role, serviceName),
    retryStrategy: redisRetryStrategy,
    // Copied by `duplicate()`, which spreads `this.options`, so the event bus's
    // per-consumer connections and BullMQ's blocking clients (`ioredis-client.js`
    // duplicates the connection it is given) carry it too. The unit test checks
    // a duplicate.
    reconnectOnError: redisReconnectOnError,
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
