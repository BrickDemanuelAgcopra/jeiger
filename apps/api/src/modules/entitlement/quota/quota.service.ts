/**
 * `QuotaService` — step 6 of the PDD §6 pipeline (`PLAN-2`).
 *
 * ```ts
 * if (!(await quotas.consume(ctx.userId, key, ent.limit))) return deny('quota', ent.resetsAt);
 * ```
 *
 * **Redis is the counter; `quotas` is the durable copy.** PDD §6 says so
 * outright, and PDD §5.1 names the key. The period start is part of the key
 * (`quota-period.ts`), so a period rolling over is a key that does not exist
 * yet — which makes feature map §29's "credit expiry" the *absence* of
 * carry-over rather than a job that has to run on time, and makes the reset
 * scheduler a bookkeeping job rather than a correctness one.
 *
 * **Consume is `INCR`, then give it back if it overshot.** Two commands rather
 * than a Lua script, and the ordering matters: incrementing first means two
 * concurrent requests on the last remaining SuperSwipe cannot both see "one
 * left" and both proceed. The loser's `DECR` returns its own increment, so the
 * counter converges. The window where the counter momentarily exceeds the limit
 * is invisible — nothing reads it but this function, which is already refusing.
 *
 * **It fails closed.** An unreachable Redis refuses the request. That is the
 * opposite of the notification throttle and the same as `FlagsService` and the
 * two eligibility registries, for the reason stated there: fail in the
 * direction where the protected thing stays protected. A quota is what stands
 * between a Free account and unlimited use of a metered capability, and a quota
 * that stops applying during a Redis blip is not a quota. It is logged at
 * `error`, so an operator sees it.
 *
 * **`peek` never consumes.** `GET /me/can` asks about a dozen capabilities to
 * decide what to render; spending a SuperSwipe to grey out a button would be
 * absurd. The resolver takes the mode as an argument and the batch endpoint
 * always peeks.
 *
 * **`release` is what makes the interceptor necessary.** The guard consumes
 * before the handler runs — it has to, or two requests race — so a handler that
 * throws must hand the allowance back. Release is best-effort and bounded: it
 * never takes the counter below zero, because a release that outran its consume
 * would be an allowance somebody could manufacture.
 */

import type { QuotaPeriod } from '@jeiger/contracts';
import { Injectable, Logger } from '@nestjs/common';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisQuotaCounter } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  QUOTA_COUNTER_GRACE_SECONDS,
  QUOTA_COUNTER_PREFIX,
  QUOTA_DIRTY_SET,
} from '../entitlement.constants.js';
import { periodBounds, type PeriodBounds, type WeekStart } from './quota-period.js';

/** What a consume or a peek answers with. */
export interface QuotaOutcome {
  readonly allowed: boolean;
  /** How much of the allowance is left *after* a successful consume. */
  readonly remaining: number | null;
  readonly limit: number | null;
  /** When the allowance refills, as an ISO instant. */
  readonly resetsAt: string;
}

/** What a caller must tell the service about the grant it is spending against. */
export interface QuotaRequest {
  readonly userId: string;
  readonly featureKey: string;
  /** `null` means unlimited: nothing is counted and nothing is written. */
  readonly limit: number | null;
  readonly period: QuotaPeriod;
  /** The account's country, so the region-scoped period keys resolve correctly. */
  readonly region?: string | undefined;
}

/** One counter the nightly reconciliation has to persist. */
export interface DirtyCounter {
  readonly userId: string;
  readonly featureKey: string;
  readonly periodKey: string;
  /** The period end, as it will be written to `quotas.resets_at`. */
  readonly resetsAt: string;
}

/** Raised when Redis cannot answer. Callers turn it into a `quota` denial. */
export class QuotaUnavailableError extends Error {
  constructor(cause: unknown) {
    super(
      'The quota counter is unreachable, so the request is refused: ' +
        (cause instanceof Error ? cause.message : String(cause)),
    );
    this.name = 'QuotaUnavailableError';
  }
}

@Injectable()
export class QuotaService {
  private readonly logger = new Logger(QuotaService.name);

  constructor(
    @InjectRedis('cache') private readonly redis: RedisQuotaCounter,
    private readonly config: ConfigStore,
  ) {}

  /**
   * Spend one unit of an allowance.
   *
   * @throws {QuotaUnavailableError} when Redis cannot answer — fail closed.
   */
  async consume(request: QuotaRequest, now: Date = new Date()): Promise<QuotaOutcome> {
    const bounds = await this.boundsFor(request, now);

    // Unlimited is not counted at all. Incrementing a key nobody reads would be
    // a write per request on the tier that pays the most.
    if (request.limit === null) {
      return { allowed: true, remaining: null, limit: null, resetsAt: iso(bounds.endsAt) };
    }

    // A zero allowance is a grant that grants nothing; refusing without a round
    // trip keeps a misconfigured cell cheap.
    if (request.limit === 0) {
      return { allowed: false, remaining: 0, limit: 0, resetsAt: iso(bounds.endsAt) };
    }

    const key = counterKey(request, bounds);

    let used: number;
    try {
      used = await this.redis.incr(key);
      if (used === 1) {
        // Both only on the increment that *created* the key. `expire` on an
        // existing key would push the TTL out on every request, which for a
        // monthly quota means a key that never expires; and re-adding to the
        // dirty set on every request would make the set a write per request
        // rather than a write per (account, capability, period).
        await this.redis.expire(key, this.ttlFor(bounds, now));
        await this.markDirty(request, bounds);
      }
    } catch (error) {
      this.logger.error(
        `quota counter unreachable for ${request.featureKey}; the request is refused: ` +
          messageOf(error),
      );
      throw new QuotaUnavailableError(error);
    }

    if (used > request.limit) {
      // Hand back the increment this call made. Best-effort: the TTL clears the
      // key at the period boundary regardless, so the worst case is one
      // request's worth of over-count until then.
      await this.tryDecrement(key);
      return {
        allowed: false,
        remaining: 0,
        limit: request.limit,
        resetsAt: iso(bounds.endsAt),
      };
    }

    return {
      allowed: true,
      remaining: request.limit - used,
      limit: request.limit,
      resetsAt: iso(bounds.endsAt),
    };
  }

  /**
   * How much is left, without spending anything.
   *
   * Unlike `consume`, a Redis failure here reports the allowance as *fully
   * available* rather than throwing. This only ever answers `GET /me/can`,
   * which decides what a screen renders; the mutation behind the button re-runs
   * the whole pipeline and will refuse there. Hiding every metered control
   * during a cache blip would be a worse outage than showing one that then
   * says no.
   */
  async peek(request: QuotaRequest, now: Date = new Date()): Promise<QuotaOutcome> {
    const bounds = await this.boundsFor(request, now);
    const resetsAt = iso(bounds.endsAt);

    if (request.limit === null) return { allowed: true, remaining: null, limit: null, resetsAt };

    let used = 0;
    try {
      const raw = await this.redis.get(counterKey(request, bounds));
      used = raw === null ? 0 : Number.parseInt(raw, 10);
      if (!Number.isFinite(used) || used < 0) used = 0;
    } catch (error) {
      this.logger.warn(`quota peek failed, reporting the full allowance: ${messageOf(error)}`);
    }

    const remaining = Math.max(request.limit - used, 0);
    return { allowed: remaining > 0, remaining, limit: request.limit, resetsAt };
  }

  /**
   * Return one consumed unit — the interceptor's compensation when a handler
   * throws.
   *
   * Never takes the counter below zero. A release that outran its consume would
   * be an allowance an attacker could manufacture by failing requests on
   * purpose.
   */
  async release(request: QuotaRequest, now: Date = new Date()): Promise<void> {
    if (request.limit === null) return;

    const bounds = await this.boundsFor(request, now);
    await this.tryDecrement(counterKey(request, bounds));
  }

  /** The current period for a grant. Exposed for the reconciliation job. */
  async boundsFor(request: QuotaRequest, now: Date = new Date()): Promise<PeriodBounds> {
    const context = request.region === undefined ? {} : { region: request.region };
    const [timeZone, weekStart] = await Promise.all([
      this.config.get('quota.reset_timezone', context),
      this.config.get('quota.week_starts_on', context),
    ]);

    return periodBounds(request.period, now, timeZone, weekStart as WeekStart);
  }

  /**
   * Take up to `count` counters that have moved since the last reconciliation.
   *
   * `SPOP` rather than `SMEMBERS` + `SREM`: popping is what marks a member
   * done, so two workers draining the set concurrently cannot both claim the
   * same counter, and a crash mid-batch loses at most one batch's worth of
   * bookkeeping — which the next increment of that counter re-adds.
   */
  async takeDirty(count: number): Promise<DirtyCounter[]> {
    const members = await this.redis.spop(QUOTA_DIRTY_SET, count);
    return members
      .map((member) => parseDirty(member))
      .filter((entry): entry is DirtyCounter => entry !== undefined);
  }

  /** How many counters are waiting to be reconciled. For the log line and the tests. */
  async dirtyCount(): Promise<number> {
    return this.redis.scard(QUOTA_DIRTY_SET);
  }

  /** The current value of one dirty counter, for the reconciliation to persist. */
  async usedOf(entry: DirtyCounter): Promise<number> {
    const raw = await this.redis.get(
      `${QUOTA_COUNTER_PREFIX}:${entry.userId}:${entry.featureKey}:${entry.periodKey}`,
    );
    const used = raw === null ? 0 : Number.parseInt(raw, 10);
    return Number.isFinite(used) && used > 0 ? used : 0;
  }

  /**
   * Record that a counter has started a period, so the nightly job knows to
   * persist it.
   *
   * Best-effort: a failure here costs a stale `quotas` row on an admin screen,
   * never a wrong authorization decision, so it must not fail the request that
   * was otherwise allowed.
   */
  private async markDirty(request: QuotaRequest, bounds: PeriodBounds): Promise<void> {
    try {
      await this.redis.sadd(
        QUOTA_DIRTY_SET,
        [request.userId, request.featureKey, bounds.key, iso(bounds.endsAt)].join('|'),
      );
    } catch (error) {
      this.logger.warn(`could not mark a quota counter for reconciliation: ${messageOf(error)}`);
    }
  }

  /**
   * `DECR`, clamped at zero and never allowed to throw.
   *
   * A failure here is logged and dropped: the counter's TTL clears it at the
   * period boundary regardless, so the cost of losing one is one unit of
   * allowance until the period rolls — not a stuck account.
   */
  private async tryDecrement(key: string): Promise<void> {
    try {
      const remaining = await this.redis.decr(key);
      // Guards against a `release` with no matching `consume` — a redelivered
      // job, a double-throw — driving the counter negative and quietly granting
      // extra allowance for the rest of the period.
      if (remaining < 0) await this.redis.incr(key);
    } catch (error) {
      this.logger.warn(`quota release failed for ${key}: ${messageOf(error)}`);
    }
  }

  /**
   * How long the counter outlives its period.
   *
   * The remainder of the period plus a day, so the nightly reconciliation can
   * still read the final value of a period that ended a few hours earlier. A
   * floor of the grace period alone covers a clock that has already passed the
   * boundary.
   */
  private ttlFor(bounds: PeriodBounds, now: Date): number {
    const remaining = Math.ceil((bounds.endsAt.getTime() - now.getTime()) / 1_000);
    return Math.max(remaining, 0) + QUOTA_COUNTER_GRACE_SECONDS;
  }
}

/** `quota:v1:{userId}:{featureKey}:{periodStart}` — PDD §5.1's `like_quota:{userId}`, generalised. */
export function counterKey(
  request: Pick<QuotaRequest, 'userId' | 'featureKey'>,
  bounds: PeriodBounds,
): string {
  return `${QUOTA_COUNTER_PREFIX}:${request.userId}:${request.featureKey}:${bounds.key}`;
}

/**
 * Read one dirty-set member back.
 *
 * A member that does not have four segments is from an older encoding or is
 * corrupt; it is dropped rather than guessed at, because the only cost is one
 * `quotas` row lagging until that counter is next incremented.
 */
function parseDirty(member: string): DirtyCounter | undefined {
  const [userId, featureKey, periodKey, resetsAt] = member.split('|');
  if (userId === undefined || featureKey === undefined) return undefined;
  if (periodKey === undefined || resetsAt === undefined) return undefined;
  return { userId, featureKey, periodKey, resetsAt };
}

function iso(instant: Date): string {
  return instant.toISOString();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
