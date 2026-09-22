/**
 * `REV-2` and `REV-3` · P85c — who decided a review's recommendation, which
 * review was the day's, and the badge key the recognition engine awards
 * (ADR-101; feature map §16 rows 3 and 7).
 *
 * Three changes, and each is one sentence of the two feature-map rows.
 *
 * ## 1. `reviews` learns who decided, not just what was decided
 *
 * `recommended boolean NOT NULL DEFAULT true` has been there since P22 and its
 * comment reserved it for exactly this prompt. What it could not answer is
 * **who** — and that matters because two things write it: P85b's fake-review
 * detector through `review.recommendation_thresholds`, and a moderator who
 * disagrees. `recommendation_decided_by` is the whole of "a person's decision
 * outranks the machine's": both the scan path and the nightly pass write
 * `WHERE recommendation_decided_by IS NULL`, so a row a moderator has touched
 * is never moved again. `EARNED_BADGES` states the same rule for badges and
 * P50's `suppressed` states it for organizer recognition; this is the third.
 *
 * `recommendation_kind` and `recommendation_score` are the record — the finding
 * and its confidence — so a moderator reading the queue, and an author who
 * asks, are told *why* rather than just *that*. They are NULL on a moderator's
 * decision, which has a reason a person wrote rather than a number.
 *
 * The two CHECKs are written as **implications, never equivalences** (P82b):
 * a score without a kind is nonsense and is refused, but a recommended review
 * with a kind and a score is a perfectly good state — it is a review the
 * detector turned down and a moderator put back.
 *
 * ## 2. `review_of_the_day` stores the pick, not the review
 *
 * One row per UTC day, `picked_for` as the primary key. `review_id` is UNIQUE,
 * which is the "never the same review twice" rule as a database rule rather
 * than as a `NOT EXISTS` the selection has to remember; `ON DELETE CASCADE`
 * means a deleted review takes its day with it rather than leaving a pick that
 * points at nothing.
 *
 * `score` is nullable **and that is the shipped state**: with every weight in
 * `review.review_of_the_day.weights` at zero the pick is a seeded draw, and a
 * null score is how the read tells a console it may not claim a ranking
 * (`pickReviewOfTheDay` returns the same null for the same reason).
 *
 * There is **no region column**. Feature map §16 names "Review of the Day" and
 * states no market scope, and a `?region=` that always fell back to the global
 * row would be a lever that does nothing whatever it is set to — worse than a
 * missing one (P83c). PRD §12 q622 records the question.
 *
 * ## 3. `user_badges_key_check` is rewritten from the catalogue
 *
 * `first_to_review` joins `BADGE_KEYS`, so the CHECK a *long-lived* database
 * carries has to be dropped and re-added — P75's rule, and `RpsBadgeKeys` is
 * the shape, including the `down()` that fails while a row holding the new key
 * exists. `apps/api/test/quality/check-catalogues.snapshot.json` is updated in
 * the same commit, which is what stops the next catalogue change forgetting.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { BADGE_KEYS, POLICY_FINDING_KINDS } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const PRE_P85C_BADGE_KEYS = BADGE_KEYS.filter((key) => key !== 'first_to_review');

export class CreateReviewRecognition1789006900000 implements MigrationInterface {
  name = 'CreateReviewRecognition1789006900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------------- reviews: the record */

    await queryRunner.query(`
      ALTER TABLE reviews
        ADD COLUMN recommendation_kind       text,
        ADD COLUMN recommendation_score      numeric(4,3),
        ADD COLUMN recommendation_decided_by uuid,
        ADD COLUMN recommendation_decided_at timestamptz
    `);

    await queryRunner.query(
      `ALTER TABLE reviews ADD CONSTRAINT reviews_recommendation_kind_check
         CHECK (recommendation_kind IN (${list(POLICY_FINDING_KINDS)}))`,
    );
    // Implications, not equivalences. A recommended review may still carry the
    // finding a moderator overruled.
    await queryRunner.query(
      `ALTER TABLE reviews ADD CONSTRAINT reviews_recommendation_score_check
         CHECK (recommendation_score IS NULL
                OR (recommendation_kind IS NOT NULL
                    AND recommendation_score >= 0 AND recommendation_score <= 1))`,
    );
    await queryRunner.query(
      `ALTER TABLE reviews ADD CONSTRAINT reviews_recommendation_decided_check
         CHECK ((recommendation_decided_at IS NULL) = (recommendation_decided_by IS NULL))`,
    );

    await queryRunner.query(
      `COMMENT ON COLUMN reviews.recommendation_decided_by IS 'REV-2 P85c. The administrator who decided this review''s recommendation by hand. The detector and the nightly pass both write WHERE this IS NULL, so a person''s decision outranks the machine''s — the EARNED_BADGES rule, for reviews.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN reviews.recommendation_kind IS 'REV-2 P85c. The policy-finding kind that decided the recommendation, when a detector did. NULL on a moderator''s decision, which carries a written reason instead.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN reviews.recommendation_score IS 'REV-2 P85c. That finding''s confidence, kept so an appeal can be answered with the number that was in force rather than with today''s.'`,
    );

    /* ---------------------------------------------------- review_of_the_day */

    await queryRunner.query(`
      CREATE TABLE review_of_the_day (
        picked_for date        PRIMARY KEY,
        review_id  uuid        NOT NULL,
        score      numeric(6,3),
        picked_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT review_of_the_day_review_fkey FOREIGN KEY (review_id)
          REFERENCES reviews (id) ON DELETE CASCADE,
        -- Never the same review twice, as a database rule rather than as
        -- something the selection has to remember.
        CONSTRAINT review_of_the_day_review_key UNIQUE (review_id),
        CONSTRAINT review_of_the_day_score_check
          CHECK (score IS NULL OR (score >= 0 AND score <= 1))
      )
    `);
    await queryRunner.query(
      `COMMENT ON TABLE review_of_the_day IS 'REV-2 P85c. One pick per UTC day, global: feature map §16 states no market scope for Review of the Day and PRD §12 q622 records the question. The row stores the key, never a copy of the review — an edited or removed review is what the next reader sees.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN review_of_the_day.score IS 'REV-2 P85c. The weighted score, or NULL when the seeded draw decided — which is the shipped state, because every review.review_of_the_day weight is zero. A console may not claim a ranking against a NULL.'`,
    );

    /* -------------------------------------------------- user_badges_key_check */

    await queryRunner.query(`ALTER TABLE user_badges DROP CONSTRAINT user_badges_key_check`);
    await queryRunner.query(
      `ALTER TABLE user_badges ADD CONSTRAINT user_badges_key_check CHECK (badge_key IN (${list(BADGE_KEYS)}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE user_badges DROP CONSTRAINT user_badges_key_check`);
    // Fails while a `first_to_review` row exists — deliberately, as
    // `RpsBadgeKeys` does: deleting somebody's badge is not a migration's
    // decision to take.
    await queryRunner.query(
      `ALTER TABLE user_badges ADD CONSTRAINT user_badges_key_check CHECK (badge_key IN (${list(PRE_P85C_BADGE_KEYS)}))`,
    );

    await queryRunner.query(`DROP TABLE IF EXISTS review_of_the_day`);

    await queryRunner.query(
      `ALTER TABLE reviews
         DROP CONSTRAINT IF EXISTS reviews_recommendation_decided_check,
         DROP CONSTRAINT IF EXISTS reviews_recommendation_score_check,
         DROP CONSTRAINT IF EXISTS reviews_recommendation_kind_check`,
    );
    await queryRunner.query(`
      ALTER TABLE reviews
        DROP COLUMN IF EXISTS recommendation_decided_at,
        DROP COLUMN IF EXISTS recommendation_decided_by,
        DROP COLUMN IF EXISTS recommendation_score,
        DROP COLUMN IF EXISTS recommendation_kind
    `);
  }
}
