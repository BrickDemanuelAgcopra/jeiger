/**
 * Daily, weekly and monthly active accounts without a record of anybody's
 * activity (feature map §34 "users … DAU/WAU/MAU"; P89 · `ANA-1`).
 *
 * ## Why a HyperLogLog
 *
 * The obvious producer is an `analytics_events` row per authenticated request
 * with the account on it. That is a movement history — when every person used
 * the platform, forever — and an `AUTH-6` erasure obligation on the busiest
 * table there is. A Redis HyperLogLog per UTC day answers exactly the question
 * §34 asks ("how many distinct accounts") to within about 1%, and cannot answer
 * the one it must not ("was this account active on Tuesday"): it stores
 * register maxima of a hash, not members. So nothing here is a record about a
 * person, and nothing needs erasing (ADR-115 §2, PRD §12 q715).
 *
 * `PFCOUNT` over several keys counts their union, so WAU is the last seven
 * daily keys and MAU the last thirty — no weekly key to keep in step. Each key
 * lives 32 days: the thirty an MAU needs, plus the nightly pass's margin.
 *
 * ## Cheap on the request path
 *
 * `touch()` is called by `JwtAuthGuard` for every authenticated request, so it
 * returns at once and never throws, and a per-pod set remembers who it has
 * already added today — the same account's next hundred requests cost nothing.
 * The set is bounded; past the bound it simply stops remembering and `PFADD`
 * (which is idempotent) absorbs the repeats. An impersonated session is not the
 * account being active and is not counted.
 */

import { Injectable, Logger } from '@nestjs/common';
import { trailingDays, utcDayOf } from '@jeiger/contracts';

import { InjectRedis } from '../../infra/redis/redis.decorators.js';
import type { RedisHyperLogLog } from '../../infra/redis/redis.types.js';

export const ACTIVE_KEY_PREFIX = 'analytics:active:';
const KEY_TTL_SECONDS = 32 * 86_400;
/** Days whose keys are certainly still there: the TTL less the day the key was created on. */
export const KEPT_DAYS = 31;
/** Accounts one pod remembers having added today. */
const SEEN_CAP = 100_000;

export interface ActiveCounts {
  readonly dau: number;
  readonly wau: number;
  readonly mau: number;
}

export const activeKeyOf = (day: string): string => `${ACTIVE_KEY_PREFIX}${day}`;

@Injectable()
export class ActiveUsersService {
  private readonly logger = new Logger(ActiveUsersService.name);
  private seen: { day: string; ids: Set<string> } = { day: '', ids: new Set() };

  constructor(@InjectRedis('cache') private readonly redis: RedisHyperLogLog) {}

  /** Count this account as active today. Returns at once; never throws. */
  touch(userId: string, now: Date = new Date()): void {
    const day = utcDayOf(now);
    if (this.seen.day !== day) this.seen = { day, ids: new Set() };
    if (this.seen.ids.has(userId)) return;
    if (this.seen.ids.size < SEEN_CAP) this.seen.ids.add(userId);

    const key = activeKeyOf(day);
    void (async () => {
      try {
        const added = await this.redis.pfadd(key, userId);
        // The first member of the day sets the expiry; later ones need not.
        if (added === 1) await this.redis.expire(key, KEY_TTL_SECONDS);
      } catch (error) {
        // Forget the account so the next request tries again.
        this.seen.ids.delete(userId);
        this.logger.warn(
          `could not count an active account: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
    })();
  }

  /**
   * TASK-092h · distinct active accounts over the UTC days `fromDay`..`toDay`
   * inclusive — the union of their HyperLogLogs, which is what an ARPU divides
   * by. `null` when the window starts before the oldest day still kept (each
   * key lives {@link KEPT_DAYS} days) or runs past `today`: a count over days
   * whose keys have expired would be a smaller number presented as the real one.
   * Throws when Redis cannot answer.
   */
  async accountsBetween(fromDay: string, toDay: string, today: string): Promise<number | null> {
    if (fromDay > toDay || toDay > today) return null;
    const span =
      Math.round(
        (Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86_400_000,
      ) + 1;
    const age = Math.round(
      (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86_400_000,
    );
    if (age >= KEPT_DAYS) return null;
    return this.redis.pfcount(...trailingDays(toDay, span).map(activeKeyOf));
  }

  /** DAU, WAU and MAU as of the end of `day` (UTC). Throws when Redis cannot answer. */
  async countsFor(day: string): Promise<ActiveCounts> {
    const [dau, wau, mau] = await Promise.all([
      this.redis.pfcount(activeKeyOf(day)),
      this.redis.pfcount(...trailingDays(day, 7).map(activeKeyOf)),
      this.redis.pfcount(...trailingDays(day, 30).map(activeKeyOf)),
    ]);
    return { dau, wau, mau };
  }
}
