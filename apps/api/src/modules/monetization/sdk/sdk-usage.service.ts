/**
 * A licence's usage, and the monthly rollup (TASK-107c · `MON-4`; feature map
 * §39 "usage metering"; ADR-172 §5, PRD §12 q1191).
 *
 * For each licence with usage in a month, each engine's month is
 * **recomputed** from every `sdk_usage_daily` row (`sdkUsageRollup`) and
 * written over the previous computation — never added to it — so the hourly
 * job, a re-run and a redelivered job write the same rows.
 *
 * **A month closes at the first run after it ends** and is never written
 * again (`writeMonth`'s `WHERE status = 'open'`): TASK-107d invoices a closed
 * month, and an invoice must not move under it. Counters the flush copies
 * after the close stay in the daily table, unbilled (the public API's q753).
 *
 * Nothing is priced here. A failure for one licence leaves its month open for
 * the next run and does not stop the others; the job then fails so the retry
 * and the alert see it.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  apiUsageMonthBounds,
  apiUsageMonthOf,
  sdkUsageRollup,
  type SdkUsageMonthStatus,
  type SdkUsageReport,
} from '@jeiger/contracts';

import { SdkStore } from './sdk.store.js';

export interface SdkRollupResult {
  readonly months: readonly string[];
  readonly written: number;
  readonly failed: number;
}

@Injectable()
export class SdkUsageService {
  private readonly logger = new Logger(SdkUsageService.name);

  constructor(private readonly store: SdkStore) {}

  /** One month of a licence: its days, and each engine's total once the rollup ran. */
  async report(licenceId: string, month: string): Promise<SdkUsageReport> {
    const { from, until } = apiUsageMonthBounds(month);
    const [days, months] = await Promise.all([
      this.store.dailyBetween(licenceId, from, until),
      this.store.monthOf(licenceId, month),
    ]);
    return {
      licenceId,
      month,
      days: days.map((row) => ({ day: row.day, engine: row.engine, calls: row.calls })),
      months: months.map((row) => ({
        engine: row.engine,
        calls: row.calls,
        status: row.status,
        computedAt: row.computedAt.toISOString(),
      })),
    };
  }

  async run(now = new Date()): Promise<SdkRollupResult> {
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
      const status: SdkUsageMonthStatus = month < current ? 'closed' : 'open';
      const { from, until } = apiUsageMonthBounds(month);
      // oxlint-disable-next-line no-await-in-loop -- months are few; licences within one run in order.
      const licences = await this.store.licencesToRoll(month, from, until);
      for (const licenceId of licences) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- one licence at a time keeps the pool free.
          written += await this.rollOne(licenceId, month, status, now);
        } catch (error) {
          failed += 1;
          this.logger.error(
            `could not roll up SDK licence ${licenceId} for ${month}; it stays open for the next run: ` +
              (error instanceof Error ? error.message : 'unknown error'),
          );
        }
      }
    }
    if (failed > 0) {
      throw new Error(`the SDK usage rollup failed for ${String(failed)} licence-month(s)`);
    }
    return { months, written, failed };
  }

  /**
   * Recompute one licence's month, every engine it was called for — and every
   * engine already on an open row, so a row whose days were all reset is
   * written back to what the days say. Answers how many rows were written; a
   * closed month answers 0.
   */
  async rollOne(
    licenceId: string,
    month: string,
    status: SdkUsageMonthStatus,
    now: Date,
  ): Promise<number> {
    const { from, until } = apiUsageMonthBounds(month);
    const totals = sdkUsageRollup(await this.store.dailyBetween(licenceId, from, until));

    return this.store.transaction(async (manager) => {
      const existing = await this.store.lockMonth(manager, licenceId, month);
      if (existing.some((row) => row.status === 'closed')) return 0;
      const engines = new Map(totals.map((total) => [total.engine, total.calls]));
      for (const row of existing) if (!engines.has(row.engine)) engines.set(row.engine, 0);
      for (const [engine, calls] of engines) {
        // oxlint-disable-next-line no-await-in-loop -- at most three engines, one transaction.
        await this.store.writeMonth(manager, {
          licenceId,
          month,
          engine,
          calls,
          status,
          computedAt: now,
        });
      }
      return engines.size;
    });
  }
}
