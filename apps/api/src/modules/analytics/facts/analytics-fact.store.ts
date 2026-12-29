/* oxlint-disable no-await-in-loop -- `replace` inserts its chunks one after another
   inside one transaction; a transaction's statements run in order anyway. */
/**
 * `analytics_facts` and `analytics_rollup_runs` — every read and write the
 * rollups and the read models make (P89 · `ANA-1`).
 *
 * Raw SQL through the `DataSource` rather than an entity: the table is a
 * narrow fact shape read by aggregate queries, and every write is a
 * set-based replace that an ORM would only get in the way of. Every value is a
 * bound parameter.
 *
 * ## A replace is one transaction
 *
 * `replace` deletes the source's rows for the bucket, inserts the new set and
 * marks the run in one transaction, so a reader sees yesterday's figures or
 * today's, never half of each — the "ranked set replaced whole" rule (P64).
 * Inserts are one `unnest` statement per chunk: a day of stream facts for a
 * busy platform is tens of thousands of rows, and a statement per row would be
 * the slowest part of the whole pass.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  AnalyticsDimension,
  AnalyticsFactDraft,
  AnalyticsGrain,
  AnalyticsSourceName,
  AnalyticsSubjectType,
} from '@jeiger/contracts';
import type { DataSource, EntityManager } from 'typeorm';

/** Rows per `INSERT … SELECT FROM unnest(…)`. Far below PostgreSQL's parameter limit (7 arrays). */
const INSERT_CHUNK = 5_000;

export interface FactBucket {
  readonly grain: AnalyticsGrain;
  readonly bucketStart: Date;
  readonly source: AnalyticsSourceName;
}

/** One stored row, as a read model receives it. */
export interface StoredFact {
  readonly metric: string;
  readonly bucketStart: Date;
  readonly subjectId: string | null;
  readonly dimKey: AnalyticsDimension | null;
  readonly dimValue: string | null;
  readonly currency: string | null;
  readonly value: number;
}

export interface FactQuery {
  readonly grain: AnalyticsGrain;
  readonly metrics: readonly string[];
  readonly subjectType: AnalyticsSubjectType;
  readonly subjectId: string | null;
  /** Inclusive. */
  readonly from: Date;
  /** Exclusive. */
  readonly until: Date;
  /** `true` for the totals only (`dim_key IS NULL`), `false` for the slices only. */
  readonly totals: boolean;
}

interface FactRow {
  metric: string;
  bucket_start: Date;
  subject_id: string | null;
  dim_key: AnalyticsDimension | null;
  dim_value: string | null;
  currency: string | null;
  value: string;
}

/** `''` is how a draft spells "none"; the table spells it NULL. */
const orNull = (value: string): string | null => (value === '' ? null : value);

@Injectable()
export class AnalyticsFactStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Replace everything `bucket.source` wrote for this bucket, and record a successful run. */
  async replace(
    bucket: FactBucket,
    facts: readonly AnalyticsFactDraft[],
    now: Date,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `DELETE FROM analytics_facts WHERE source = $1 AND grain = $2 AND bucket_start = $3`,
        [bucket.source, bucket.grain, bucket.bucketStart],
      );
      for (let index = 0; index < facts.length; index += INSERT_CHUNK) {
        await this.insert(manager, bucket, facts.slice(index, index + INSERT_CHUNK), now);
      }
      await manager.query(
        `INSERT INTO analytics_rollup_runs (grain, bucket_start, source, succeeded_at, facts)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (grain, bucket_start, source) DO UPDATE
           SET succeeded_at = EXCLUDED.succeeded_at,
               facts = EXCLUDED.facts,
               failed_at = NULL,
               error = NULL`,
        [bucket.grain, bucket.bucketStart, bucket.source, now, facts.length],
      );
    });
  }

  /**
   * Record that a source could not answer for a bucket. Leaves its previous
   * facts and its previous `succeeded_at` alone — see the migration.
   */
  async recordFailure(bucket: FactBucket, error: string, now: Date): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO analytics_rollup_runs (grain, bucket_start, source, failed_at, error)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (grain, bucket_start, source) DO UPDATE
         SET failed_at = EXCLUDED.failed_at, error = EXCLUDED.error`,
      [bucket.grain, bucket.bucketStart, bucket.source, now, error.slice(0, 2_000)],
    );
  }

  /** Every fact one source wrote at one grain in `[from, until)` — the day pass reads the hours. */
  async factsOfSource(
    source: AnalyticsSourceName,
    grain: AnalyticsGrain,
    from: Date,
    until: Date,
  ): Promise<AnalyticsFactDraft[]> {
    const rows = await this.dataSource.query<(FactRow & { subject_type: AnalyticsSubjectType })[]>(
      `SELECT metric, bucket_start, subject_type, subject_id, dim_key, dim_value, currency, value
         FROM analytics_facts
        WHERE source = $1 AND grain = $2 AND bucket_start >= $3 AND bucket_start < $4`,
      [source, grain, from, until],
    );
    return rows.map((row) => ({
      metric: row.metric,
      subjectType: row.subject_type,
      subjectId: row.subject_id,
      dimKey: row.dim_key ?? '',
      dimValue: row.dim_value ?? '',
      currency: row.currency ?? '',
      value: Number(row.value),
    }));
  }

  /** The facts a read model asks for. */
  async facts(query: FactQuery): Promise<StoredFact[]> {
    if (query.metrics.length === 0) return [];
    const rows = await this.dataSource.query<FactRow[]>(
      `SELECT metric, bucket_start, subject_id, dim_key, dim_value, currency, value
         FROM analytics_facts
        WHERE subject_type = $1
          AND subject_id IS NOT DISTINCT FROM $2
          AND grain = $3
          AND metric = ANY($4::text[])
          AND bucket_start >= $5 AND bucket_start < $6
          AND (dim_key IS NULL) = $7`,
      [
        query.subjectType,
        query.subjectId,
        query.grain,
        [...query.metrics],
        query.from,
        query.until,
        query.totals,
      ],
    );
    return rows.map(toStored);
  }

  /**
   * TASK-337 · the day-grain totals of several subjects of one type at once —
   * an organization's locations, read in one query rather than one per listing.
   */
  async factsOfSubjects(query: {
    readonly subjectType: AnalyticsSubjectType;
    readonly subjectIds: readonly string[];
    readonly metrics: readonly string[];
    readonly from: Date;
    readonly until: Date;
  }): Promise<StoredFact[]> {
    if (query.metrics.length === 0 || query.subjectIds.length === 0) return [];
    const rows = await this.dataSource.query<FactRow[]>(
      `SELECT metric, bucket_start, subject_id, dim_key, dim_value, currency, value
         FROM analytics_facts
        WHERE subject_type = $1
          AND subject_id = ANY($2::uuid[])
          AND grain = 'day'
          AND metric = ANY($3::text[])
          AND bucket_start >= $4 AND bucket_start < $5
          AND dim_key IS NULL`,
      [query.subjectType, [...query.subjectIds], [...query.metrics], query.from, query.until],
    );
    return rows.map(toStored);
  }

  /**
   * The days in `[from, until)` each source has answered for, successfully.
   *
   * A source is measured on a day when its day-grain run has a `succeeded_at`,
   * whatever happened to a later attempt.
   */
  async measuredDays(
    sources: readonly AnalyticsSourceName[],
    from: Date,
    until: Date,
  ): Promise<Map<AnalyticsSourceName, Set<string>>> {
    const measured = new Map<AnalyticsSourceName, Set<string>>(
      sources.map((source) => [source, new Set<string>()]),
    );
    if (sources.length === 0) return measured;
    const rows = await this.dataSource.query<{ source: AnalyticsSourceName; day: string }[]>(
      `SELECT source, to_char(bucket_start AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
         FROM analytics_rollup_runs
        WHERE grain = 'day'
          AND source = ANY($1::text[])
          AND bucket_start >= $2 AND bucket_start < $3
          AND succeeded_at IS NOT NULL`,
      [[...sources], from, until],
    );
    for (const row of rows) measured.get(row.source)?.add(row.day);
    return measured;
  }

  /** The subjects that led one metric over a range — HOME-6's "by product/business". */
  async top(input: {
    readonly metric: string;
    readonly subjectType: Exclude<AnalyticsSubjectType, 'platform'>;
    readonly from: Date;
    readonly until: Date;
    readonly limit: number;
  }): Promise<{ subjectId: string; currency: string | null; total: number }[]> {
    const rows = await this.dataSource.query<
      { subject_id: string; currency: string | null; total: string }[]
    >(
      `SELECT subject_id, currency, SUM(value) AS total
         FROM analytics_facts
        WHERE grain = 'day' AND metric = $1 AND subject_type = $2
          AND dim_key IS NULL
          AND bucket_start >= $3 AND bucket_start < $4
        GROUP BY subject_id, currency
        ORDER BY SUM(value) DESC, subject_id
        LIMIT $5`,
      [input.metric, input.subjectType, input.from, input.until, input.limit],
    );
    return rows.map((row) => ({
      subjectId: row.subject_id,
      currency: row.currency,
      total: Number(row.total),
    }));
  }

  private async insert(
    manager: EntityManager,
    bucket: FactBucket,
    facts: readonly AnalyticsFactDraft[],
    now: Date,
  ): Promise<void> {
    if (facts.length === 0) return;
    await manager.query(
      `INSERT INTO analytics_facts
         (grain, bucket_start, source, computed_at,
          metric, subject_type, subject_id, dim_key, dim_value, currency, value)
       SELECT $1, $2, $3, $4, f.metric, f.subject_type, f.subject_id, f.dim_key, f.dim_value, f.currency, f.value
         FROM unnest($5::text[], $6::text[], $7::uuid[], $8::text[], $9::text[], $10::text[], $11::bigint[])
           AS f(metric, subject_type, subject_id, dim_key, dim_value, currency, value)`,
      [
        bucket.grain,
        bucket.bucketStart,
        bucket.source,
        now,
        facts.map((fact) => fact.metric),
        facts.map((fact) => fact.subjectType),
        facts.map((fact) => fact.subjectId),
        facts.map((fact) => orNull(fact.dimKey)),
        facts.map((fact) => orNull(fact.dimValue)),
        facts.map((fact) => orNull(fact.currency)),
        facts.map((fact) => Math.round(fact.value)),
      ],
    );
  }
}

function toStored(row: FactRow): StoredFact {
  return {
    metric: row.metric,
    bucketStart: row.bucket_start,
    subjectId: row.subject_id,
    dimKey: row.dim_key,
    dimValue: row.dim_value,
    currency: row.currency,
    value: Number(row.value),
  };
}
