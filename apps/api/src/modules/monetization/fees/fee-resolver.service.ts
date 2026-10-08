/**
 * PDD §13's `resolveFee`, wired to the table and to the config row that states
 * the ladder (`MON-1`).
 *
 * Three things happen here and nothing else:
 *
 * 1. read the candidate rows for the stream (`FeeStore`);
 * 2. rank them by `commerce.fee_schedule_ref.resolution_order` and effective
 *    date (`rankFeeCandidates`, pure);
 * 3. charge the winner against the amount (`applyFee`, pure).
 *
 * Every decision worth arguing about is in step 2 or 3, and both are pure
 * functions in `@jeiger/contracts` with a property test over them. What is left
 * here is a query, a cache and the two failure modes the port documents.
 *
 * ## The cache is the config row's, not the schedule's
 *
 * `ConfigStore` already caches `commerce.fee_schedule_ref` in Redis. The
 * *rows* are read on every resolution and deliberately not cached: a fee is
 * read once per payment, a payment is already several hundred milliseconds of
 * network, and a stale fee cache is the thing that charges the old commission
 * for a minute after somebody publishes a new one — which is a reconciliation
 * job nobody wants to explain. If this ever shows up in a profile, the fix is a
 * short TTL keyed by stream *and* a generation counter, not a bare TTL.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  applyFee,
  rankFeeCandidates,
  resolveFeeMissing,
  type FeeScheduleRow,
} from '@jeiger/contracts';

import { currentBrandScope } from '../../../common/brand-scope.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  FeeCurrencyMismatchError,
  type FeeEnginePort,
  type FeeQuery,
  type ResolvedFee,
} from './fee.port.js';
import { FeeStore } from './fee.store.js';

@Injectable()
export class FeeResolverService implements FeeEnginePort {
  private readonly logger = new Logger(FeeResolverService.name);

  constructor(
    private readonly store: FeeStore,
    @Inject(ConfigStore) private readonly config: ConfigStore,
  ) {}

  async resolveFee(query: FeeQuery, baseAmount: number, currency: string): Promise<ResolvedFee> {
    const winner = await this.winnerFor(query);
    if (winner === null) return { ...resolveFeeMissing, row: null, currency };

    if (winner.currency !== currency) {
      // Refused rather than converted — see `FeeCurrencyMismatchError`.
      throw new FeeCurrencyMismatchError(query.stream, winner.currency, currency);
    }

    return { ...applyFee(winner, baseAmount), row: winner, currency: winner.currency };
  }

  async explain(query: FeeQuery): Promise<readonly FeeScheduleRow[]> {
    const ranked = await this.rank(query);
    return ranked.map((entry) => entry.row);
  }

  async partnerOf(feeScheduleId: string): Promise<string | null> {
    try {
      return (await this.store.findById(feeScheduleId))?.partnerId ?? null;
    } catch (error) {
      this.logger.error(
        `could not read fee_schedule row ${feeScheduleId} for its partner; recording none. ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return null;
    }
  }

  private async winnerFor(query: FeeQuery): Promise<FeeScheduleRow | null> {
    const ranked = await this.rank(query);
    return ranked[0]?.row ?? null;
  }

  /**
   * Steps 1 and 2, with the port's fail-open behaviour around them.
   *
   * The `catch` covers both an unreachable database and an unreadable config
   * row. Neither should stop a payment: see the port's header for why this is
   * the one place in the platform that fails open on purpose.
   */
  private async rank(query: FeeQuery): Promise<ReturnType<typeof rankFeeCandidates>> {
    const at = query.at ?? new Date();

    try {
      const [rows, reference, partnerId] = await Promise.all([
        this.store.candidates(query.stream, at),
        this.config.get('commerce.fee_schedule_ref', {
          ...(query.region === undefined ? {} : { region: query.region }),
          ...(query.planId === undefined ? {} : { planId: query.planId }),
        }),
        this.partnerFor(query),
      ]);

      return rankFeeCandidates(
        rows,
        {
          at,
          ...(query.region === undefined ? {} : { region: query.region }),
          ...(query.planId === undefined ? {} : { planId: query.planId }),
          ...(partnerId === undefined ? {} : { partnerId }),
        },
        reference.resolution_order,
      );
    } catch (error) {
      this.logger.error(
        `fee resolution for "${query.stream}" failed; charging no fee. ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return [];
    }
  }

  /**
   * The partner the ladder matches (ADR-170 §3): the caller's own, else the
   * operator of the brand the movement goes through — named explicitly, or the
   * request's. A brand id with no row is no partner. A failed lookup fails the
   * whole resolution open, inside `rank`'s `catch`, for the port's reason.
   */
  private async partnerFor(query: FeeQuery): Promise<string | undefined> {
    if (query.partnerId !== undefined) return query.partnerId;
    if (query.brandId === null) return undefined;
    if (query.brandId !== undefined) {
      return (await this.store.brandOperatorOf(query.brandId)) ?? undefined;
    }
    return currentBrandScope()?.operatorPartnerId;
  }
}
