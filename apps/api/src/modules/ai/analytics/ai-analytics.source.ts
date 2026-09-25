/**
 * `ai`'s figures for §34's "AI usage/cost" (P89 · `ANA-1`): calls, failures and
 * cost per day, by prompt.
 *
 * Read from `ai_usage_daily`, already one row per UTC day, account, prompt and
 * model — this regroups it without the account. Cost is in **micro-units** of
 * its currency (ADR-034 §7) and is never added to revenue (PRD §12 q107).
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { analyticsFactsOf, utcDayOf, type AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

interface UsageRow {
  prompt_key: string;
  currency: string;
  calls: string;
  errors: string;
  cost: string;
}

@Injectable()
export class AiAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({ name: 'ai', factsFor: async (from) => this.factsFor(from) });
  }

  async factsFor(from: Date): Promise<AnalyticsFactDraft[]> {
    const rows = await this.dataSource.query<UsageRow[]>(
      `SELECT prompt_key, currency, SUM(calls) AS calls, SUM(errors) AS errors,
              SUM(cost_micros) AS cost
         FROM ai_usage_daily
        WHERE day = $1::date
        GROUP BY prompt_key, currency`,
      [utcDayOf(from)],
    );
    return [
      ...analyticsFactsOf(
        'ai.calls',
        rows.map((row) => ({ dims: { type: row.prompt_key }, value: row.calls })),
      ),
      ...analyticsFactsOf(
        'ai.failures',
        rows.map((row) => ({ dims: { type: row.prompt_key }, value: row.errors })),
      ),
      ...analyticsFactsOf(
        'ai.cost',
        rows.map((row) => ({
          dims: { type: row.prompt_key },
          currency: row.currency,
          value: row.cost,
        })),
      ),
    ];
  }
}
