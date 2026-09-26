/**
 * ARPU/ARPPU, cohort LTV and a revenue forecast over the attributed ledger
 * (TASK-092h · `MON-5`; feature map §39 "Revenue attribution & finance
 * analytics … cohort LTV, ARPU/ARPPU, … forecasting"; ADR-127).
 *
 * One read shape for all three: **payer-month sales** — succeeded sales per
 * payer, currency and UTC month, the predicate `GET /admin/finance/revenue`
 * already uses for gross and net (a movement that is not a reversal, in a
 * status that took money). The arithmetic is `@jeiger/contracts`' — this class
 * reads, asks, answers — so a fixture ledger gives the same numbers in a unit
 * test and against PostgreSQL.
 *
 * ARPU's denominator is the analytics module's HyperLogLog of active accounts
 * (`ActiveUsersService.accountsBetween`), injected `@Optional()`: a root without
 * it, a window older than the keys are kept, or a Redis that cannot answer is an
 * ARPU of `null` — never a guess, never zero.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  addMonths,
  cohortLtv,
  linearForecast,
  unitEconomics,
  utcDayOf,
  utcMonthOf,
  type CohortLtvReport,
  type PayerMonthSales,
  type RevenueForecast,
  type RevenueForecastReport,
  type UnitEconomicsReport,
} from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { ActiveUsersService } from '../../analytics/active-users.service.js';

/** The sale predicate — kept word for word with `FinanceReadModelService.revenue`. */
const SALE = `t.type NOT IN ('refund','chargeback')
  AND t.status IN ('succeeded','partially_refunded','refunded')
  AND t.payer_id IS NOT NULL`;

interface PayerMonthRow {
  payer_id: string;
  currency: string;
  month: string;
  gross: string;
  net: string;
}

@Injectable()
export class FinanceAnalyticsService {
  private readonly logger = new Logger(FinanceAnalyticsService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Optional() private readonly active?: ActiveUsersService,
  ) {}

  /** `GET /admin/finance/unit-economics` — ARPU and ARPPU per currency over `[from, to)`. */
  async unitEconomics(window: { from: Date; to: Date; now?: Date }): Promise<UnitEconomicsReport> {
    const sales = await this.payerMonths(`t.created_at >= $1 AND t.created_at < $2`, [
      window.from,
      window.to,
    ]);
    const activeAccounts = await this.activeBetween(
      window.from,
      window.to,
      window.now ?? new Date(),
    );
    const figures = unitEconomics(sales, activeAccounts);
    return {
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      activeAccounts,
      payingAccounts: figures.payingAccounts,
      currencies: figures.currencies,
    };
  }

  /**
   * `GET /admin/finance/cohorts` — cumulative revenue per member for the
   * first-sale cohorts `fromCohort`..`toCohort`, up to `asOf` (a month). Every
   * payer-month up to `asOf` is read, because a cohort is decided by the first
   * sale in the whole history, not in the range asked about.
   */
  async cohorts(range: {
    fromCohort: string;
    toCohort: string;
    asOf: string;
  }): Promise<CohortLtvReport> {
    const end = new Date(`${addMonths(range.asOf, 1)}-01T00:00:00.000Z`);
    const sales = await this.payerMonths(`t.created_at < $1`, [end]);
    return {
      from: range.fromCohort,
      to: range.toCohort,
      cohorts: cohortLtv(sales, range),
    };
  }

  /**
   * `GET /admin/finance/forecast` — monthly net revenue per currency over the
   * last `months` complete UTC months, extended `horizon` months by a linear
   * trend. A month with no sales in a currency that has some is a measured
   * zero, so the line is drawn through it.
   */
  async forecast(args: {
    months: number;
    horizon: number;
    now?: Date;
  }): Promise<RevenueForecastReport> {
    const current = utcMonthOf(args.now ?? new Date());
    const first = addMonths(current, -args.months);
    const history = Array.from({ length: args.months }, (_, index) => addMonths(first, index));
    const rows = await this.dataSource.query<{ currency: string; month: string; net: string }[]>(
      `SELECT t.currency, to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
              SUM(t.fee_amount)::text AS net
         FROM transactions t
        WHERE ${SALE} AND t.created_at >= $1 AND t.created_at < $2
        GROUP BY 1, 2`,
      [new Date(`${first}-01T00:00:00.000Z`), new Date(`${current}-01T00:00:00.000Z`)],
    );

    const byCurrency = new Map<string, Map<string, number>>();
    for (const row of rows) {
      const months = byCurrency.get(row.currency) ?? new Map<string, number>();
      months.set(row.month, Number(row.net));
      byCurrency.set(row.currency, months);
    }
    const currencies: RevenueForecast[] = [...byCurrency.entries()]
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([currency, months]) => {
        const values = history.map((month) => months.get(month) ?? 0);
        const line = linearForecast(values, args.horizon);
        return {
          currency: currency as RevenueForecast['currency'],
          history: history.map((month, index) => ({ month, net: values[index] ?? 0 })),
          projection:
            line === null
              ? null
              : line.projection.map((net, index) => ({ month: addMonths(current, index), net })),
          slope: line?.slope ?? null,
        };
      });
    return { method: 'linear_trend', asOf: current, currencies };
  }

  private async payerMonths(where: string, parameters: unknown[]): Promise<PayerMonthSales[]> {
    const rows = await this.dataSource.query<PayerMonthRow[]>(
      `SELECT t.payer_id, t.currency,
              to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
              SUM(t.amount)::text AS gross, SUM(t.fee_amount)::text AS net
         FROM transactions t
        WHERE ${SALE} AND ${where}
        GROUP BY 1, 2, 3`,
      parameters,
    );
    return rows.map((row) => ({
      payerId: row.payer_id,
      currency: row.currency,
      month: row.month,
      gross: Number(row.gross),
      net: Number(row.net),
    }));
  }

  private async activeBetween(from: Date, to: Date, now: Date): Promise<number | null> {
    if (this.active === undefined || to.getTime() <= from.getTime()) return null;
    try {
      return await this.active.accountsBetween(
        utcDayOf(from),
        utcDayOf(new Date(to.getTime() - 1)),
        utcDayOf(now),
      );
    } catch (error) {
      this.logger.warn(
        `active accounts could not be counted; ARPU is blank: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }
}
