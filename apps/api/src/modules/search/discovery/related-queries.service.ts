/**
 * "People also search for" — the read (feature map §5 row 6; ADR-094 §4).
 *
 * One indexed scan of `search_related_queries`, which a nightly job in the
 * `indexer` deployable builds from public aggregates. Nothing is computed on
 * this path: the relation is a comparison of every published phrase against
 * every other, which is `O(n²)` work that must never happen while somebody is
 * waiting for a page.
 *
 * An empty answer is the correct shipped state. The table is empty until the
 * build has run once, and a deployment whose directory has not been searched
 * enough for any phrase to clear the volume floor will keep it empty — which is
 * "nobody has asked that yet", not a failure.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { normaliseSearchText, type RelatedQueriesResponse } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';

@Injectable()
export class RelatedQueriesService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigStore,
  ) {}

  /**
   * The phrases related to this one, best first.
   *
   * The phrase is normalised the way the aggregate stores it before it is
   * looked up, so "Thai  Food" and "thai food" are one question — and the
   * normalised form goes back on the response, because a client rendering
   * "people also search for" beside what it asked needs to know which spelling
   * was actually answered.
   *
   * `maxPerQuery` bounds the read as well as the build: lowering the setting
   * takes effect on the next request rather than on the next build, so an
   * administrator shortening the list does not wait a day to see it.
   */
  async relatedTo(query: string): Promise<RelatedQueriesResponse> {
    const normalised = normaliseSearchText(query);
    // `recommendation.related` is `global`-scoped: the relation is one table
    // built once for the whole platform, so there is no region to resolve in.
    const settings = await this.config.get('recommendation.related');

    if (!settings.enabled || normalised.length === 0) return { query: normalised, related: [] };

    const rows = await this.dataSource.query<{ related: string; score: number }[]>(
      `SELECT related, score
         FROM search_related_queries
        WHERE query = $1
        ORDER BY rank ASC
        LIMIT $2`,
      [normalised, settings.maxPerQuery],
    );

    return {
      query: normalised,
      related: rows.map((row) => ({ text: row.related, score: Number(row.score) })),
    };
  }
}
