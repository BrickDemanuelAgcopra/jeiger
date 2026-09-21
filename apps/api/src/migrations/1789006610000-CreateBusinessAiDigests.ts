/**
 * `BIZ-6`, `AI-1` · P84b — one business's generated text (feature map §9, §33;
 * ADR-097).
 *
 * **Its own table rather than columns on `businesses`.** Three reasons, and
 * the third is the one that decided it: the row has a whole provenance beside
 * the text (which prompt, which version, which model, how many reviews it saw)
 * that nothing reading a listing wants; every business read would `SELECT` a
 * paragraph it usually does not render; and withdrawing a digest — which is
 * what happens when moderation drops a listing below `minReviews` — is then a
 * `DELETE` of a row rather than four `UPDATE`s that have to agree.
 *
 * **Not in the search index.** A result card's AI snippet is decorated onto
 * the page from here in one batched read (the P55 rule), because a digest is
 * rewritten on its own schedule and a `dynamic: 'strict'` document is not: an
 * indexed field would mean a mapping change, a rebuild, and a summary stale
 * between them.
 *
 * **Nothing here is personal.** A highlight cites a review id so a reader can
 * check it, and the reviews it quotes are public text on the same page; no
 * author, no account, no address. That is why this table has no data-rights
 * contributor — and the check on that claim is that an erasure which removes a
 * review leaves a highlight pointing at a row that is gone, which the read
 * tolerates (a highlight whose review no longer resolves is rendered without
 * its link) and the next rebuild removes.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateBusinessAiDigests1789006610000 implements MigrationInterface {
  name = 'CreateBusinessAiDigests1789006610000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE business_ai_digests (
        business_id         uuid        NOT NULL,
        summary             text,
        highlights          jsonb       NOT NULL DEFAULT '[]'::jsonb,
        offerings           jsonb       NOT NULL DEFAULT '[]'::jsonb,
        prompt_key          text        NOT NULL,
        prompt_version      int         NOT NULL,
        model               text        NOT NULL,
        source_review_count int         NOT NULL,
        generated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT business_ai_digests_pkey PRIMARY KEY (business_id),
        CONSTRAINT business_ai_digests_business_fkey
          FOREIGN KEY (business_id) REFERENCES businesses (id) ON DELETE CASCADE,
        -- A digest that says nothing is not a digest. The parser drops each
        -- part that cites nothing supplied, and an answer with all three parts
        -- dropped is never written -- this is the database refusing the row
        -- that would claim otherwise.
        CONSTRAINT business_ai_digests_not_empty_check CHECK (
          summary IS NOT NULL
          OR jsonb_array_length(highlights) > 0
          OR jsonb_array_length(offerings) > 0
        ),
        CONSTRAINT business_ai_digests_summary_check
          CHECK (summary IS NULL OR char_length(summary) BETWEEN 1 AND 480),
        CONSTRAINT business_ai_digests_shape_check CHECK (
          jsonb_typeof(highlights) = 'array'
          AND jsonb_typeof(offerings) = 'array'
          AND jsonb_array_length(highlights) <= 5
          AND jsonb_array_length(offerings) <= 5
        ),
        CONSTRAINT business_ai_digests_source_check CHECK (source_review_count >= 0),
        CONSTRAINT business_ai_digests_version_check CHECK (prompt_version >= 1)
      )
    `);

    // The sweep's only query: the oldest digests first, so a deployment whose
    // nightly ceiling is below the number of stale listings works through them
    // rather than rebuilding the same few every night.
    await queryRunner.query(
      `CREATE INDEX business_ai_digests_generated_idx ON business_ai_digests (generated_at)`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE business_ai_digests IS 'Feature map §33 "business summaries, review highlights & insights, Popular Offerings" and §9''s result-card "AI snippet". One model call per business produces all three, written by api-worker and read back by the listing page and by search (decorated onto a page, never indexed). Rendered only while ai.enabled and the ai_business_digest flag are both on: a machine''s text is withdrawn when the machine is switched off, unlike a person''s.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN business_ai_digests.highlights IS 'BusinessHighlight[]: {text, reviewId}. Every highlight names the review it was taken from, because an uncitable highlight is indistinguishable from an invented one. A reviewId whose row has since gone is rendered without its link and removed by the next rebuild.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN business_ai_digests.offerings IS 'BusinessOffering[]: {productId, name, why}. The name is copied from products.name, never the model''s wording of it — a card must not advertise a dish under a name no menu, search or order confirmation agrees with.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN business_ai_digests.source_review_count IS 'How many reviews the listing had when this was written. Half of businessDigestAction: a rebuild is earned by business.ai_digest_refresh.reviewDelta of movement since, whichever direction.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS business_ai_digests`);
  }
}
