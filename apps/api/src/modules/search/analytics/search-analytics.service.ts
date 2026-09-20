/**
 * `SRCH-5`'s "search analytics", and feature map §5's "Query analytics
 * dashboard".
 *
 * Two writes per search, to two stores, for two different questions:
 *
 *  - **`analytics_events`** (Cassandra, through `modules/analytics`) is the
 *    event itself, with its filters and its result count. It is the record
 *    P89's rollups read, and it is where a question nobody has asked yet gets
 *    answered from.
 *  - **`search_query_stats`** (Postgres, this module's own table) is the
 *    *aggregate* the dashboard renders. It exists because "top queries" is an
 *    ordering over a counter and Cassandra cannot order by one — so without it
 *    the console would be blank until P89 shipped a rollup job.
 *
 * ## Neither write can fail a search
 *
 * `record` returns `void` and swallows everything. A search that found results
 * and then threw because a counter could not be incremented would be a far
 * worse outcome than a missing row in a dashboard — the rule
 * `ActivityTrailService` and `AnalyticsEventsService` both follow, and the
 * reason `SearchService` fires this without awaiting it.
 *
 * ## Only a keyword search is counted
 *
 * A filter-only browse ("everything near me, open now") has no query text, and
 * a row keyed by the empty string would be a single meaningless counter with
 * the largest number on the dashboard. The *event* is still written, because
 * "how many searches carried no text" is a real question; the aggregate row is
 * not.
 *
 * ## No user id, in any form
 *
 * Neither write carries one. This counts what a population searched for, not
 * what a person did: attributing a query to an account turns it into a browsing
 * history subject to `AUTH-6` erasure, and neither `SRCH-5` nor feature map §5
 * asks for one. PRD §12 question 67.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  normaliseSearchText,
  type SearchAnalyticsSummary,
  type SearchEntityType,
  type SearchQueryStat,
  type SearchTrendingTerm,
} from '@jeiger/contracts';

import { AnalyticsEventsService } from '../../analytics/analytics-events.service.js';
import { ALL_ENTITY_TYPES } from '../search.constants.js';
import { SearchQueryStatRow } from '../entities/search-query-stat.entity.js';

/** The event type this module writes into `analytics_events`. */
export const SEARCH_QUERY_EVENT = 'search.query';

/** What one search did, as the service that ran it saw it. */
export interface SearchPerformed {
  readonly query?: string | undefined;
  /** The indexes actually searched, after `search.index_rules`. */
  readonly types: readonly SearchEntityType[];
  readonly resultCount: number;
  readonly sponsoredCount: number;
  readonly sort: string;
  readonly filterCount: number;
  readonly hasGeo: boolean;
  /** The alpha-2 country the request came from, never one the caller asserted. */
  readonly region?: string | null;
  readonly at?: Date;
}

/** How many rows the dashboard's two top-N lists return. */
const TOP_QUERY_LIMIT = 25;

@Injectable()
export class SearchAnalyticsService {
  private readonly logger = new Logger(SearchAnalyticsService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly events: AnalyticsEventsService,
  ) {}

  /** Record one search. Never throws; callers do not await it. */
  async record(search: SearchPerformed): Promise<void> {
    const at = search.at ?? new Date();

    await this.events.record({
      type: SEARCH_QUERY_EVENT,
      region: search.region ?? null,
      at,
      properties: {
        // The raw phrase, so P89 can analyse what was actually typed. The
        // aggregate below stores the normalised form.
        ...(search.query === undefined ? {} : { query: search.query }),
        types: search.types.join(','),
        resultCount: String(search.resultCount),
        sponsoredCount: String(search.sponsoredCount),
        sort: search.sort,
        filterCount: String(search.filterCount),
        hasGeo: String(search.hasGeo),
      },
    });

    if (search.query === undefined) return;

    try {
      await this.increment(
        normaliseSearchText(search.query),
        search.types.length === 1 ? (search.types[0] as string) : ALL_ENTITY_TYPES,
        search.resultCount === 0,
        at,
      );
    } catch (error) {
      this.logger.error(
        `could not count a search: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  /**
   * The dashboard, over a date range.
   *
   * Two top-N queries and one total, rather than one query the console slices:
   * "most searched" and "most searched and found nothing" are different
   * orderings and each has its own index, so asking for them separately is what
   * lets both be an index scan.
   */
  async summary(from: string, to: string): Promise<SearchAnalyticsSummary> {
    const repository = this.dataSource.getRepository(SearchQueryStatRow);

    const totals = await repository
      .createQueryBuilder('stat')
      .select('COALESCE(SUM(stat.searches), 0)', 'searches')
      .addSelect('COALESCE(SUM(stat.zero_result_searches), 0)', 'zero')
      .where('stat.day BETWEEN :from AND :to', { from, to })
      .getRawOne<{ searches: string; zero: string }>();

    const [topQueries, topZero] = await Promise.all([
      this.topBy('searches', from, to),
      this.topBy('zero_result_searches', from, to),
    ]);

    return {
      from,
      to,
      totalSearches: Number(totals?.searches ?? 0),
      totalZeroResultSearches: Number(totals?.zero ?? 0),
      topQueries,
      topZeroResultQueries: topZero,
    };
  }

  /**
   * `SRCH-2`: phrases beginning with `prefix` that enough people searched for.
   *
   * The aggregate this table already keeps is exactly what a suggestion list
   * wants — what a *population* searched for — and one of the two things that
   * make it safe to publish is here. **`minSearches` is a volume floor**: a
   * phrase searched once is far more likely to be one person's than a phrase
   * searched two hundred times, and publishing it would surface a browsing
   * history this table deliberately does not attribute to anybody.
   *
   * **It counts searches, not searchers**, and it cannot count searchers:
   * `search_query_stats` has no account id, which is the design (PRD §12 q67).
   * One determined person clears any floor. `isPublishableQueryText` — the
   * caller's half — is what catches the phrase no count can, because an address
   * five hundred people searched for is still an address.
   *
   * Summed across entity types and across days rather than taken from the
   * busiest day, so a phrase searched five times over five days clears a floor
   * of five.
   */
  async completions(
    prefix: string,
    from: string,
    minSearches: number,
    limit: number,
  ): Promise<SearchTrendingTerm[]> {
    const normalised = normaliseSearchText(prefix);
    if (normalised.length === 0) return [];

    const rows = await this.dataSource.query<{ query: string; searches: string }[]>(
      `SELECT query, SUM(searches)::bigint AS searches
         FROM search_query_stats
        WHERE day >= $1::date
          AND query LIKE $2
        GROUP BY query
       HAVING SUM(searches) >= $3
        ORDER BY SUM(searches) DESC, query ASC
        LIMIT $4`,
      // `LIKE` with the wildcard appended by the *parameter*, never by
      // interpolation, and the caller's own `%` and `_` escaped first — a
      // searcher typing "100%" must not match every phrase in the table.
      [from, `${escapeLikePattern(normalised)}%`, minSearches, limit],
    );

    return rows.map((row) => ({ text: row.query, searches: Number(row.searches) }));
  }

  /**
   * The most-searched phrases of a recent window.
   *
   * The same floor and the same summing as `completions`, with no prefix. It is
   * a *population* figure in the strictest sense: `search_query_stats` carries
   * no account id in any form, by the design PRD §12 question 67 records, so
   * there is nothing here to attribute and nothing to erase — and, for the same
   * reason, nothing to count distinct people by.
   */
  async trending(from: string, minSearches: number, limit: number): Promise<SearchTrendingTerm[]> {
    const rows = await this.dataSource.query<{ query: string; searches: string }[]>(
      `SELECT query, SUM(searches)::bigint AS searches
         FROM search_query_stats
        WHERE day >= $1::date
        GROUP BY query
       HAVING SUM(searches) >= $2
        ORDER BY SUM(searches) DESC, query ASC
        LIMIT $3`,
      [from, minSearches, limit],
    );

    return rows.map((row) => ({ text: row.query, searches: Number(row.searches) }));
  }

  /* ---------------------------------------------------------------- private */

  /**
   * One upsert per search.
   *
   * `ON CONFLICT … DO UPDATE` rather than a read-then-write, so two API
   * replicas counting the same query in the same millisecond produce two
   * increments rather than one — a read-modify-write would lose one of them,
   * and the dashboard would undercount exactly the queries that are popular
   * enough to matter.
   */
  private async increment(
    query: string,
    entityType: string,
    zeroResults: boolean,
    at: Date,
  ): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO search_query_stats (day, query, entity_type, searches, zero_result_searches, updated_at)
       VALUES ($1::date, $2, $3, 1, $4, now())
       ON CONFLICT (day, query, entity_type) DO UPDATE
         SET searches             = search_query_stats.searches + 1,
             zero_result_searches = search_query_stats.zero_result_searches + $4,
             updated_at           = now()`,
      // The day is UTC and is decided here, once — two processes deriving
      // "today" from a local clock is how a day's counts split across two rows.
      [at.toISOString().slice(0, 10), query, entityType, zeroResults ? 1 : 0],
    );
  }

  /**
   * The top queries of a range, by one of the two counters.
   *
   * The column is interpolated, which is normally the shape CLAUDE.md forbids
   * — so it is a **closed two-value union**, never a caller's string, and the
   * two literals are written here rather than reaching this function from
   * outside. Parameterising an ORDER BY column is not something SQL offers.
   */
  private async topBy(
    column: 'searches' | 'zero_result_searches',
    from: string,
    to: string,
  ): Promise<SearchQueryStat[]> {
    const rows = await this.dataSource.query<
      {
        day: string;
        query: string;
        entity_type: string;
        searches: string;
        zero_result_searches: string;
      }[]
    >(
      `SELECT day, query, entity_type, searches, zero_result_searches
         FROM search_query_stats
        WHERE day BETWEEN $1::date AND $2::date
          AND ${column} > 0
        ORDER BY ${column} DESC, query ASC
        LIMIT $3`,
      [from, to, TOP_QUERY_LIMIT],
    );

    return rows.map((row) => ({
      day: typeof row.day === 'string' ? row.day : new Date(row.day).toISOString().slice(0, 10),
      query: row.query,
      // `'all'` is a primary-key sentinel, because a primary key cannot hold
      // NULL. It reaches the wire as `null`, so a client never learns the
      // column has a spelling for "every index".
      entityType:
        row.entity_type === ALL_ENTITY_TYPES ? null : (row.entity_type as SearchEntityType),
      searches: Number(row.searches),
      zeroResultSearches: Number(row.zero_result_searches),
    }));
  }
}

/**
 * Escape a caller's phrase for use as a `LIKE` prefix.
 *
 * `%` and `_` are wildcards, and a searcher typing "100%" would otherwise match
 * every row in the table — not an injection (the value is still a parameter)
 * but a suggestion panel answering a question nobody asked. The backslash is
 * escaped first, or escaping the other two would produce a dangling one.
 */
export function escapeLikePattern(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}
