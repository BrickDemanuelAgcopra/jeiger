/**
 * `dating`'s one figure that is not already a funnel step (P89 · `ANA-1`,
 * feature map §34 "Spotlights"): Spotlights started per day.
 *
 * Likes, passes, SuperSwipes, Notes, matches, first moves and verification
 * are the `dating_funnel.*` event stream (P75) and roll up with it; counting
 * them again here would be two numbers for one thing. Nobody is named.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { analyticsFactsOf, type AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

@Injectable()
export class DatingAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'dating',
      factsFor: async (from, until) => this.factsFor(from, until),
    });
  }

  async factsFor(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const rows = await this.dataSource.query<{ value: string }[]>(
      `SELECT count(*) AS value FROM dating_spotlights WHERE created_at >= $1 AND created_at < $2`,
      [from, until],
    );
    return analyticsFactsOf(
      'dating.spotlights',
      rows.map((row) => ({ value: row.value })),
    );
  }
}
