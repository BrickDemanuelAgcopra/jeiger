/**
 * `event`'s figures for §34 (P89 · `ANA-1`, `CS-9` "events by type"): events
 * created, published and cancelled per day, by kind, for the group that ran
 * them and the platform.
 *
 * Read from `events`' own timestamps, so each count is on the day the thing
 * happened. An event with no group (a Date Event, a standalone event) counts on
 * the platform only. The cost-share funnel beyond "created" is the event
 * stream's (`event_funnel.*`), not this source's.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { analyticsFactsOf, type AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

interface EventCountRow {
  group_id: string | null;
  type: string;
  created: string;
  published: string;
  cancelled: string;
}

@Injectable()
export class EventAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'event',
      factsFor: async (from, until) => this.factsFor(from, until),
    });
  }

  async factsFor(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const rows = await this.dataSource.query<EventCountRow[]>(
      `SELECT group_id, type,
              count(*) FILTER (WHERE created_at >= $1 AND created_at < $2) AS created,
              count(*) FILTER (WHERE published_at >= $1 AND published_at < $2) AS published,
              count(*) FILTER (WHERE cancelled_at >= $1 AND cancelled_at < $2) AS cancelled
         FROM events
        WHERE (created_at >= $1 AND created_at < $2)
           OR (published_at >= $1 AND published_at < $2)
           OR (cancelled_at >= $1 AND cancelled_at < $2)
        GROUP BY group_id, type`,
      [from, until],
    );
    const of = (column: 'created' | 'published' | 'cancelled') =>
      rows.map((row) => ({
        subjects: { group: row.group_id },
        dims: { type: row.type },
        value: row[column],
      }));
    return [
      ...analyticsFactsOf('events.created', of('created')),
      ...analyticsFactsOf('events.published', of('published')),
      ...analyticsFactsOf('events.cancelled', of('cancelled')),
    ];
  }
}
