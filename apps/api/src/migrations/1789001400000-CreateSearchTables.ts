/**
 * The two relational tables behind search — `SRCH-5` and feature map §5's
 * "Query analytics dashboard" (P21 · TASK-021).
 *
 * Almost all of search lives in OpenSearch, and deliberately so. These two are
 * here because neither is a document:
 *
 * ## `search_featured_slots` — an editorial decision, not a search result
 *
 * `SRCH-5` requires "sponsored/featured results with clear labeling", and
 * feature map §5 gives the Super Admin "ad-ranking engine, **editorial featured
 * results**". A pinned slot is an administrator's decision about a business,
 * with a window and a reason, and it is audited: it belongs in the
 * transactional store beside every other such decision, not in an index that a
 * reindex rebuilds from scratch. P79's `ads` module will produce slots of the
 * same shape from an auction rather than from a person.
 *
 * **Every scope column is nullable and null means *any*.** A slot with all
 * three null pins its entity on every search of its type; setting `query`,
 * `category_id` or `location_id` narrows it. There is no `UNIQUE` across the
 * scope columns, because two slots at the same scope is exactly how an
 * administrator pins first and second place — `position` orders them, and
 * `rankFeaturedSlots` breaks a full tie on the id so the order is total.
 *
 * `entity_id` carries **no foreign key**, and that is the one surprising choice
 * here. It may name a business, a product, a group or an event, and a single
 * column cannot reference four tables; the alternative — four nullable columns
 * with four keys — would let a row name two entities at once, which is worse
 * than an unreferenced id. What protects the reader instead is that the slot is
 * resolved *through the index*: a slot naming a deleted or unpublished entity
 * finds no document and disappears from results rather than rendering a card
 * with nothing behind it.
 *
 * `note` is `NOT NULL` with a length check rather than optional. An editorial
 * placement with no stated reason is one nobody can review later, and this row
 * is the record a §40 auditor reads.
 *
 * ## `search_query_stats` — the dashboard, not the event stream
 *
 * Every search also writes an `analytics_events` row in Cassandra, which is
 * where P89's rollups and the full event history live. This table exists
 * because the one question feature map §5 actually asks — "what are people
 * searching for, and what finds nothing?" — is a *top-N over an aggregate*, and
 * Cassandra cannot order by a counter. Answering it from the event stream would
 * need either a scan or the rollup job P89 owns, and the dashboard would be
 * blank until P89 shipped.
 *
 * So it is a per-day, per-normalised-query upsert: one row per query per day
 * per entity type, incremented in place. Small (people search for far fewer
 * distinct phrases than they run searches), bounded by the day in the key, and
 * ordered by an index rather than by a scan.
 *
 * `zero_result_searches` is a separate counter rather than a derived one
 * because it is the half of the dashboard worth acting on: a popular query that
 * returns nothing is a missing synonym, a missing category or a gap in the
 * directory, and it has to be answerable without joining against a second
 * source.
 *
 * **The query text is normalised on write** (`normaliseSearchText`: case-folded,
 * whitespace-collapsed, nothing else) so one popular search is one row. It is
 * *not* stemmed — the dashboard has to count what the index was actually asked.
 *
 * **No user id, in any form.** This is a table of what a population searched
 * for, not of what a person searched for; attributing a query to an account
 * would make it a browsing history subject to `AUTH-6` erasure, and neither
 * `SRCH-5` nor feature map §5 asks for one. The `analytics_events` row carries
 * the account id when there is one, under that table's own retention rules.
 *
 * **Nothing is seeded.** Both tables are empty until somebody searches or an
 * administrator pins something. The `search.*` config rows arrive through
 * `insertConfigDefaults` like every other key.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { SEARCH_ENTITY_TYPES } from '@jeiger/contracts';

/** `'business', 'product', …` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateSearchTables1789001400000 implements MigrationInterface {
  name = 'CreateSearchTables1789001400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* -------------------------------------------- search_featured_slots */

    await queryRunner.query(`
      CREATE TABLE search_featured_slots (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        entity_type text        NOT NULL,
        entity_id   uuid        NOT NULL,
        query       text,
        category_id uuid,
        location_id uuid,
        position    integer     NOT NULL DEFAULT 0,
        starts_at   timestamptz,
        ends_at     timestamptz,
        note        text        NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT search_featured_slots_entity_type_check
          CHECK (entity_type IN (${list(SEARCH_ENTITY_TYPES)})),
        CONSTRAINT search_featured_slots_position_check CHECK (position >= 0),
        -- A window that ends before it starts is a slot that never fires; the
        -- console would show it as pinned and nobody would ever see it.
        CONSTRAINT search_featured_slots_window_check
          CHECK (starts_at IS NULL OR ends_at IS NULL OR starts_at < ends_at),
        -- The reason a §40 auditor reads. Empty is not a reason.
        CONSTRAINT search_featured_slots_note_check
          CHECK (char_length(note) BETWEEN 1 AND 500),
        -- Normalised on write, so matching a caller's query is an equality
        -- test rather than a comparison that has to remember to fold case.
        CONSTRAINT search_featured_slots_query_check
          CHECK (query IS NULL OR query = lower(query)),
        -- A merged-away category or a deleted location leaves the slot in
        -- place and widens it, rather than deleting an editorial decision:
        -- the same rule businesses.location_id and products.category_id
        -- both have, and the administrator can see what happened.
        CONSTRAINT search_featured_slots_category_fkey FOREIGN KEY (category_id)
          REFERENCES categories (id) ON DELETE SET NULL,
        CONSTRAINT search_featured_slots_location_fkey FOREIGN KEY (location_id)
          REFERENCES locations (id) ON DELETE SET NULL
      )
    `);

    // The query-time read: every live slot for one entity type. Narrow on
    // purpose — the whole set for a type is a handful of rows, and filtering
    // the three scope dimensions in SQL would need three OR-ed nullable
    // comparisons where `rankFeaturedSlots` does it once, in code both the API
    // and the admin preview run.
    await queryRunner.query(
      `CREATE INDEX search_featured_slots_type_idx
         ON search_featured_slots (entity_type, position)`,
    );
    // "Is this business pinned anywhere?" — the §40 console's entity view, and
    // what stops a second slot being created for an entity by accident.
    await queryRunner.query(
      `CREATE INDEX search_featured_slots_entity_idx ON search_featured_slots (entity_id)`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE search_featured_slots IS 'SRCH-5 editorial sponsored slots. A null scope column means any; specificity then position decides order. entity_id has no foreign key because it may name one of four tables — a slot pointing at a missing entity resolves to no document and simply does not appear.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN search_featured_slots.note IS 'Why this was pinned. Required: an editorial placement with no stated reason is one nobody can review.'`,
    );

    /* ----------------------------------------------- search_query_stats */

    await queryRunner.query(`
      CREATE TABLE search_query_stats (
        day                  date        NOT NULL,
        query                text        NOT NULL,
        entity_type          text        NOT NULL,
        searches             bigint      NOT NULL DEFAULT 0,
        zero_result_searches bigint      NOT NULL DEFAULT 0,
        updated_at           timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT search_query_stats_pkey PRIMARY KEY (day, query, entity_type),
        CONSTRAINT search_query_stats_entity_type_check
          CHECK (entity_type IN (${list(SEARCH_ENTITY_TYPES)}, 'all')),
        CONSTRAINT search_query_stats_query_check
          CHECK (char_length(query) BETWEEN 1 AND 200 AND query = lower(query)),
        CONSTRAINT search_query_stats_searches_check CHECK (searches >= 0),
        CONSTRAINT search_query_stats_zero_check
          CHECK (zero_result_searches >= 0 AND zero_result_searches <= searches)
      )
    `);

    // The dashboard: top queries over a date range, and top queries that found
    // nothing. Two indexes rather than one, because a single index ordered by
    // `searches` cannot serve "ordered by zero results" without a sort.
    await queryRunner.query(
      `CREATE INDEX search_query_stats_top_idx
         ON search_query_stats (day, searches DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX search_query_stats_zero_idx
         ON search_query_stats (day, zero_result_searches DESC)
         WHERE zero_result_searches > 0`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE search_query_stats IS 'Feature map §5 query analytics. One row per normalised query per day per entity type, upserted in place. No user id in any form: this counts what a population searched for, not what a person did. The per-event record is Cassandra analytics_events.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN search_query_stats.entity_type IS 'The single type searched, or ''all'' when the caller searched every enabled index — which is the SRCH-1 global search and is a different question from a business search that happened to return nothing.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS search_query_stats`);
    await queryRunner.query(`DROP TABLE IF EXISTS search_featured_slots`);
  }
}
