/**
 * `trust`'s figures for §34's "moderation, fraud" (P89 · `ANA-1`): cases opened
 * per day by queue, cases resolved, and detections by detector.
 *
 * Counts only — never who was reported, what about, or a score. A detection is
 * counted on the day it was recorded, whether or not it opened a case; the
 * disagreement rate a detector has earned stays Trust ▸ Detections' own figure.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { analyticsFactsOf, type AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

@Injectable()
export class TrustAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'trust',
      factsFor: async (from, until) => this.factsFor(from, until),
    });
  }

  async factsFor(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const window = [from, until];
    const [opened, resolved, detections] = await Promise.all([
      this.dataSource.query<{ queue: string; value: string }[]>(
        `SELECT queue, count(*) AS value FROM cases
          WHERE created_at >= $1 AND created_at < $2 GROUP BY queue`,
        window,
      ),
      this.dataSource.query<{ value: string }[]>(
        `SELECT count(*) AS value FROM cases WHERE resolved_at >= $1 AND resolved_at < $2`,
        window,
      ),
      this.dataSource.query<{ detector: string; value: string }[]>(
        `SELECT detector, count(*) AS value FROM trust_detections
          WHERE created_at >= $1 AND created_at < $2 GROUP BY detector`,
        window,
      ),
    ]);
    return [
      ...analyticsFactsOf(
        'trust.cases_opened',
        opened.map((row) => ({ dims: { type: row.queue }, value: row.value })),
      ),
      ...analyticsFactsOf(
        'trust.cases_resolved',
        resolved.map((row) => ({ value: row.value })),
      ),
      ...analyticsFactsOf(
        'trust.detections',
        detections.map((row) => ({ dims: { type: row.detector }, value: row.value })),
      ),
    ];
  }
}
