/* oxlint-disable no-await-in-loop -- pages of one partition are read in order
   (each needs the last page's state), and the hours of a day one after another
   so a day's pass never holds more than one hour of rows. */
/**
 * The event stream, rolled into facts (P89 · `ANA-1`).
 *
 * `analytics_events` is partitioned `((day, hour, event_type))`, so an hour of
 * one event type is exactly one partition — the reason P21 chose that key. An
 * hour's rollup reads one partition per stream metric
 * (`ANALYTICS_STREAM_EVENT_TYPES`), counts the rows with `rollupEventRows`, and
 * replaces the `events` source's facts for that hour. A day is its twenty-four
 * hours re-read (late rows included) and then summed, never counted twice.
 *
 * Reads are paged (`fetchSize`) so a busy partition never arrives as one
 * response, and a handful of partitions are read at once — a day is about a
 * thousand small reads, and one at a time would be most of the nightly pass.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  ANALYTICS_STREAM_EVENT_TYPES,
  rollupEventRows,
  sumFacts,
  utcDayOf,
  type AnalyticsEventRow,
  type AnalyticsFactDraft,
} from '@jeiger/contracts';

import { CassandraService } from '../../../infra/cassandra/cassandra.service.js';
import { AnalyticsParentSubjects } from '../sources/parent-subjects.service.js';
import { AnalyticsFactStore } from '../facts/analytics-fact.store.js';

const PAGE_SIZE = 5_000;
/** Partitions read at once. */
const PARALLEL_PARTITIONS = 8;
const HOUR_MS = 3_600_000;

export class StreamRollupError extends Error {
  constructor(bucket: Date, cause: unknown) {
    super(
      `the event stream for ${bucket.toISOString()} could not be rolled up: ` +
        (cause instanceof Error ? cause.message : 'unknown error'),
      { cause },
    );
    this.name = 'StreamRollupError';
  }
}

@Injectable()
export class StreamRollupService {
  private readonly logger = new Logger(StreamRollupService.name);

  constructor(
    private readonly cassandra: CassandraService,
    private readonly store: AnalyticsFactStore,
    private readonly parents: AnalyticsParentSubjects,
  ) {}

  /** Roll one UTC hour. Records a failed run and rethrows when Cassandra cannot answer. */
  async rollHour(hourStart: Date, now: Date = new Date()): Promise<number> {
    const bucket = { grain: 'hour', bucketStart: hourStart, source: 'events' } as const;
    let facts: AnalyticsFactDraft[];
    try {
      // P101b: a listing's page views also count for its organization that hour.
      // The day below sums these hours, so it is never expanded a second time.
      facts = await this.parents.expand(
        rollupEventRows(await this.rowsOfHour(hourStart)),
        hourStart,
        new Date(hourStart.getTime() + HOUR_MS),
      );
    } catch (error) {
      await this.store.recordFailure(bucket, messageOf(error), now);
      throw new StreamRollupError(hourStart, error);
    }
    await this.store.replace(bucket, facts, now);
    return facts.length;
  }

  /**
   * Re-roll every hour of a UTC day, then write the day as their sum.
   *
   * The day is written only when all twenty-four hours were: a day summed from
   * twenty-three hours would be a number that looks complete and is not.
   */
  async rollDay(dayStart: Date, now: Date = new Date()): Promise<number> {
    const dayEnd = new Date(dayStart.getTime() + 24 * HOUR_MS);
    const bucket = { grain: 'day', bucketStart: dayStart, source: 'events' } as const;
    try {
      for (let hour = 0; hour < 24; hour += 1) {
        await this.rollHour(new Date(dayStart.getTime() + hour * HOUR_MS), now);
      }
    } catch (error) {
      await this.store.recordFailure(bucket, messageOf(error), now);
      throw error;
    }
    const hours = await this.store.factsOfSource('events', 'hour', dayStart, dayEnd);
    const facts = sumFacts(hours);
    await this.store.replace(bucket, facts, now);
    this.logger.log(`rolled ${utcDayOf(dayStart)}: ${facts.length} facts from the event stream`);
    return facts.length;
  }

  private async rowsOfHour(hourStart: Date): Promise<AnalyticsEventRow[]> {
    const day = utcDayOf(hourStart);
    const hour = hourStart.getUTCHours();
    const rows: AnalyticsEventRow[] = [];
    const types = [...ANALYTICS_STREAM_EVENT_TYPES];
    for (let index = 0; index < types.length; index += PARALLEL_PARTITIONS) {
      const batch = await Promise.all(
        types
          .slice(index, index + PARALLEL_PARTITIONS)
          .map(async (type) => this.partition(day, hour, type)),
      );
      for (const partition of batch) rows.push(...partition);
    }
    return rows;
  }

  private async partition(day: string, hour: number, type: string): Promise<AnalyticsEventRow[]> {
    const client = this.cassandra.for('analytics');
    const rows: AnalyticsEventRow[] = [];
    let pageState: string | undefined;
    do {
      const result = await client.execute(
        `SELECT entity_type, entity_id, region, properties
           FROM analytics_events WHERE day = ? AND hour = ? AND event_type = ?`,
        [day, hour, type],
        { fetchSize: PAGE_SIZE, ...(pageState === undefined ? {} : { pageState }) },
      );
      for (const row of result.rows ?? []) {
        const entityId: unknown = row['entity_id'];
        const properties: unknown = row['properties'];
        rows.push({
          eventType: type,
          entityType: (row['entity_type'] as string | null) ?? null,
          entityId: entityId === null || entityId === undefined ? null : String(entityId),
          region: (row['region'] as string | null) ?? null,
          properties:
            properties !== null && typeof properties === 'object'
              ? (properties as Record<string, string>)
              : null,
        });
      }
      pageState = typeof result.pageState === 'string' ? result.pageState : undefined;
    } while (pageState !== undefined);
    return rows;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
