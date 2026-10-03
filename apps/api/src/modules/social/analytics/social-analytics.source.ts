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
 *
 * ## Calls (TASK-104c · `SOC-3`, PRD §12 q713's calls item)
 *
 * Four platform figures from the `calls` table, each on the day of its own
 * instant: `calls.placed` on `created_at` (by media and the caller's country
 * at start — a `busy` row is placed and ended in the same instant),
 * `calls.answered` on `answered_at` (by media), `calls.ended` on `ended_at`
 * (by end reason) and `calls.minutes` — the answered seconds of the calls that
 * ended that day, rounded once per day as the receptionist's are. No column
 * that names a person is read: §40's rule for calls is outcomes and quality,
 * never who called whom, and a platform fact has no subject to carry one.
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
    return [...(await this.conversationFacts(from, until)), ...(await this.callFacts(from, until))];
  }

  private async conversationFacts(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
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

  private async callFacts(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const [placed, answered, ended, seconds] = await Promise.all([
      this.dataSource.query<{ media: string; country: string | null; value: string }[]>(
        `SELECT media, caller_country AS country, count(*) AS value
           FROM calls
          WHERE created_at >= $1 AND created_at < $2
          GROUP BY media, caller_country`,
        [from, until],
      ),
      this.dataSource.query<{ media: string; value: string }[]>(
        `SELECT media, count(*) AS value
           FROM calls
          WHERE answered_at >= $1 AND answered_at < $2
          GROUP BY media`,
        [from, until],
      ),
      this.dataSource.query<{ reason: string; value: string }[]>(
        `SELECT end_reason AS reason, count(*) AS value
           FROM calls
          WHERE ended_at >= $1 AND ended_at < $2
          GROUP BY end_reason`,
        [from, until],
      ),
      this.dataSource.query<{ value: string | null }[]>(
        `SELECT sum(duration_seconds) AS value
           FROM calls
          WHERE ended_at >= $1 AND ended_at < $2 AND duration_seconds IS NOT NULL`,
        [from, until],
      ),
    ]);
    return [
      ...analyticsFactsOf(
        'calls.placed',
        placed.map((row) => ({
          dims: { type: row.media, region: row.country?.trim() ?? null },
          value: row.value,
        })),
      ),
      ...analyticsFactsOf(
        'calls.answered',
        answered.map((row) => ({ dims: { type: row.media }, value: row.value })),
      ),
      ...analyticsFactsOf(
        'calls.ended',
        ended.map((row) => ({ dims: { type: row.reason }, value: row.value })),
      ),
      ...analyticsFactsOf('calls.minutes', [
        { value: Math.round(Number(seconds[0]?.value ?? 0) / 60) },
      ]),
    ];
  }
}
