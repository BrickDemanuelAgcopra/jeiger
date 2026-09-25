/**
 * `identity`'s figures for §34's Super Admin dashboard (P89 · `ANA-1`):
 * accounts created per day by country and account type, and how many accounts
 * existed at the end of the day.
 *
 * Read from `users`, which only this module reads. "Existed" is created before
 * the day ended and not deleted by then, so recomputing an old day answers for
 * that day rather than for today — an account erased since simply stops
 * counting, which is what an erasure is. Nothing here names anybody.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { analyticsFactsOf, regionOrNull, type AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

@Injectable()
export class IdentityAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'identity',
      factsFor: async (from, until) => this.factsFor(from, until),
    });
  }

  async factsFor(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const [registered, total] = await Promise.all([
      this.dataSource.query<{ country: string | null; user_type: string; value: string }[]>(
        `SELECT country, user_type, count(*) AS value
           FROM users
          WHERE created_at >= $1 AND created_at < $2
          GROUP BY country, user_type`,
        [from, until],
      ),
      this.dataSource.query<{ value: string }[]>(
        `SELECT count(*) AS value
           FROM users
          WHERE created_at < $1 AND (deleted_at IS NULL OR deleted_at >= $1)`,
        [until],
      ),
    ]);
    return [
      ...analyticsFactsOf(
        'users.registered',
        registered.map((row) => ({
          dims: { region: regionOrNull(row.country), type: row.user_type },
          value: row.value,
        })),
      ),
      ...analyticsFactsOf(
        'users.total',
        total.map((row) => ({ value: row.value })),
      ),
    ];
  }
}
