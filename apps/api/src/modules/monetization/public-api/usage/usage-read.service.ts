/**
 * What an application used in a month — the developer portal's "usage" and the
 * console's metering view (feature map §39: "usage & billing", "usage
 * dashboards").
 *
 * The days come straight from `api_usage_daily`, so they lag Redis by at most
 * one flush; the totals are the rollup's row, `null` until it has run for the
 * month. Nothing here is computed on the read: two numbers for one month on two
 * screens would be one too many.
 */

import { Injectable } from '@nestjs/common';
import { apiUsageMonthBounds, apiUsageMonthOf, type ApiUsageReport } from '@jeiger/contracts';

import { PublicApiStore } from '../public-api.store.js';
import { toApiUsageMonth } from '../public-api.views.js';

const MONTHS_KEPT_ON_SCREEN = 24;

@Injectable()
export class UsageReadService {
  constructor(private readonly store: PublicApiStore) {}

  async report(applicationId: string, month?: string, now = new Date()): Promise<ApiUsageReport> {
    const target = month ?? apiUsageMonthOf(now);
    const { from, until } = apiUsageMonthBounds(target);
    const [days, months] = await Promise.all([
      this.store.dailyBetween(applicationId, from, until),
      this.store.monthsOf(applicationId, MONTHS_KEPT_ON_SCREEN),
    ]);
    const row = months.find((entry) => entry.month === target);
    return {
      applicationId,
      month: target,
      days: days.map((entry) => ({ day: entry.day, resource: entry.resource, calls: entry.calls })),
      totals: row === undefined ? null : toApiUsageMonth(row),
    };
  }

  async months(applicationId: string): Promise<ReturnType<typeof toApiUsageMonth>[]> {
    return (await this.store.monthsOf(applicationId, MONTHS_KEPT_ON_SCREEN)).map(toApiUsageMonth);
  }
}
