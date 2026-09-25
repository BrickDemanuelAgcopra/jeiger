/**
 * The slices of the Redis command surface this codebase actually uses.
 *
 * `ioredis`'s `Redis` type carries every command Redis has ever had. Depending
 * on it directly means a unit test has to construct — or cast to — that whole
 * surface just to assert that the event bus acknowledges a message. These
 * narrow ports are what the infra services declare, so a test supplies a
 * six-method fake and the compiler still checks the call sites.
 *
 * `test/infra/redis.types.test.ts` asserts that the real `Redis` satisfies
 * every port, so narrowing can never drift into "an interface nothing
 * implements".
 */

import type { Redis } from 'ioredis';

/** The full client. Only BullMQ, which takes ownership of a connection, needs it. */
export type RedisConnection = Redis;

/** Liveness. */
export interface RedisPinger {
  ping(): Promise<string>;
}

/**
 * The idempotency record store (`SET ... EX ... [NX]`, `GET`, `DEL`).
 *
 * One signature rather than two overloads: Redis answers `nil` instead of `OK`
 * when `NX` loses, and a caller that omits `NX` simply never sees the `null`.
 * Splitting them would make the interface impossible for a single-method fake
 * to implement, for no gain at the two call sites.
 */
export interface RedisKeyValue {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    secondsToken: 'EX',
    seconds: number,
    nx?: 'NX',
  ): Promise<'OK' | null>;
  del(key: string): Promise<number>;
}

/**
 * The configuration cache (`CFG-1`, `ConfigStore`).
 *
 * Separate from `RedisKeyValue` because the shapes genuinely differ: a config
 * read resolves up to four scopes at once, so it wants one `MGET` rather than
 * four round-trips, and a write invalidates by deleting a variable number of
 * keys. Folding `mget` into `RedisKeyValue` would force the idempotency
 * interceptor's fake to grow a method it never calls.
 *
 * `set` takes the `EX <seconds>` form: cache entries always expire, so a stale
 * value left by a lost invalidation heals on its own rather than persisting
 * until someone notices.
 */
export interface RedisMultiKeyValue {
  mget(...keys: string[]): Promise<(string | null)[]>;
  set(key: string, value: string, secondsToken: 'EX', seconds: number): Promise<'OK' | null>;
  del(...keys: string[]): Promise<number>;
}

/**
 * Fixed-window counters — the notification engine's throttle and frequency cap
 * (PDD §12, "throttle (Redis)").
 *
 * `incr` then `expire` rather than a Lua script: the two commands are pipelined
 * on one connection and the only interleaving that matters is two callers
 * racing on the *first* increment of a window, where both see a value that is
 * not 1 only if one of them already set the TTL. `pttl` is what lets a caller
 * tell a client how long it is throttled for without recomputing the window.
 */
export interface RedisCounter {
  incr(key: string): Promise<number>;
  /** @returns 1 when the TTL was set, 0 when the key no longer exists. */
  expire(key: string, seconds: number): Promise<number>;
  /** Milliseconds remaining, `-1` when unset and `-2` when the key is gone. */
  pttl(key: string): Promise<number>;
}

/**
 * The quota counter (`PLAN-2`, PDD §6: "quotas live in Redis").
 *
 * Wider than `RedisCounter` by exactly two commands, and both are load-bearing.
 * `decr` is what the entitlement interceptor calls when a handler throws after
 * its quota was consumed — the guard spends the allowance before the handler
 * runs, so a failed request must hand it back. `get` is what the nightly
 * reconciliation reads to write the durable `quotas` row.
 *
 * Not folded into `RedisCounter`: the notification throttle's fake would grow
 * two methods it never calls, which is the drift these narrow ports exist to
 * prevent.
 */
export interface RedisQuotaCounter extends RedisCounter {
  get(key: string): Promise<string | null>;
  decr(key: string): Promise<number>;
  /**
   * The dirty set. `sadd` on the first increment of a period, `spop` by the
   * nightly reconciliation.
   *
   * This is what lets the reconciliation write only the counters that actually
   * moved, rather than `SCAN`-ning a keyspace it shares with sessions, queues
   * and four other caches. The set is self-clearing: popping a member is what
   * marks it done.
   */
  sadd(key: string, ...members: string[]): Promise<number>;
  spop(key: string, count: number): Promise<string[]>;
  scard(key: string): Promise<number>;
}

/** One entry read back from a stream: its id and its flat field/value list. */
export type RedisStreamEntry = [id: string, fields: string[] | null];

/** What `XREADGROUP` returns under RESP2: one tuple per stream that had entries. */
export type RedisStreamReadReply = [key: string, entries: RedisStreamEntry[]][] | null;

/**
 * The stream commands the event bus issues (ADR-003).
 *
 * `xadd`, `xgroup` and `xautoclaim` are variadic in `ioredis` because Redis
 * accepts many optional tokens; they are declared here with the exact argument
 * lists the bus uses, which is stricter than the library's own typing.
 */
export interface RedisStreams {
  xadd(
    key: string,
    maxlenToken: 'MAXLEN',
    approximate: '~',
    count: number,
    id: '*',
    ...fieldsAndValues: string[]
  ): Promise<string | null>;
  xgroup(
    subcommand: 'CREATE',
    key: string,
    group: string,
    id: '$' | '0',
    mkstream: 'MKSTREAM',
  ): Promise<unknown>;
  xreadgroup(
    groupToken: 'GROUP',
    group: string,
    consumer: string,
    countToken: 'COUNT',
    count: number,
    blockToken: 'BLOCK',
    milliseconds: number,
    streamsToken: 'STREAMS',
    ...keysAndIds: string[]
  ): Promise<RedisStreamReadReply>;
  xack(key: string, group: string, id: string): Promise<number>;
  /**
   * Extended form: `XPENDING key group IDLE ms - + count`.
   * Each entry is `[id, consumer, idleMs, deliveryCount]`, which is the only
   * place Redis exposes a delivery count — and therefore the only way to tell a
   * message that is merely slow from one that is poison.
   */
  xpending(
    key: string,
    group: string,
    idleToken: 'IDLE',
    minIdleTime: number,
    start: '-',
    end: '+',
    count: number,
  ): Promise<unknown[]>;
  /** `XCLAIM key group consumer min-idle-time id` — takes ownership of one entry. */
  xclaim(
    key: string,
    group: string,
    consumer: string,
    minIdleTime: number,
    id: string,
  ): Promise<unknown[]>;
}

/**
 * A stream connection this process owns outright.
 *
 * `EventBusPublisher` needs one: Redis serves a connection's commands in order,
 * so an `XADD` issued on a connection a consumer blocks on waits for its
 * `XREADGROUP … BLOCK` to return. Its header carries the measurement. Since
 * PRD §12 q432 every `EventBusConsumer` owns one too, for the same reason.
 *
 * Narrow, like every other port here — three members, not ioredis's whole
 * surface — so a unit test supplies a small fake rather than a client.
 */
export interface RedisOwnedStreams extends RedisStreams {
  /** ioredis emits `error` on every failed reconnect; unhandled, it ends the process. */
  on(event: 'error', listener: (error: Error) => void): unknown;
  /** Lets in-flight commands finish, unlike `disconnect()`. */
  quit(): Promise<unknown>;
  /** Drops the socket at once, rejecting a parked `BLOCK` — how a consumer's loop is ended on shutdown. */
  disconnect(): void;
}

/**
 * A stream connection that can hand out an independent copy of itself.
 *
 * `duplicate()` rather than a second `new Redis(url, …)`: the options — the
 * URL, the password, the TLS settings, the key prefix — are configured in one
 * place (`redis.factory.ts`), and a copy that built its own would be a second
 * place for them to drift.
 */
export interface RedisDuplicableStreams extends RedisStreams {
  duplicate(): RedisOwnedStreams;
}

/**
 * Distinct counts without a list of who (`ANA-1` DAU/WAU/MAU, P89).
 *
 * A HyperLogLog answers "how many distinct members" to within about 1% and
 * cannot answer "was this member added" — which is the property that makes an
 * active-account count not a record of anybody's activity. `pfcount` over
 * several keys counts their union, so a week is seven daily keys, not an
 * eighth key to keep in step.
 */
export interface RedisHyperLogLog {
  pfadd(key: string, ...members: string[]): Promise<number>;
  pfcount(...keys: string[]): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
}

/** Everything the event bus needs from one connection. */
export type RedisEventBusClient = RedisStreams;

/** Ends the blocking read loop on shutdown without waiting for `BLOCK` to expire. */
export interface RedisDisconnectable {
  disconnect(): void;
}

/** A structural view of `Redis` wide enough for the bits of the codebase above. */
export type RedisLike = RedisPinger &
  RedisKeyValue &
  RedisMultiKeyValue &
  RedisCounter &
  RedisQuotaCounter &
  RedisHyperLogLog &
  RedisStreams &
  RedisDisconnectable;
