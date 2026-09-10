/**
 * The three Redis counters that stand between a person and the spam feature
 * map §19 and §24 both ask to be prevented.
 *
 * They are **three**, not one, and the distinction is the design:
 *
 *  1. `messaging.new_conversation_rate` — how many *new* threads an account may
 *     open per window. This is the first-contact bucket, and it is the one that
 *     matters: a spammer's cost is opening conversations with strangers, not
 *     sending a second message to somebody who answered.
 *  2. `messaging.message_rate` — messages per window across all threads. Bounds
 *     a compromised account flooding people it is already talking to.
 *  3. `messaging.free_dm_daily_limit` — not an anti-spam control at all, but the
 *     ceiling `dm.unlimited` lifts (feature map §29). It is here because it is
 *     the same mechanism, and keeping the three together is what makes "which
 *     limit refused me" answerable in one place.
 *
 * ## Increment, then compare, then give it back
 *
 * `INCR` first and refuse on the result, rather than `GET`-then-`INCR`: two
 * concurrent sends would both read a value below the limit and both proceed.
 * A refused attempt is then `DECR`-ed, so being refused does not itself consume
 * allowance — a client retrying against a limit it has already hit would
 * otherwise push its own reset further away every time.
 *
 * ## They fail **closed**
 *
 * An unreachable Redis refuses the send. This is the posture
 * `QuotaService` and `product.likes_per_user_per_day` take, and the argument is
 * the same: a control that opens when its store is unavailable is a control an
 * attacker can arrange to be absent. The cost of the other direction is a
 * person who cannot send a message for the length of an outage; the cost of
 * this direction is an unbounded flood during one.
 *
 * The daily DM allowance is the one exception, and deliberately: it is a
 * *commercial* ceiling rather than a safety one, so an outage that refused
 * every free account's messages would be an outage that looks like a billing
 * failure. It fails **open** and says so in the log.
 */

import { Injectable, Logger } from '@nestjs/common';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisQuotaCounter } from '../../../infra/redis/redis.types.js';
import {
  SPAM_COUNTER_MAX_TTL_SECONDS,
  businessThreadKey,
  dailyDmKey,
  messageRateKey,
  newConversationKey,
  utcDay,
} from '../social.constants.js';

/** Why a send was refused, and when the caller may try again. */
export interface LimitDecision {
  readonly allowed: boolean;
  /** Which bucket refused. Absent when allowed. */
  readonly limit?: 'new_conversation' | 'message_rate' | 'daily_dm' | 'unavailable';
  /** Milliseconds until the window resets, when Redis could say. */
  readonly retryAfterMs?: number;
}

const ALLOWED: LimitDecision = { allowed: true };

@Injectable()
export class SpamLimiterService {
  private readonly logger = new Logger(SpamLimiterService.name);

  constructor(@InjectRedis('cache') private readonly redis: RedisQuotaCounter) {}

  /** Bucket 1: opening a new conversation. */
  consumeNewConversation(
    userId: string,
    rule: { limit: number; windowSeconds: number },
  ): Promise<LimitDecision> {
    return this.consume(newConversationKey(userId), rule, 'new_conversation', { failOpen: false });
  }

  /** Bucket 2: sending a message, anywhere. */
  consumeMessage(
    userId: string,
    rule: { limit: number; windowSeconds: number },
  ): Promise<LimitDecision> {
    return this.consume(messageRateKey(userId), rule, 'message_rate', { failOpen: false });
  }

  /**
   * Bucket 3: the free daily DM allowance.
   *
   * Only called for an account that does *not* hold `dm.unlimited`; an account
   * that does never touches Redis for this, which is what "unlimited" should
   * cost.
   */
  consumeDailyDm(userId: string, limit: number, now: Date): Promise<LimitDecision> {
    return this.consume(
      dailyDmKey(userId, utcDay(now)),
      { limit, windowSeconds: SPAM_COUNTER_MAX_TTL_SECONDS },
      'daily_dm',
      { failOpen: true },
    );
  }

  /**
   * §24's anti-spam heuristic: how many business threads this account has
   * opened today.
   *
   * A *count*, not a refusal — the thread is still created, it is filed as
   * `spam` instead of `new`. That is the whole difference between this and the
   * three above, and it is what feature map §24 asks for: a business decides
   * what is spam, and a wrongly-filed enquiry has to be recoverable.
   */
  async countBusinessThreadsToday(userId: string, now: Date): Promise<number | null> {
    try {
      const key = businessThreadKey(userId, utcDay(now));
      const value = await this.redis.incr(key);
      if (value === 1) await this.redis.expire(key, SPAM_COUNTER_MAX_TTL_SECONDS);
      return value;
    } catch (error) {
      // No refusal to fail closed *on*: an unknown count means the heuristic
      // simply does not fire, and the thread lands as `new`, which is where a
      // legitimate enquiry belongs.
      this.logger.warn(
        `Could not count business threads for ${userId}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return null;
    }
  }

  /**
   * Hand back an allowance a failed send consumed.
   *
   * The `EntitlementInterceptor` argument one layer down: the limiter is
   * checked before the write, so a write that then throws has charged somebody
   * for a message that does not exist.
   */
  async release(
    userId: string,
    which: 'new_conversation' | 'message_rate' | 'daily_dm',
    now: Date,
  ): Promise<void> {
    const key =
      which === 'new_conversation'
        ? newConversationKey(userId)
        : which === 'message_rate'
          ? messageRateKey(userId)
          : dailyDmKey(userId, utcDay(now));
    try {
      await this.redis.decr(key);
    } catch (error) {
      // Best-effort by construction: the window expires on its own, so the
      // worst case is one allowance lost until it does.
      this.logger.warn(
        `Could not release ${which} for ${userId}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  private async consume(
    key: string,
    rule: { limit: number; windowSeconds: number },
    name: NonNullable<LimitDecision['limit']>,
    options: { failOpen: boolean },
  ): Promise<LimitDecision> {
    try {
      const value = await this.redis.incr(key);
      if (value === 1) {
        // The TTL is set on the first increment of a window. `expire` returning
        // 0 means the key vanished between the two commands, which can only
        // happen if it had no TTL — impossible here — so the result is not
        // checked.
        await this.redis.expire(key, Math.min(rule.windowSeconds, SPAM_COUNTER_MAX_TTL_SECONDS));
      }

      if (value <= rule.limit) return ALLOWED;

      await this.redis.decr(key);
      const ttl = await this.redis.pttl(key);
      return {
        allowed: false,
        limit: name,
        ...(ttl > 0 ? { retryAfterMs: ttl } : {}),
      };
    } catch (error) {
      this.logger.error(
        `Rate limiter ${name} is unavailable (${key}): ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return options.failOpen ? ALLOWED : { allowed: false, limit: 'unavailable' };
    }
  }
}
