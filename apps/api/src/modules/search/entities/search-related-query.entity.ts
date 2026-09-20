/**
 * `search_related_queries` — feature map §5 row 6's "People also search for".
 *
 * One row per ordered pair of phrases, replaced whole by a nightly build.
 *
 * ## It holds a relation between *phrases*, and nothing about a person
 *
 * The shelf's name promises co-occurrence — "people who searched this also
 * searched that" — and this platform cannot answer that, by design.
 * `search_query_stats` carries no account id and no session id (PRD §12 q67),
 * and `analytics_events` writes `null` into its `user_id` on every search. So
 * there is nothing to co-occur *by*, and creating something would mean starting
 * a browsing history subject to `AUTH-6` where there deliberately is none.
 *
 * What is stored instead is an overlap between what the two phrases **find**:
 * two phrases are related when they return largely the same documents. Every
 * input is already public — a published phrase from the aggregate, and
 * searchable documents — so this table holds no personal data, needs no
 * `DataRightsRegistry` contributor, and an erasure has nothing here to remove.
 * Confirmed with the user before implementation; ADR-094 §4, PRD §12 q574.
 *
 * ## A phrase is in here only if it was publishable
 *
 * The build takes its population from `search_query_stats` through the same two
 * rules the suggestion panel applies — `search.suggestions.minSearches` as a
 * volume floor, and `isPublishableQueryText` on top — because a related phrase
 * is shown to *other* people exactly as a suggestion is. Neither rule is
 * sufficient alone: no count fixes an address five hundred people searched for.
 *
 * ## Both directions are stored
 *
 * The overlap is symmetric, but the *top N* of it is not: a broad phrase may be
 * one of a narrow phrase's strongest relations without the narrow phrase being
 * one of the broad phrase's. Storing `(query, related)` as an ordered pair is
 * what lets each phrase keep its own best eight, and it makes the read one
 * index scan with no `OR`.
 */

import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'search_related_queries' })
/** One phrase's relations, best first. */
@Index('search_related_queries_rank_idx', ['query', 'rank'])
export class SearchRelatedQueryRow {
  /** Normalised the way `search_query_stats` stores it: case-folded, collapsed. */
  @PrimaryColumn({ type: 'text' })
  query!: string;

  @PrimaryColumn({ type: 'text' })
  related!: string;

  /** The Jaccard overlap of the two phrases' top documents, in `(0, 1]`. */
  @Column({ type: 'double precision' })
  score!: number;

  /** Position within this phrase's relations, 1-based. The read orders by it. */
  @Column({ type: 'int' })
  rank!: number;

  /** When the build that wrote this row ran. For the console and for staleness. */
  @Column({ name: 'built_at', type: 'timestamptz' })
  builtAt!: Date;
}
