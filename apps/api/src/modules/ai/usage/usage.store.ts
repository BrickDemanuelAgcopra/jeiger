/**
 * The only code that reads or writes `ai_usage_daily`.
 *
 * ## One upsert that adds
 *
 * `INSERT … ON CONFLICT … DO UPDATE SET calls = ai_usage_daily.calls + 1`. Not
 * a read-modify-write: two calls for the same account on the same day arrive
 * concurrently in the ordinary case, and a read-then-write would lose one of
 * them silently — which is the worst failure mode a *counter* can have, because
 * nothing downstream can tell an undercount from low usage.
 *
 * The conflict target is the expression index
 * `(day, COALESCE(user_id, '00000000-…'), prompt_key, model)`. It has to
 * mention `COALESCE` exactly as the index does, because PostgreSQL matches an
 * `ON CONFLICT` inference against the index *expression* — and because two
 * NULLs are distinct in a unique index, which would otherwise make every
 * unattributed call a new row.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { Between, DataSource, Repository, type EntityManager } from 'typeorm';
import type { AiUsageRow, CurrencyCode } from '@jeiger/contracts';

import { AiUsageDailyRow, bigintToNumber } from '../entities/ai.entity.js';

/** The sentinel the expression index collapses an absent account onto. */
const NO_ACCOUNT = '00000000-0000-0000-0000-000000000000';

/** One call's contribution to the aggregate. */
export interface UsageIncrement {
  readonly day: string;
  readonly userId: string | null;
  readonly promptKey: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costMicros: number;
  readonly currency: CurrencyCode;
  /** True when the call failed. Counted in `calls` *and* in `errors`. */
  readonly failed: boolean;
}

@Injectable()
export class UsageStore {
  constructor(
    @InjectRepository(AiUsageDailyRow) private readonly rows: Repository<AiUsageDailyRow>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /**
   * Add one call to its day's row, creating it if it is the first.
   *
   * `errors <= calls` is a CHECK, which is why a failed call increments both:
   * an error that did not also count as a call would make the constraint a
   * statement about nothing and the console's error *rate* uncomputable.
   */
  async increment(increment: UsageIncrement, manager?: EntityManager): Promise<void> {
    const scope = manager ?? this.dataSource.manager;

    await scope.query(
      `INSERT INTO ai_usage_daily
         (day, user_id, prompt_key, model, calls, errors, input_tokens, output_tokens, cost_micros, currency)
       VALUES ($1, $2, $3, $4, 1, $5, $6, $7, $8, $9)
       ON CONFLICT (day, COALESCE(user_id, '${NO_ACCOUNT}'::uuid), prompt_key, model)
       DO UPDATE SET
         calls         = ai_usage_daily.calls + 1,
         errors        = ai_usage_daily.errors + EXCLUDED.errors,
         input_tokens  = ai_usage_daily.input_tokens + EXCLUDED.input_tokens,
         output_tokens = ai_usage_daily.output_tokens + EXCLUDED.output_tokens,
         cost_micros   = ai_usage_daily.cost_micros + EXCLUDED.cost_micros,
         updated_at    = now()`,
      [
        increment.day,
        increment.userId,
        increment.promptKey,
        increment.model,
        increment.failed ? 1 : 0,
        increment.inputTokens,
        increment.outputTokens,
        increment.costMicros,
        increment.currency,
      ],
    );
  }

  /**
   * How many calls this account has made against one prompt today.
   *
   * The whole of `ai_prompts.daily_limit`'s enforcement. It reads the
   * aggregate rather than a Redis counter on purpose: this is a *daily* bound
   * on an expensive call, not a per-second rate limit, so one indexed read per
   * AI call is proportionate — and the number is then the same one the console
   * shows, with no second source of truth to drift.
   */
  async callsToday(day: string, userId: string | null, promptKey: string): Promise<number> {
    const row = (await this.rows
      .createQueryBuilder('u')
      .select('COALESCE(SUM(u.calls), 0)::int', 'calls')
      .where('u.day = :day', { day })
      .andWhere('u.prompt_key = :promptKey', { promptKey })
      .andWhere(userId === null ? 'u.user_id IS NULL' : 'u.user_id = :userId', { userId })
      .getRawOne()) as { calls: number } | undefined;

    return row?.calls ?? 0;
  }

  /** Every row in a window — the dashboard's input, aggregated in the service. */
  listBetween(from: string, to: string): Promise<AiUsageDailyRow[]> {
    return this.rows.find({ where: { day: Between(from, to) }, order: { day: 'DESC' } });
  }

  /** Everything one account has used — the subject-access export. */
  listFor(userId: string): Promise<AiUsageDailyRow[]> {
    return this.rows.find({ where: { userId }, order: { day: 'DESC' }, take: 5_000 });
  }

  /**
   * `AUTH-6`: detach rather than delete.
   *
   * The platform still has to be able to say what it spent last quarter, and
   * the per-account attribution is what the person is entitled to have removed
   * — the same position `transactions` and `invoices` take (ADR-033 §5).
   *
   * Rows are **merged** rather than nulled, because nulling would collide with
   * an existing unattributed row for the same day, prompt and model on the
   * expression index. The merge adds the counters onto that row and deletes the
   * attributed one, which is the only outcome that both detaches and keeps the
   * totals right.
   */
  async detachFrom(userId: string): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      const merged = await manager.query(
        `WITH moved AS (
           DELETE FROM ai_usage_daily
            WHERE user_id = $1
            RETURNING day, prompt_key, model, calls, errors, input_tokens,
                      output_tokens, cost_micros, currency
         )
         INSERT INTO ai_usage_daily
           (day, user_id, prompt_key, model, calls, errors, input_tokens,
            output_tokens, cost_micros, currency)
         SELECT day, NULL, prompt_key, model, SUM(calls), SUM(errors),
                SUM(input_tokens), SUM(output_tokens), SUM(cost_micros), currency
           FROM moved
          GROUP BY day, prompt_key, model, currency
         ON CONFLICT (day, COALESCE(user_id, '${NO_ACCOUNT}'::uuid), prompt_key, model)
         DO UPDATE SET
           calls         = ai_usage_daily.calls + EXCLUDED.calls,
           errors        = ai_usage_daily.errors + EXCLUDED.errors,
           input_tokens  = ai_usage_daily.input_tokens + EXCLUDED.input_tokens,
           output_tokens = ai_usage_daily.output_tokens + EXCLUDED.output_tokens,
           cost_micros   = ai_usage_daily.cost_micros + EXCLUDED.cost_micros,
           updated_at    = now()
         RETURNING 1`,
        [userId],
      );

      return Array.isArray(merged) ? merged.length : 0;
    });
  }

  /** The retention sweep: drop aggregates past `ai.usage_retention_days`. */
  async deleteBefore(day: string): Promise<number> {
    const result = await this.rows
      .createQueryBuilder()
      .delete()
      .from(AiUsageDailyRow)
      .where('day < :day', { day })
      .execute();
    return result.affected ?? 0;
  }
}

/** The row as `@jeiger/contracts` states it — `bigint` columns narrowed. */
export function toUsageRow(row: AiUsageDailyRow): AiUsageRow {
  return {
    day: typeof row.day === 'string' ? row.day : new Date(row.day).toISOString().slice(0, 10),
    userId: row.userId,
    promptKey: row.promptKey,
    model: row.model,
    calls: row.calls,
    errors: row.errors,
    inputTokens: bigintToNumber(row.inputTokens),
    outputTokens: bigintToNumber(row.outputTokens),
    costMicros: bigintToNumber(row.costMicros),
    currency: row.currency,
  };
}

/** The UTC calendar day an instant falls in. Derived by the writer, never the reader. */
export function utcDay(at: Date = new Date()): string {
  return at.toISOString().slice(0, 10);
}
