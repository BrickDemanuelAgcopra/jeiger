/**
 * Step 9 of PDD §12: "throttle (Redis)".
 *
 * Two limits, both fixed-window counters, both here because they are the same
 * mechanism pointed at different keys:
 *
 *  - the **throttle** (`throttle_json`) caps how fast one template may send
 *    across every recipient. It protects the provider quota and the sending
 *    domain from a bad loop or a mass import.
 *  - the **frequency cap** (`frequency_cap`) caps how often one recipient may
 *    receive one template. A throttle of 1 000/hour still lets one unlucky user
 *    receive a thousand of them.
 *
 * **Fixed window, not sliding.** A sliding window needs a sorted set per key and
 * a trim on every check; a fixed window is `INCR` plus one `EXPIRE`. The cost is
 * that twice the limit can pass across a window boundary — which for "do not
 * spend a month's quota in a minute" and "do not send this user forty digests"
 * is a difference nobody can perceive, and not worth a Lua script and a sorted
 * set on the delivery path.
 *
 * **A Redis failure lets the message through.** The opposite of the flags
 * module, and deliberately: a flag exists to keep something hidden, so its safe
 * direction is off, while a throttle exists to protect a provider from a burst,
 * and failing it closed would mean a Redis blip silently stops every
 * verification email in the system. The counter is a guard rail, not a gate; it
 * is logged at `warn` when it cannot be consulted.
 */

import { Logger } from '@nestjs/common';
import type { FrequencyCap, ThrottleRule } from '@jeiger/contracts';

import type { RedisCounter } from '../../../infra/redis/redis.types.js';
import { FREQUENCY_CAP_KEY_PREFIX, THROTTLE_KEY_PREFIX } from '../notification.constants.js';
import { windowStart } from './delay-policy.js';

const MINUTE_MS = 60_000;

export interface ThrottleDecision {
  readonly allowed: boolean;
  /** The count after this attempt, or `undefined` when Redis could not answer. */
  readonly count?: number | undefined;
}

const ALLOWED: ThrottleDecision = Object.freeze({ allowed: true });

/** `notif:throttle:v1:<template>:<channel>:<windowStart>`. */
export function throttleKey(templateKey: string, channel: string, start: number): string {
  return `${THROTTLE_KEY_PREFIX}:${templateKey}:${channel}:${start}`;
}

/** `notif:cap:v1:<template>:<channel>:<recipient>:<windowStart>`. */
export function frequencyCapKey(
  templateKey: string,
  channel: string,
  recipientKey: string,
  start: number,
): string {
  return `${FREQUENCY_CAP_KEY_PREFIX}:${templateKey}:${channel}:${recipientKey}:${start}`;
}

export class ThrottleGate {
  private readonly logger = new Logger(ThrottleGate.name);

  constructor(private readonly redis: RedisCounter) {}

  /** The template-wide rate limit. `null` means unthrottled. */
  async allowTemplate(
    rule: ThrottleRule,
    parts: { readonly templateKey: string; readonly channel: string },
    now: number,
  ): Promise<ThrottleDecision> {
    if (rule === null) return ALLOWED;
    const start = windowStart(now, rule.windowMinutes);
    return this.consume(
      throttleKey(parts.templateKey, parts.channel, start),
      rule.maxPerWindow,
      rule.windowMinutes,
    );
  }

  /** The per-recipient cap. `null` means uncapped. */
  async allowRecipient(
    cap: FrequencyCap,
    parts: {
      readonly templateKey: string;
      readonly channel: string;
      readonly recipientKey: string;
    },
    now: number,
  ): Promise<ThrottleDecision> {
    if (cap === null) return ALLOWED;
    const start = windowStart(now, cap.windowMinutes);
    return this.consume(
      frequencyCapKey(parts.templateKey, parts.channel, parts.recipientKey, start),
      cap.max,
      cap.windowMinutes,
    );
  }

  /**
   * `INCR`, then set the TTL on the first increment of a window.
   *
   * The TTL is one window plus a minute of slack, so a key set a millisecond
   * before the boundary cannot expire while the window it belongs to is still
   * open. Setting it only when the counter reads 1 keeps a long burst from
   * refreshing the expiry and turning a fixed window into a rolling one that
   * never resets.
   */
  private async consume(
    key: string,
    limit: number,
    windowMinutes: number,
  ): Promise<ThrottleDecision> {
    try {
      const count = await this.redis.incr(key);
      if (count === 1) {
        await this.redis.expire(key, windowMinutes * 60 + 60);
      }
      return { allowed: count <= limit, count };
    } catch (error) {
      this.logger.warn(
        `throttle counter ${key} could not be read, letting the message through: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
      return ALLOWED;
    }
  }
}

/** Window length in milliseconds, for the log line and the tests. */
export function windowMs(windowMinutes: number): number {
  return windowMinutes * MINUTE_MS;
}
