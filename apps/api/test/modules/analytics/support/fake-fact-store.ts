/**
 * An in-memory `AnalyticsFactStore` with the real one's semantics: `replace`
 * swaps one source's rows for one bucket and marks the run, `recordFailure`
 * leaves both the rows and the last success alone, and reads filter exactly as
 * the SQL does (`dim_key IS NULL` for totals, `IS NOT DISTINCT FROM` subject).
 */

import {
  utcDayOf,
  type AnalyticsFactDraft,
  type AnalyticsGrain,
  type AnalyticsSourceName,
} from '@jeiger/contracts';

import type {
  AnalyticsFactStore,
  FactBucket,
  FactQuery,
  StoredFact,
} from '../../../../src/modules/analytics/facts/analytics-fact.store.js';

interface Row extends AnalyticsFactDraft {
  readonly grain: AnalyticsGrain;
  readonly bucketStart: Date;
  readonly source: AnalyticsSourceName;
}

interface Run {
  succeededAt: Date | null;
  facts: number;
  failedAt: Date | null;
  error: string | null;
}

const runKey = (bucket: FactBucket): string =>
  `${bucket.grain}|${bucket.bucketStart.toISOString()}|${bucket.source}`;

export class FakeFactStore {
  rows: Row[] = [];
  readonly runs = new Map<string, Run>();

  asStore(): AnalyticsFactStore {
    return this as unknown as AnalyticsFactStore;
  }

  async replace(
    bucket: FactBucket,
    facts: readonly AnalyticsFactDraft[],
    now: Date,
  ): Promise<void> {
    this.rows = this.rows.filter(
      (row) =>
        !(
          row.source === bucket.source &&
          row.grain === bucket.grain &&
          row.bucketStart.getTime() === bucket.bucketStart.getTime()
        ),
    );
    this.rows.push(
      ...facts.map((fact) => ({
        ...fact,
        grain: bucket.grain,
        bucketStart: bucket.bucketStart,
        source: bucket.source,
      })),
    );
    this.runs.set(runKey(bucket), {
      succeededAt: now,
      facts: facts.length,
      failedAt: null,
      error: null,
    });
  }

  async recordFailure(bucket: FactBucket, error: string, now: Date): Promise<void> {
    const previous = this.runs.get(runKey(bucket));
    this.runs.set(runKey(bucket), {
      succeededAt: previous?.succeededAt ?? null,
      facts: previous?.facts ?? 0,
      failedAt: now,
      error,
    });
  }

  run(bucket: FactBucket): Run | undefined {
    return this.runs.get(runKey(bucket));
  }

  async factsOfSource(
    source: AnalyticsSourceName,
    grain: AnalyticsGrain,
    from: Date,
    until: Date,
  ): Promise<AnalyticsFactDraft[]> {
    return this.rows
      .filter(
        (row) =>
          row.source === source &&
          row.grain === grain &&
          row.bucketStart >= from &&
          row.bucketStart < until,
      )
      .map(({ metric, subjectType, subjectId, dimKey, dimValue, currency, value }) => ({
        metric,
        subjectType,
        subjectId,
        dimKey,
        dimValue,
        currency,
        value,
      }));
  }

  async facts(query: FactQuery): Promise<StoredFact[]> {
    return this.rows
      .filter(
        (row) =>
          row.subjectType === query.subjectType &&
          row.subjectId === query.subjectId &&
          row.grain === query.grain &&
          query.metrics.includes(row.metric) &&
          row.bucketStart >= query.from &&
          row.bucketStart < query.until &&
          (row.dimKey === '') === query.totals,
      )
      .map((row) => ({
        metric: row.metric,
        bucketStart: row.bucketStart,
        subjectId: row.subjectId,
        dimKey: row.dimKey === '' ? null : row.dimKey,
        dimValue: row.dimValue === '' ? null : row.dimValue,
        currency: row.currency === '' ? null : row.currency,
        value: row.value,
      }));
  }

  async measuredDays(
    sources: readonly AnalyticsSourceName[],
    from: Date,
    until: Date,
  ): Promise<Map<AnalyticsSourceName, Set<string>>> {
    const measured = new Map<AnalyticsSourceName, Set<string>>(sources.map((s) => [s, new Set()]));
    for (const [key, run] of this.runs) {
      const [grain, start, source] = key.split('|') as [string, string, AnalyticsSourceName];
      const at = new Date(start);
      if (grain !== 'day' || run.succeededAt === null || at < from || at >= until) continue;
      measured.get(source)?.add(utcDayOf(at));
    }
    return measured;
  }

  async top(input: {
    metric: string;
    subjectType: string;
    from: Date;
    until: Date;
    limit: number;
  }): Promise<{ subjectId: string; currency: string | null; total: number }[]> {
    const totals = new Map<string, { subjectId: string; currency: string | null; total: number }>();
    for (const row of this.rows) {
      if (
        row.grain !== 'day' ||
        row.metric !== input.metric ||
        row.subjectType !== input.subjectType ||
        row.dimKey !== '' ||
        row.bucketStart < input.from ||
        row.bucketStart >= input.until ||
        row.subjectId === null
      ) {
        continue;
      }
      const key = `${row.subjectId}|${row.currency}`;
      const entry = totals.get(key) ?? {
        subjectId: row.subjectId,
        currency: row.currency === '' ? null : row.currency,
        total: 0,
      };
      entry.total += row.value;
      totals.set(key, entry);
    }
    return [...totals.values()]
      .toSorted((a, b) => b.total - a.total || a.subjectId.localeCompare(b.subjectId))
      .slice(0, input.limit);
  }
}
