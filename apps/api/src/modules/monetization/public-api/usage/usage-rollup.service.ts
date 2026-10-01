/**
 * The monthly rollup (`MON-3`: "metering + monthly rollup, overage via
 * fee_schedule `api_overage`").
 *
 * For each application with usage in a month, the month's figures are
 * **recomputed** from every `api_usage_daily` row (`apiUsageRollup`) and written
 * over the previous computation — never added to it — so the hourly job, a
 * re-run and a redelivered job all write the same row. The overage is priced by
 * `FEE_ENGINE` on stream `api_overage` for the application's tier and its
 * business's country, with **the overage call count as the base** (ADR-118 §9,
 * PRD §12 q749). An empty `fee_schedule` prices it at zero (P26), and the row
 * says so: `fee_schedule_id` is `null`.
 *
 * **A month closes at the first run after it ends** and is never written again
 * (`writeMonth`'s `WHERE status = 'open'`): TASK-091b invoices a closed month,
 * and an invoice must not move under it. Counters the flush copies *after* the
 * close stay in the daily table, unbilled (q753).
 *
 * P91b: after an **open** month is written, `UsageAlertService` tells the
 * billing member when a share of the tier's included calls is reached — after
 * commit, and never failing the rollup.
 *
 * The fee and the country are asked **before** the row lock (P60: nothing that
 * needs a connection runs while a lock is held). A failure for one application
 * leaves its month open for the next run and does not stop the others; the job
 * then fails so the retry and the alert see it.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  apiOverageBase,
  apiUsageMonthBounds,
  apiUsageMonthOf,
  apiUsageRollup,
  type ApiUsageMonthStatus,
} from '@jeiger/contracts';

import {
  SERVICE_PROVIDERS,
  type ServiceProvidersPort,
} from '../../../business/service-providers/service-providers.port.js';
import { FEE_ENGINE, type FeeEnginePort } from '../../fees/fee.port.js';
import { PublicApiStore } from '../public-api.store.js';
import { UsageAlertService } from './usage-alert.service.js';

export interface RollupResult {
  readonly months: readonly string[];
  readonly written: number;
  readonly failed: number;
}

@Injectable()
export class UsageRollupService {
  private readonly logger = new Logger(UsageRollupService.name);

  constructor(
    private readonly store: PublicApiStore,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(SERVICE_PROVIDERS) private readonly providers: ServiceProvidersPort,
    @Optional() private readonly alerts?: UsageAlertService,
  ) {}

  async run(now = new Date()): Promise<RollupResult> {
    const current = apiUsageMonthOf(now);
    const previous = apiUsageMonthOf(
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)),
    );
    const months = [
      ...new Set([...(await this.store.openMonthsBefore(current)), previous, current]),
    ].toSorted();

    let written = 0;
    let failed = 0;
    for (const month of months) {
      const status: ApiUsageMonthStatus = month < current ? 'closed' : 'open';
      const { from, until } = apiUsageMonthBounds(month);
      // oxlint-disable-next-line no-await-in-loop -- months are few; applications within one run in order.
      const applications = await this.store.applicationsToRoll(month, from, until);
      for (const applicationId of applications) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- one application at a time keeps the pool free.
          if (await this.rollOne(applicationId, month, status, now)) written += 1;
        } catch (error) {
          failed += 1;
          this.logger.error(
            `could not roll up ${applicationId} for ${month}; it stays open for the next run: ` +
              (error instanceof Error ? error.message : 'unknown error'),
          );
        }
      }
    }
    if (failed > 0) {
      throw new Error(`the API usage rollup failed for ${String(failed)} application-month(s)`);
    }
    return { months, written, failed };
  }

  /** Recompute one application's month. `false` when it was already closed. */
  async rollOne(
    applicationId: string,
    month: string,
    status: ApiUsageMonthStatus,
    now: Date,
  ): Promise<boolean> {
    const application = await this.store.findApplication(applicationId);
    if (application === null) return false;
    const plan = await this.store.findPlan(application.apiPlanId);
    if (plan === null) throw new Error(`application ${applicationId} names a missing plan`);

    const { from, until } = apiUsageMonthBounds(month);
    const totals = apiUsageRollup(
      await this.store.dailyBetween(applicationId, from, until),
      plan.includedCallsPerMonth,
    );
    // A network has no country (P100h), so its overage resolves to the global fee rows.
    const country =
      application.businessId === null
        ? undefined
        : ((await this.providers.describe([application.businessId])).get(application.businessId)
            ?.country ?? undefined);
    const fee = await this.fees.resolveFee(
      {
        stream: 'api_overage',
        planId: plan.id,
        region: country,
        // Priced as of the month's last instant: a fee edited mid-month applies
        // to the month it is in force at the end of, like an invoice's date.
        at: new Date(Math.min(now.getTime(), new Date(`${until}T00:00:00.000Z`).getTime() - 1)),
      },
      apiOverageBase(totals),
      plan.currency,
    );

    const written = await this.store.transaction(async (manager) => {
      const existing = await this.store.lockMonth(applicationId, month, manager);
      if (existing?.status === 'closed') return false;
      await this.store.writeMonth(
        {
          applicationId,
          month,
          apiPlanId: plan.id,
          includedCalls: plan.includedCallsPerMonth,
          calls: totals.calls,
          overageCalls: totals.overageCalls,
          overageAmountMinor: fee.feeAmount,
          currency: plan.currency,
          feeScheduleId: fee.row?.id ?? null,
          status,
          computedAt: now,
        },
        manager,
      );
      return true;
    });
    if (written && status === 'open' && this.alerts !== undefined) {
      await this.alerts.check(application, month, totals.calls, plan.includedCallsPerMonth);
    }
    return written;
  }
}
