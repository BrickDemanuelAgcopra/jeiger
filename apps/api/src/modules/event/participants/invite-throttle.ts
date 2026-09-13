/**
 * `EVT-6`'s "invite anti-spam": how many participants one organizer may add in
 * a day, across every event they run.
 *
 * The `OtpThrottle` shape — a fixed UTC-day window, `INCR` then `EXPIRE` on the
 * first count — for the reason that file gives: a counter per window whose key
 * expires with its window needs no sweeper and cannot drift.
 *
 * **It counts people, not requests.** The `invitation` throttle bucket on the
 * route already bounds how often somebody can call; this bounds how many
 * strangers' contact details one account can put into the platform, which is
 * the thing that makes a spam run expensive.
 *
 * **It counts attempts, and gives nothing back.** An add refused afterwards —
 * a duplicate, a full event — still spent a count. That errs toward refusal,
 * which is the direction an anti-spam ceiling should err, and it keeps the port
 * `RedisCounter` rather than widening it to `decr` for one caller.
 *
 * **It fails closed.** An organizer refused for the length of a Redis outage
 * adds their guests later; a throttle that failed open is a spam run timed for
 * an outage. The same posture `auth.otp_max_per_phone_per_hour` takes.
 *
 * The key names the organizer's account id, never a contact: Redis holds no
 * encrypted column, and a key named after an address is an address in every
 * snapshot.
 */

import { Injectable, Logger } from '@nestjs/common';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisCounter } from '../../../infra/redis/redis.types.js';
import { INVITE_THROTTLE_PREFIX, INVITE_WINDOW_SECONDS } from '../event.constants.js';

export interface InviteThrottleDecision {
  readonly allowed: boolean;
  /** Seconds until the window rolls over; only meaningful when refused. */
  readonly retryAfterSeconds: number;
}

@Injectable()
export class InviteThrottle {
  private readonly logger = new Logger(InviteThrottle.name);

  constructor(@InjectRedis('cache') private readonly redis: RedisCounter) {}

  /** Count one participant against an organizer's daily ceiling. */
  async consume(
    organizerId: string,
    limit: number,
    now: number = Date.now(),
  ): Promise<InviteThrottleDecision> {
    const windowMs = INVITE_WINDOW_SECONDS * 1_000;
    const start = Math.floor(now / windowMs) * windowMs;
    const key = `${INVITE_THROTTLE_PREFIX}:${organizerId}:${start}`;
    const secondsLeft = Math.max(1, Math.ceil((start + windowMs - now) / 1_000));

    try {
      const count = await this.redis.incr(key);
      if (count === 1) await this.redis.expire(key, INVITE_WINDOW_SECONDS);
      return count <= limit
        ? { allowed: true, retryAfterSeconds: 0 }
        : { allowed: false, retryAfterSeconds: secondsLeft };
    } catch (error) {
      this.logger.error(
        'the invite throttle could not be consulted and is refusing the request: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return { allowed: false, retryAfterSeconds: secondsLeft };
    }
  }
}
