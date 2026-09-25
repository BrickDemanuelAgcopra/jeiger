/**
 * `business`'s figures for `HOME-6` (P89 · `ANA-1`): per-product likes,
 * wishlists, ratings, gifts, events created, shares and Visit clicks — for the
 * product, its business and the platform by category.
 *
 * Read from `product_stats_daily`, which `ProductStatsProcessor` already
 * recomputes idempotently from Cassandra `product_action_log` per UTC day; this
 * only regroups what that table says. `product.ratings` is how many times the
 * product was rated, not an average (PRD §12 q62).
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { analyticsFactsOf, utcDayOf, type AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

/** `product_stats_daily` column → catalogue metric. */
const COUNTERS = {
  likes: 'product.likes',
  wishlists: 'product.wishlists',
  rates: 'product.ratings',
  gifts: 'product.gifts',
  create_events: 'product.event_creates',
  shares: 'product.shares',
  visits: 'product.visits',
} as const;
type Counter = keyof typeof COUNTERS;

type StatsRow = {
  product_id: string;
  business_id: string;
  category_id: string | null;
} & Record<Counter, string>;

@Injectable()
export class BusinessAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({ name: 'business', factsFor: async (from) => this.factsFor(from) });
  }

  async factsFor(from: Date): Promise<AnalyticsFactDraft[]> {
    const rows = await this.dataSource.query<StatsRow[]>(
      `SELECT s.product_id, p.business_id, p.category_id,
              s.likes, s.wishlists, s.rates, s.gifts, s.create_events, s.shares, s.visits
         FROM product_stats_daily s
         JOIN products p ON p.id = s.product_id
        WHERE s.day = $1::date`,
      [utcDayOf(from)],
    );
    return (Object.keys(COUNTERS) as Counter[]).flatMap((column) =>
      analyticsFactsOf(
        COUNTERS[column],
        rows.map((row) => ({
          subjects: { product: row.product_id, business: row.business_id },
          dims: { category: row.category_id },
          value: row[column],
        })),
      ),
    );
  }
}
