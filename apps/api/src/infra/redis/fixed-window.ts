/**
 * A fixed-window counter over the `cache` Redis role — the `InviteThrottle` and
 * `OtpThrottle` shape, stated once for the posting limits P50 adds
 * (`event.comment_rate_per_hour`, `group.discussion_rate_per_hour`).
 *
 * `INCR`, then `EXPIRE` on the first count, under a key that embeds the window
 * start: a counter whose key expires with its window needs no sweeper and
 * cannot drift. It counts attempts and gives nothing back.
 *
 * **It fails closed.** A posting limit that failed open is a spam run timed for
 * a Redis outage; somebody refused for its length posts afterwards.
 */

import type { RedisCounter } from './redis.types.js';

export interface FixedWindowDecision {
  readonly allowed: boolean;
  /** Seconds until the window rolls over; only meaningful when refused. */
  readonly retryAfterSeconds: number;
  /** True when Redis could not be consulted and the refusal is the fail-closed one. */
  readonly unavailable: boolean;
}

export async function consumeFixedWindow(
  redis: RedisCounter,
  input: {
    readonly prefix: string;
    readonly subject: string;
    readonly limit: number;
    readonly windowSeconds: number;
    readonly now?: number;
  },
): Promise<FixedWindowDecision> {
  const now = input.now ?? Date.now();
  const windowMs = input.windowSeconds * 1_000;
  const start = Math.floor(now / windowMs) * windowMs;
  const key = `${input.prefix}:${input.subject}:${start}`;
  const secondsLeft = Math.max(1, Math.ceil((start + windowMs - now) / 1_000));

  try {
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, input.windowSeconds);
    return count <= input.limit
      ? { allowed: true, retryAfterSeconds: 0, unavailable: false }
      : { allowed: false, retryAfterSeconds: secondsLeft, unavailable: false };
  } catch {
    return { allowed: false, retryAfterSeconds: secondsLeft, unavailable: true };
  }
}
