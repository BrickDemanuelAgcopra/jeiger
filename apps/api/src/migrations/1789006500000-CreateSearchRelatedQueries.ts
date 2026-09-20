/**
 * `SRCH-4` · P83e — "People also search for" (feature map §5 row 6; ADR-094 §4).
 *
 * One table, holding a relation between **phrases** computed from public
 * aggregates. It carries no account id and no session id, for the reason the
 * table it draws its population from does not (PRD §12 q67), so nothing in it
 * is personal and no erasure contributor is needed — which is why the whole
 * feature is one migration and not a lifecycle.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateSearchRelatedQueries1789006500000 implements MigrationInterface {
  name = 'CreateSearchRelatedQueries1789006500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE search_related_queries (
        query    text             NOT NULL,
        related  text             NOT NULL,
        score    double precision NOT NULL,
        rank     int              NOT NULL,
        built_at timestamptz      NOT NULL DEFAULT now(),
        CONSTRAINT search_related_queries_pkey PRIMARY KEY (query, related),
        -- A phrase is not related to itself, and a pair with no overlap is not
        -- a relation: the build drops both rather than storing a zero.
        CONSTRAINT search_related_queries_distinct_check CHECK (query <> related),
        CONSTRAINT search_related_queries_score_check CHECK (score > 0 AND score <= 1),
        CONSTRAINT search_related_queries_rank_check CHECK (rank >= 1),
        -- The same shape search_query_stats enforces, because these phrases
        -- come from there and a row spelled differently could never be found.
        CONSTRAINT search_related_queries_query_check
          CHECK (char_length(query) BETWEEN 1 AND 200 AND query = lower(query)),
        CONSTRAINT search_related_queries_related_check
          CHECK (char_length(related) BETWEEN 1 AND 200 AND related = lower(related))
      )
    `);

    // The only read: one phrase's relations, best first.
    await queryRunner.query(
      `CREATE INDEX search_related_queries_rank_idx
         ON search_related_queries (query, rank)`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE search_related_queries IS 'Feature map §5 "People also search for". A relation between published search phrases, computed nightly from how far their result sets overlap — NOT from co-occurrence, which would need a per-person search history this platform deliberately does not keep (PRD §12 q67, q574). Every input is already public, so there is no personal data here and no erasure contributor. Replaced whole by each build.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN search_related_queries.score IS 'Jaccard overlap of the two phrases'' top documents, in (0, 1]. 1 means both phrases find exactly the same rows.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN search_related_queries.related IS 'Both directions are stored: the overlap is symmetric but each phrase keeps its own best N, and a broad phrase can be a narrow one''s strongest relation without the reverse being true.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS search_related_queries`);
  }
}
