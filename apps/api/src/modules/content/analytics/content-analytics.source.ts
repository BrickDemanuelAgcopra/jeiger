/**
 * `content`'s figures for §34 (P89 · `ANA-1`): reviews written per day, for the
 * business or group reviewed and for the platform by what was reviewed.
 *
 * A count, never an average: the average a card shows is `REV-1`'s aggregate,
 * with its own hidden-below-threshold rule, and a second average computed here
 * would one day disagree with it in public (PRD §12 q62). A review a moderator
 * removed does not count; one still pending does, because it was written.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { analyticsFactsOf, type AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

@Injectable()
export class ContentAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'content',
      factsFor: async (from, until) => this.factsFor(from, until),
    });
  }

  async factsFor(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const rows = await this.dataSource.query<
      { entity_type: string; entity_id: string; value: string }[]
    >(
      `SELECT entity_type, entity_id, count(*) AS value
         FROM reviews
        WHERE status <> 'removed' AND created_at >= $1 AND created_at < $2
        GROUP BY entity_type, entity_id`,
      [from, until],
    );
    return analyticsFactsOf(
      'reviews.created',
      rows.map((row) => ({
        subjects: {
          business: row.entity_type === 'business' ? row.entity_id : null,
          group: row.entity_type === 'group' ? row.entity_id : null,
        },
        dims: { type: row.entity_type },
        value: row.value,
      })),
    );
  }
}
