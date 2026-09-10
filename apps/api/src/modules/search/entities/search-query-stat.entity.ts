/**
 * `search_query_stats` — feature map §5's "Query analytics dashboard".
 *
 * One row per normalised query, per day, per entity type, upserted in place.
 * Every search *also* writes an `analytics_events` row in Cassandra, which is
 * the full event history P89 rolls up; this table exists because the question
 * the dashboard actually asks — "what are people searching for, and what finds
 * nothing?" — is a top-N over an aggregate, and Cassandra cannot order by a
 * counter. Answering it from the event stream would need the rollup job P89
 * owns, and the dashboard would be blank until then.
 *
 * `zeroResultSearches` is counted rather than derived because it is the half
 * worth acting on: a popular query returning nothing is a missing synonym, a
 * missing category or a gap in the directory.
 *
 * **No user id, in any form.** This counts what a population searched for, not
 * what a person did; attributing a query to an account would make it a browsing
 * history subject to `AUTH-6` erasure, and neither `SRCH-5` nor feature map §5
 * asks for one.
 *
 * Both counters are `bigint`, so they are `string` here for the reason
 * `ProductStatsRow`'s are: `node-postgres` returns `int8` as a string and a
 * transformer to `number` would be a silent precision loss.
 */

import { Column, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity({ name: 'search_query_stats' })
/** Top queries for a day. */
@Index('search_query_stats_top_idx', ['day', 'searches'])
export class SearchQueryStatRow {
  /** UTC, decided once at write time — never re-derived from a local clock. */
  @PrimaryColumn({ type: 'date' })
  day!: string;

  /** Normalised: case-folded and whitespace-collapsed, never stemmed. */
  @PrimaryColumn({ type: 'text' })
  query!: string;

  /** One `SearchEntityType`, or `'all'` for a global search across every index. */
  @PrimaryColumn({ name: 'entity_type', type: 'text' })
  entityType!: string;

  @Column({ type: 'bigint', default: 0 })
  searches!: string;

  @Column({ name: 'zero_result_searches', type: 'bigint', default: 0 })
  zeroResultSearches!: string;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
