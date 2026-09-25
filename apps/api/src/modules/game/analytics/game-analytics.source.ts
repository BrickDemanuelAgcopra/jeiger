/**
 * `game`'s figures for `CS-9`'s "RPS outcomes" and §34's "RPS games/forfeits"
 * (P89 · `ANA-1`): matches created, decided, decided by a forfeit, and decided
 * by the 50/50 fallback because the game server was away.
 *
 * Read from `rps_games`' own timestamps. The per-move log in Cassandra is not
 * read: every figure here is about a match's outcome, which the row states.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { analyticsFactsOf, type AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

interface GameCounts {
  created: string;
  decided: string;
  forfeits: string;
  fallbacks: string;
}

@Injectable()
export class GameAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'game',
      factsFor: async (from, until) => this.factsFor(from, until),
    });
  }

  async factsFor(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const [counts] = await this.dataSource.query<GameCounts[]>(
      `SELECT count(*) FILTER (WHERE created_at >= $1 AND created_at < $2) AS created,
              count(*) FILTER (WHERE decided_at >= $1 AND decided_at < $2) AS decided,
              count(*) FILTER (WHERE decided_at >= $1 AND decided_at < $2
                               AND forfeited_by IS NOT NULL) AS forfeits,
              count(*) FILTER (WHERE fallback_at >= $1 AND fallback_at < $2) AS fallbacks
         FROM rps_games
        WHERE (created_at >= $1 AND created_at < $2)
           OR (decided_at >= $1 AND decided_at < $2)
           OR (fallback_at >= $1 AND fallback_at < $2)`,
      [from, until],
    );
    if (counts === undefined) return [];
    return [
      ...analyticsFactsOf('rps.games_created', [{ value: counts.created }]),
      ...analyticsFactsOf('rps.games_decided', [{ value: counts.decided }]),
      ...analyticsFactsOf('rps.forfeits', [{ value: counts.forfeits }]),
      ...analyticsFactsOf('rps.fallbacks', [{ value: counts.fallbacks }]),
    ];
  }
}
