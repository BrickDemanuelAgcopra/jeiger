/**
 * The AI receptionist's figures for §34 (P99a · `AIP-1`, feature map §23 "call
 * analytics"; P89's `AnalyticsSourceRegistry`): calls per business by what
 * they came to (`type` = the outcome, `open` for a call still ringing at the
 * end of the day), and the minutes they ran. A call counts on the day it
 * started. Refused and spam calls count too — "what did we miss" is half of
 * what a business asks of a phone line.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { analyticsFactsOf, type AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

@Injectable()
export class ReceptionistAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'receptionist',
      factsFor: async (from, until) => this.factsFor(from, until),
    });
  }

  async factsFor(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const rows = await this.dataSource.query<
      { business_id: string; type: string; value: string; seconds: string }[]
    >(
      `SELECT business_id, COALESCE(outcome, 'open') AS type, count(*) AS value,
              COALESCE(SUM(duration_seconds), 0) AS seconds
         FROM receptionist_calls
        WHERE started_at >= $1 AND started_at < $2
        GROUP BY business_id, COALESCE(outcome, 'open')`,
      [from, until],
    );
    const minutes = new Map<string, number>();
    for (const row of rows) {
      minutes.set(row.business_id, (minutes.get(row.business_id) ?? 0) + Number(row.seconds));
    }
    return [
      ...analyticsFactsOf(
        'receptionist.calls',
        rows.map((row) => ({
          subjects: { business: row.business_id },
          dims: { type: row.type },
          value: row.value,
        })),
      ),
      ...analyticsFactsOf(
        'receptionist.call_minutes',
        [...minutes.entries()].map(([business, seconds]) => ({
          subjects: { business },
          value: Math.round(seconds / 60),
        })),
      ),
    ];
  }
}
