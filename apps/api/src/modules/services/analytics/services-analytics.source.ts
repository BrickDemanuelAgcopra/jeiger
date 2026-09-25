/**
 * `services`' figures for §34 (P89 · `ANA-1`): leads received, quotes sent,
 * leads answered and the minutes each first answer took, per business.
 *
 * Read from `service_leads` and `service_quotes`. A first response is counted
 * on the day it happened, with the minutes from delivery, so the dashboard's
 * average response time (`services.avg_response_minutes`) is the minutes summed
 * over the answers counted — the same "delivered → first response" measure
 * `GET /businesses/:id/services/metrics` reports live.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { analyticsFactsOf, type AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

interface CountRow {
  business_id: string;
  value: string;
}

const perBusiness = (rows: readonly CountRow[]) =>
  rows.map((row) => ({ subjects: { business: row.business_id }, value: row.value }));

@Injectable()
export class ServicesAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'services',
      factsFor: async (from, until) => this.factsFor(from, until),
    });
  }

  async factsFor(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const window = [from, until];
    const [leads, quotes, responses] = await Promise.all([
      this.dataSource.query<CountRow[]>(
        `SELECT business_id, count(*) AS value FROM service_leads
          WHERE created_at >= $1 AND created_at < $2 GROUP BY business_id`,
        window,
      ),
      this.dataSource.query<CountRow[]>(
        `SELECT business_id, count(*) AS value FROM service_quotes
          WHERE created_at >= $1 AND created_at < $2 GROUP BY business_id`,
        window,
      ),
      this.dataSource.query<(CountRow & { minutes: string })[]>(
        `SELECT business_id, count(*) AS value,
                round(SUM(GREATEST(EXTRACT(EPOCH FROM first_response_at - delivered_at), 0)) / 60) AS minutes
           FROM service_leads
          WHERE first_response_at >= $1 AND first_response_at < $2
          GROUP BY business_id`,
        window,
      ),
    ]);
    return [
      ...analyticsFactsOf('services.leads', perBusiness(leads)),
      ...analyticsFactsOf('services.quotes', perBusiness(quotes)),
      ...analyticsFactsOf('services.first_responses', perBusiness(responses)),
      ...analyticsFactsOf(
        'services.response_minutes',
        responses.map((row) => ({ subjects: { business: row.business_id }, value: row.minutes })),
      ),
    ];
  }
}
