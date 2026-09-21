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
 *
 * ## The four slices are `AI_USAGE_DIMENSIONS`, and P84c gave that constant a
 * reader
 *
 * It had been declared in `contracts/src/ai.ts` since P27 and read by nothing:
 * this service hard-coded three slices and the fourth, `user`, did not exist.
 * `SLICE_KEYS` below is now the one place a dimension is turned into a key, so
 * the catalogue and the report cannot drift, and a fifth dimension is a
 * compile error here rather than a column nobody built.
 *
 * ## `byUser` is bounded, and the other three are not
 *
 * A window has as many days, prompts and models as a deployment has — tens,
 * and every one of them belongs on a screen. It has as many **accounts** as
 * used AI, which on a working platform is unbounded, so `byUser` is the top
 * {@link USAGE_TOP_ACCOUNTS} by cost and everything below is summed into one
 * {@link OTHER_ACCOUNTS_KEY} bucket.
 *
 * Summed rather than dropped, because a column of costs that does not add up to
 * the total on the same screen is a dashboard nobody can reconcile against an
 * invoice — `aggregateCounts`' `suppressed` bucket, for the same reason.
 *
 * Calls with **no account** — every job, the indexer, the trash-talk bot — are
 * their own bucket rather than absent. On a deployment running P84b's and
 * P84c's unattended prompts that is most of the bill, and a per-account view
 * that silently omitted it would make the platform's own spend invisible.
 */

import { Injectable } from '@nestjs/common';
import {
  type AiUsageBucket,
  type AiUsageDimension,
  type AiUsageRow,
  type CurrencyCode,
} from '@jeiger/contracts';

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
  /**
   * The costliest accounts, plus one bucket for everything below the cut and
   * one for calls with no account at all. See the header for why it is the only
   * bounded slice and why the remainder is summed rather than dropped.
   */
  readonly byUser: readonly AiUsageBucket[];
}

/**
 * How many accounts `byUser` names before the rest are summed.
 *
 * A console page, not a product rule — the distinction `DEFAULT_LOG_LIMIT`
 * already draws. Fifty is more names than anybody reads and few enough that
 * the response stays a screen rather than a download.
 */
export const USAGE_TOP_ACCOUNTS = 50;

/**
 * The bucket every account below the cut is summed into.
 *
 * Not a uuid, so it can never collide with an account id, and parenthesised so
 * a console rendering ids verbatim shows something a reader understands.
 */
export const OTHER_ACCOUNTS_KEY = '(other accounts)';

/**
 * The bucket for calls with no account: every job, the indexer, and every
 * prompt whose `feature_key` is null.
 */
export const PLATFORM_ACCOUNT_KEY = '(platform)';

/**
 * One key per row, per dimension — the whole of what `AI_USAGE_DIMENSIONS`
 * means, in the one place it means it.
 *
 * `satisfies` rather than a plain object, so adding a dimension to the
 * catalogue and forgetting a slice is a type error here instead of a column
 * that renders empty.
 */
export const SLICE_KEYS = {
  day: (row) => dayOf(row),
  prompt: (row) => row.promptKey,
  model: (row) => row.model,
  user: (row) => row.userId ?? PLATFORM_ACCOUNT_KEY,
} satisfies Record<AiUsageDimension, (row: AiUsageDailyRow) => string>;

/** One prompt's error record over the window. */
export interface ErrorBucket extends AiUsageBucket {
  /** Failed calls as a fraction of all calls, 0–1, rounded to four places. */
  readonly errorRate: number;
}

@Injectable()
export class UsageReportService {
  constructor(private readonly store: UsageStore) {}

  /** Usage and cost, sliced four ways. The console's main screen. */
  async report(from: string, to: string): Promise<UsageReport> {
    const rows = await this.store.listBetween(from, to);
    const currencies = [...new Set(rows.map((row) => row.currency))].toSorted();

    return {
      from,
      to,
      totals: totalsOf(rows, currencies[0] ?? 'USD'),
      currencies,
      byDay: bucketBy(rows, SLICE_KEYS.day),
      byPrompt: bucketBy(rows, SLICE_KEYS.prompt),
      byModel: bucketBy(rows, SLICE_KEYS.model),
      byUser: capped(bucketBy(rows, SLICE_KEYS.user), USAGE_TOP_ACCOUNTS),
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

/**
 * Keep the `limit` costliest buckets and sum the rest into one.
 *
 * The input is already sorted by cost descending, so this is a slice and a
 * fold. The remainder bucket carries the *first* remaining bucket's currency,
 * which is `bucketBy`'s rule and has the same caveat: `UsageReport.currencies`
 * is what tells a console the total is indicative.
 *
 * A remainder of nothing produces no bucket, so a small deployment's report
 * carries no puzzling empty row.
 */
function capped(buckets: readonly AiUsageBucket[], limit: number): AiUsageBucket[] {
  if (buckets.length <= limit) return [...buckets];

  const kept = buckets.slice(0, limit);
  const rest = buckets.slice(limit);
  const remainder = rest.reduce<AiUsageBucket>(
    (total, bucket) => ({
      key: OTHER_ACCOUNTS_KEY,
      calls: total.calls + bucket.calls,
      errors: total.errors + bucket.errors,
      inputTokens: total.inputTokens + bucket.inputTokens,
      outputTokens: total.outputTokens + bucket.outputTokens,
      costMicros: total.costMicros + bucket.costMicros,
      currency: total.currency,
    }),
    {
      key: OTHER_ACCOUNTS_KEY,
      calls: 0,
      errors: 0,
      inputTokens: 0,
      outputTokens: 0,
      costMicros: 0,
      currency: rest[0]?.currency ?? 'USD',
    },
  );

  return [...kept, remainder];
}
