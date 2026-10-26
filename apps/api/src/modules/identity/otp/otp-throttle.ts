/**
 * "OTP rate-limited per phone/IP" — PDD §15, in two fixed-window counters.
 *
 * This is a *different* limit from the per-challenge resend cap, and both are
 * needed. The resend cap bounds one challenge; these bound a **number** and an
 * **origin** across every challenge, so that starting a fresh challenge does not
 * reset anything. Without them, "resend three times" becomes "start again" and
 * the SMS bill is unbounded — SMS pumping is a real fraud where the attacker's
 * revenue is the platform's SMS invoice.
 *
 * **Fixed window, not sliding**, for the reason `notification/pipeline/throttle.ts`
 * gives: a sliding window is a sorted set and a trim per check, a fixed window is
 * `INCR` plus one `EXPIRE`, and the cost — up to twice the limit across a
 * boundary — is invisible for a limit whose purpose is "not hundreds".
 *
 * **It fails closed.** The opposite of the notification throttle, and the same
 * as `FlagsService`. There, a failed check costs a delayed email; here it costs
 * real money to an attacker's benefit, and an unreachable Redis is exactly when
 * an attacker would like the ceiling to disappear. The failure is logged at
 * `error` and answers "throttled", so an operator sees it immediately rather
 * than reading it off an invoice.
 */

import { Injectable, Logger } from '@nestjs/common';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisCounter } from '../../../infra/redis/redis.types.js';
import { OTP_PREFIX } from '../identity.constants.js';

/** One rolling hour. Both ceilings are stated per hour in the catalogue. */
export const OTP_WINDOW_SECONDS = 3_600;

export interface OtpThrottleDecision {
  readonly allowed: boolean;
  /** Seconds until the window rolls over; only meaningful when refused. */
  readonly retryAfterSeconds: number;
}

const ALLOWED: OtpThrottleDecision = Object.freeze({ allowed: true, retryAfterSeconds: 0 });

/** The window a timestamp falls in, so the key expires with its own window. */
export function windowStart(now: number, windowSeconds: number): number {
  const windowMs = windowSeconds * 1_000;
  return Math.floor(now / windowMs) * windowMs;
}

@Injectable()
export class OtpThrottle {
  private readonly logger = new Logger(OtpThrottle.name);

  constructor(@InjectRedis('cache') private readonly redis: RedisCounter) {}

  /**
   * Count one message against a phone number.
   *
   * Keyed by the **blind index**, never the number itself — Redis holds no
   * encrypted columns, and a key named after a phone number is a phone number
   * in every snapshot.
   */
  async consumeForPhone(phoneIndex: string, limit: number): Promise<OtpThrottleDecision> {
    return this.consume(`${OTP_PREFIX.phone}:${phoneIndex}`, limit);
  }

  /**
   * TASK-173 · `RSVP-7`: count one email code against an address — by its
   * blind index, never the address, for the reason the phone counter gives.
   */
  async consumeForEmail(emailIndex: string, limit: number): Promise<OtpThrottleDecision> {
    return this.consume(`${OTP_PREFIX.email}:${emailIndex}`, limit);
  }

  /**
   * Count one message against an origin.
   *
   * Keyed by the **hashed** IP, for the same reason `user_devices.ip_hash` is:
   * PDD §15 keeps the platform able to tell two origins apart without the store
   * becoming a location history. A caller whose IP cannot be determined is
   * allowed through — an unidentifiable origin is not evidence of abuse, and the
   * per-phone ceiling still applies to it.
   */
  async consumeForIp(ipHash: string | null, limit: number): Promise<OtpThrottleDecision> {
    if (ipHash === null) return ALLOWED;
    return this.consume(`${OTP_PREFIX.ip}:${ipHash}`, limit);
  }

  private async consume(prefix: string, limit: number): Promise<OtpThrottleDecision> {
    const start = windowStart(Date.now(), OTP_WINDOW_SECONDS);
    const key = `${prefix}:${start}`;

    try {
      const count = await this.redis.incr(key);
      if (count === 1) await this.redis.expire(key, OTP_WINDOW_SECONDS);
      if (count <= limit) return ALLOWED;

      const remainingMs = await this.redis.pttl(key);
      return {
        allowed: false,
        retryAfterSeconds:
          remainingMs > 0 ? Math.ceil(remainingMs / 1_000) : secondsLeftInWindow(start),
      };
    } catch (error) {
      this.logger.error(
        'the OTP throttle could not be consulted and is refusing the request: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return { allowed: false, retryAfterSeconds: secondsLeftInWindow(start) };
    }
  }
}

function secondsLeftInWindow(start: number): number {
  return Math.max(1, Math.ceil((start + OTP_WINDOW_SECONDS * 1_000 - Date.now()) / 1_000));
}
