/**
 * The daily like quota (P66 · `DATE-1`; PDD §10 "like quota is `INCR
 * like_quota:{userId}` with TTL to next reset"; ADR-074 §2).
 *
 * Three facts decide a like, and none of them is a branch on a plan name:
 *
 * 1. **`dating.likes.unlimited`**, asked through `can()` without consuming.
 *    Granted, nothing is counted at all — `QuotaService` writes nothing for a
 *    `null` limit.
 * 2. **`dating.daily_like_quota`**, a plan-scoped config row with no default.
 *    An account may hold several plans (the audience default plus a paid one),
 *    so the ceiling is the **highest** value across them — the union semantics
 *    `entitlements` already use. With no row at any scope the key is unset,
 *    and the like is **refused** (`unavailable`) rather than served a number
 *    nobody decided (PRD §12 q7, q372).
 * 3. **`QuotaService.consume`** under `LIKE_QUOTA_COUNTER_KEY`, period `daily`:
 *    the counter is `quota:v1:{user}:dating.likes:d<day>`, the period start is
 *    in the key, and the boundary is the daily one in `quota.reset_timezone` —
 *    which is what "24h reset" means here (ADR-021's argument, q34). The
 *    service fails closed; a refusal carries `resetsAt`.
 *
 * Consume happens **before** the transaction that records the like (Redis is
 * not a pooled connection, and nothing that needs one may run under the row
 * lock), and the caller hands the unit back when the write did not happen.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  LIKE_QUOTA_COUNTER_KEY,
  type ConfigContext,
  type DatingLikeQuota,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import {
  QuotaService,
  QuotaUnavailableError,
  type QuotaRequest,
} from '../../entitlement/quota/quota.service.js';
import { DatingRejectedError, likesUnconfigured, quotaRefused } from '../dating-errors.js';
import { configContextOf, type DatingActor } from '../dating.types.js';

const UNLIMITED: DatingLikeQuota = Object.freeze({
  unlimited: true,
  limit: null,
  remaining: null,
  resetsAt: null,
});

/** What a consume hands back: the figures, and the request to release if the like is not written. */
export interface LikeQuotaReceipt {
  readonly status: DatingLikeQuota;
  readonly request: QuotaRequest | null;
}

@Injectable()
export class LikeQuotaService {
  private readonly logger = new Logger(LikeQuotaService.name);

  constructor(
    private readonly quotas: QuotaService,
    private readonly config: ConfigStore,
    private readonly resolver: EntitlementResolver,
  ) {}

  /** Spend one like, or refuse. Throws `DatingRejectedError` (`quota` or `unavailable`). */
  async consume(actor: DatingActor, now: Date): Promise<LikeQuotaReceipt> {
    if (await this.unlimited(actor)) return { status: UNLIMITED, request: null };

    const request = await this.requestFor(actor);
    let outcome;
    try {
      outcome = await this.quotas.consume(request, now);
    } catch (error) {
      if (error instanceof QuotaUnavailableError) throw quotaRefused(undefined);
      throw error;
    }
    if (!outcome.allowed) throw quotaRefused(outcome.resetsAt);

    return {
      status: {
        unlimited: false,
        limit: outcome.limit,
        remaining: outcome.remaining,
        resetsAt: outcome.resetsAt,
      },
      request,
    };
  }

  /** Hand a unit back. Best-effort, never throws — `QuotaService.release` clamps at zero. */
  async release(request: QuotaRequest | null, now: Date): Promise<void> {
    if (request === null) return;
    await this.quotas.release(request, now);
  }

  /**
   * The figures without spending anything. With the ceiling unset the answer
   * is `unlimited: false` and three `null`s — "not configured", which is what
   * a pass or a status read may honestly report while a like is refused.
   */
  async peek(actor: DatingActor, now: Date): Promise<DatingLikeQuota> {
    if (await this.unlimited(actor)) return UNLIMITED;
    let request: QuotaRequest;
    try {
      request = await this.requestFor(actor);
    } catch (error) {
      if (error instanceof DatingRejectedError && error.reason === 'unavailable') {
        return { unlimited: false, limit: null, remaining: null, resetsAt: null };
      }
      throw error;
    }
    const outcome = await this.quotas.peek(request, now);
    return {
      unlimited: false,
      limit: outcome.limit,
      remaining: outcome.remaining,
      resetsAt: outcome.resetsAt,
    };
  }

  /* ---------------------------------------------------------------- private */

  private async unlimited(actor: DatingActor): Promise<boolean> {
    const decision = await this.resolver.can(actor.entitlement, 'dating.likes.unlimited', {
      consume: false,
    });
    return decision.allowed;
  }

  private async requestFor(actor: DatingActor): Promise<QuotaRequest> {
    return {
      userId: actor.userId,
      featureKey: LIKE_QUOTA_COUNTER_KEY,
      limit: await this.limitFor(actor),
      period: 'daily',
      region: actor.entitlement.country,
    };
  }

  /**
   * The highest `dating.daily_like_quota` across the account's active plans,
   * each resolved plan > region > global. Unset everywhere is a refusal.
   */
  async limitFor(actor: DatingActor): Promise<number> {
    const base = configContextOf(actor);
    const planIds = await this.resolver.planIdsOf(actor.entitlement);
    const contexts: ConfigContext[] =
      planIds.length === 0 ? [base] : planIds.map((planId) => ({ planId, region: base.region }));

    let limit: number | undefined;
    for (const context of contexts) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one read per plan, and there are one or two
        const value = await this.config.get('dating.daily_like_quota', context);
        limit = limit === undefined ? value : Math.max(limit, value);
      } catch (error) {
        if (!(error instanceof ConfigValueUnavailableError)) throw error;
      }
    }

    if (limit === undefined) {
      this.logger.error(
        'dating.daily_like_quota has no row at any scope, so likes are refused until an ' +
          'administrator sets one (PRD §12 q7)',
      );
      throw likesUnconfigured();
    }
    return limit;
  }
}
