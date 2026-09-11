/**
 * What the AI console shows: usage, cost, errors and the call log
 * (feature map §33, `AI-1`).
 *
 * ## Aggregation happens here, not in SQL
 *
 * `ai_usage_daily` is already an aggregate — one row per day, account, prompt
 * and model — so a window of a month is thousands of rows, not millions, and
 * summing them in TypeScript costs less than the four `GROUP BY` queries the
 * four slices would otherwise need. When that stops being true the fix is a
 * rollup table, not a smarter query; recorded as a PRD §12 open question.
 *
 * ## Mixed currencies are reported, not converted
 *
 * `ai.model_pricing` names a currency per model, and nothing stops a deployment
 * pricing one model in USD and another in EUR. A total across both would be a
 * number that means nothing, so a bucket carries its own currency and
 * {@link UsageReport.currencies} says how many are in play — a console showing
 * one figure when that is `2` is showing a lie, and this is what lets it know.
 * Converting would need an FX rate, which is a `MON-*` decision this module
 * does not get to make.
 */

import { Injectable } from '@nestjs/common';
import type { AiUsageBucket, AiUsageRow, CurrencyCode } from '@jeiger/contracts';

import { bigintToNumber, type AiUsageDailyRow } from '../entities/ai.entity.js';
import { toUsageRow, UsageStore } from './usage.store.js';

/** The whole window, summed. */
export interface UsageTotals {
  readonly calls: number;
  readonly errors: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costMicros: number;
  readonly currency: CurrencyCode;
}

export interface UsageReport {
  readonly from: string;
  readonly to: string;
  readonly totals: UsageTotals;
  /** Every currency present in the window. More than one means the totals are indicative. */
  readonly currencies: readonly CurrencyCode[];
  readonly byDay: readonly AiUsageBucket[];
  readonly byPrompt: readonly AiUsageBucket[];
  readonly byModel: readonly AiUsageBucket[];
}

/** One prompt's error record over the window. */
export interface ErrorBucket extends AiUsageBucket {
  /** Failed calls as a fraction of all calls, 0–1, rounded to four places. */
  readonly errorRate: number;
}

@Injectable()
export class UsageReportService {
  constructor(private readonly store: UsageStore) {}

  /** Usage and cost, sliced three ways. The console's main screen. */
  async report(from: string, to: string): Promise<UsageReport> {
    const rows = await this.store.listBetween(from, to);
    const currencies = [...new Set(rows.map((row) => row.currency))].toSorted();

    return {
      from,
      to,
      totals: totalsOf(rows, currencies[0] ?? 'USD'),
      currencies,
      byDay: bucketBy(rows, (row) => dayOf(row)),
      byPrompt: bucketBy(rows, (row) => row.promptKey),
      byModel: bucketBy(rows, (row) => row.model),
    };
  }

  /**
   * Prompts that failed, worst rate first.
   *
   * Only prompts with at least one error appear: a list of everything that
   * worked is the usage report, and an operator opening "errors" is asking a
   * narrower question.
   */
  async errors(from: string, to: string): Promise<readonly ErrorBucket[]> {
    const rows = await this.store.listBetween(from, to);

    return bucketBy(
      rows.filter((row) => row.errors > 0),
      (row) => row.promptKey,
    )
      .map((bucket) => ({
        key: bucket.key,
        calls: bucket.calls,
        errors: bucket.errors,
        inputTokens: bucket.inputTokens,
        outputTokens: bucket.outputTokens,
        costMicros: bucket.costMicros,
        currency: bucket.currency,
        errorRate:
          bucket.calls === 0 ? 0 : Math.round((bucket.errors / bucket.calls) * 10_000) / 10_000,
      }))
      .toSorted((left, right) => right.errorRate - left.errorRate);
  }

  /**
   * The call log: every aggregate row in the window, newest day first.
   *
   * **This is the finest grain the platform keeps, and it is deliberately not
   * per call.** The per-call events go to Cassandra `analytics_events`, which
   * `modules/ai` writes and does not read — reading another module's keyspace
   * is the thing CLAUDE.md forbids, and P89 owns the analytics read path. What
   * an operator gets here is still metadata only: prompt, model, token counts,
   * cost, call and error counts, and the account. Never the text, which was
   * never stored (see `UsageService`'s header).
   */
  async log(from: string, to: string, limit: number): Promise<readonly AiUsageRow[]> {
    const rows = await this.store.listBetween(from, to);
    return rows.slice(0, limit).map((row) => toUsageRow(row));
  }
}

function dayOf(row: AiUsageDailyRow): string {
  return typeof row.day === 'string' ? row.day : new Date(row.day).toISOString().slice(0, 10);
}

function totalsOf(rows: readonly AiUsageDailyRow[], currency: CurrencyCode): UsageTotals {
  return rows.reduce<UsageTotals>(
    (total, row) => ({
      calls: total.calls + row.calls,
      errors: total.errors + row.errors,
      inputTokens: total.inputTokens + bigintToNumber(row.inputTokens),
      outputTokens: total.outputTokens + bigintToNumber(row.outputTokens),
      costMicros: total.costMicros + bigintToNumber(row.costMicros),
      currency: total.currency,
    }),
    { calls: 0, errors: 0, inputTokens: 0, outputTokens: 0, costMicros: 0, currency },
  );
}

/**
 * Group rows by one key, summing the counters.
 *
 * A bucket's `currency` is whichever its first row carried. That is honest
 * rather than sloppy: a bucket keyed by *model* can only hold one currency
 * because pricing is per model, and a bucket keyed by day or prompt that spans
 * two is exactly the case {@link UsageReport.currencies} exists to flag.
 */
function bucketBy(
  rows: readonly AiUsageDailyRow[],
  keyOf: (row: AiUsageDailyRow) => string,
): AiUsageBucket[] {
  const buckets = new Map<string, AiUsageBucket>();

  for (const row of rows) {
    const key = keyOf(row);
    const existing = buckets.get(key);
    buckets.set(key, {
      key,
      calls: (existing?.calls ?? 0) + row.calls,
      errors: (existing?.errors ?? 0) + row.errors,
      inputTokens: (existing?.inputTokens ?? 0) + bigintToNumber(row.inputTokens),
      outputTokens: (existing?.outputTokens ?? 0) + bigintToNumber(row.outputTokens),
      costMicros: (existing?.costMicros ?? 0) + bigintToNumber(row.costMicros),
      currency: existing?.currency ?? row.currency,
    });
  }

  return [...buckets.values()].toSorted((left, right) => right.costMicros - left.costMicros);
}
