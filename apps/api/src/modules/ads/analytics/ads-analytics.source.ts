/**
 * `ads`' figures for §34 (P89 · `ANA-1`): impressions, clicks, invalid clicks,
 * leads, conversions and spend per business, sliced by placement.
 *
 * Read from `ad_daily_stats`, the counters `AdCountersService` flushes. Its
 * `day` is the campaign's **own** local day (ADS-1's budgets are local), so
 * these rows land on that date rather than a UTC one — the one source whose day
 * is not UTC, stated rather than re-bucketed (PRD §12 q709). Spend is accrued in
 * milli-minor units and floored to minor per row, as the invoice does. An
 * organizer's Event Boost has no business and counts on the platform only.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  analyticsFactsOf,
  utcDayOf,
  type AnalyticsFactDraft,
  type AnalyticsSourceRow,
} from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

const COUNTS = {
  impressions: 'ads.impressions',
  clicks: 'ads.clicks',
  invalid_clicks: 'ads.invalid_clicks',
  leads: 'ads.leads',
  conversions: 'ads.conversions',
} as const;
type Count = keyof typeof COUNTS;

type StatsRow = {
  business_id: string | null;
  placement: string;
  currency: string;
  spend_minor: string;
} & Record<Count, string>;

/** One stats row at its business and placement, carrying `value` (and a currency for spend). */
const rowOf = (row: StatsRow, value: string, currency?: string): AnalyticsSourceRow => ({
  subjects: { business: row.business_id },
  dims: { type: row.placement },
  ...(currency === undefined ? {} : { currency }),
  value,
});

@Injectable()
export class AdsAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({ name: 'ads', factsFor: async (from) => this.factsFor(from) });
  }

  async factsFor(from: Date): Promise<AnalyticsFactDraft[]> {
    const rows = await this.dataSource.query<StatsRow[]>(
      `SELECT c.business_id, s.placement, c.currency,
              SUM(s.impressions) AS impressions, SUM(s.clicks) AS clicks,
              SUM(s.invalid_clicks) AS invalid_clicks, SUM(s.leads) AS leads,
              SUM(s.conversions) AS conversions, SUM(s.spend_millis / 1000) AS spend_minor
         FROM ad_daily_stats s
         JOIN ad_campaigns c ON c.id = s.campaign_id
        WHERE s.day = $1::date
        GROUP BY c.business_id, s.placement, c.currency`,
      [utcDayOf(from)],
    );
    return [
      ...(Object.keys(COUNTS) as Count[]).flatMap((column) =>
        analyticsFactsOf(
          COUNTS[column],
          rows.map((row) => rowOf(row, row[column])),
        ),
      ),
      ...analyticsFactsOf(
        'ads.spend',
        rows.map((row) => rowOf(row, row.spend_minor, row.currency)),
      ),
    ];
  }
}
