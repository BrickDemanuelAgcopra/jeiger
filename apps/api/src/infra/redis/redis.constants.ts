/**
 * The three Redis connections `apps/api` keeps open, and why they are three.
 *
 * PDD §5.1 gives Redis four jobs — sessions/OTP/quotas/rate limits, the masonry
 * seed and entitlement cache, BullMQ, and (ADR-003) the domain event streams.
 * Those have incompatible connection requirements, and sharing one socket
 * between them is a well-known way to lose messages:
 *
 *  - **cache** — short request/response commands. It wants `maxRetriesPerRequest`
 *    bounded so a Redis outage surfaces as a fast failure the caller can turn
 *    into a 503, rather than a request that hangs until the client gives up.
 *  - **queue** — BullMQ *requires* `maxRetriesPerRequest: null`; it throws at
 *    construction otherwise, because its own blocking `BRPOPLPUSH` loop must not
 *    be aborted by the client's retry accounting.
 *  - **streams** — the event bus parks on `XREADGROUP … BLOCK`. A blocking read
 *    occupies the connection for its whole duration, so anything else issued on
 *    the same socket would wait behind it. It also needs the unbounded retry
 *    setting for the same reason BullMQ does.
 *
 * Splitting them costs three sockets and buys the property that a slow consumer
 * can never delay a cache read.
 */

/** Which of the three connections a consumer wants. */
export type RedisRole = 'cache' | 'queue' | 'streams';

export const REDIS_ROLES = ['cache', 'queue', 'streams'] as const satisfies readonly RedisRole[];

/**
 * DI tokens, one per role.
 *
 * Symbols rather than strings so no other provider can collide with them by
 * accident, and so the token cannot be constructed from user input.
 */
export const REDIS_TOKENS = {
  cache: Symbol('REDIS_CACHE'),
  queue: Symbol('REDIS_QUEUE'),
  streams: Symbol('REDIS_STREAMS'),
} as const satisfies Record<RedisRole, symbol>;

/**
 * `CLIENT SETNAME` value, so `CLIENT LIST` on a production Redis says which of
 * a pod's connections is which. Free to set, and the first thing anyone wants
 * when a connection count looks wrong.
 */
export function redisConnectionName(role: RedisRole, serviceName: string): string {
  return `${serviceName}:${role}`;
}
