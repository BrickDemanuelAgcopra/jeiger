/**
 * `social`'s figures for §34 (P89 · `ANA-1`): conversations started per day by
 * kind, and — for a business — the customer conversations that reached its
 * inbox.
 *
 * Counted from `conversations.created_at`. A conversation is a count of
 * threads, not of messages: messages live in Cassandra partitioned by
 * conversation, where a per-day count would be a scan of every thread, and the
 * figure §34 names for a business is "messages" as in "people who wrote to
 * you". Nothing about what anybody wrote is read.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { analyticsFactsOf, type AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

@Injectable()
export class SocialAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'social',
      factsFor: async (from, until) => this.factsFor(from, until),
    });
  }

  async factsFor(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const rows = await this.dataSource.query<
      { kind: string; business_id: string | null; value: string }[]
    >(
      `SELECT kind, business_id, count(*) AS value
         FROM conversations
        WHERE created_at >= $1 AND created_at < $2
        GROUP BY kind, business_id`,
      [from, until],
    );
    return [
      ...analyticsFactsOf(
        'social.conversations',
        rows.map((row) => ({ dims: { type: row.kind }, value: row.value })),
      ),
      ...analyticsFactsOf(
        'social.business_threads',
        rows
          .filter((row) => row.kind === 'user_business')
          .map((row) => ({ subjects: { business: row.business_id }, value: row.value })),
      ),
    ];
  }
}
