/**
 * Sport-specific review criteria — TASK-243h (`REV-4`; PRD §12 q1350, ADR-181 §5).
 *
 * `review_criteria_ratings` holds what a golf or bowling review rated beside
 * its stars: one row per criterion, keyed by the review, so the suites that
 * borrow `reviews` need nothing and deleting a review (or erasing its author)
 * takes its ratings with it. Which criteria a writer may rate is decided by the
 * booking source on every write, never stored here.
 *
 * **Backward-compatible.** A new table the release before never reads.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { RATING_CEILING, RATING_FLOOR, REVIEW_CRITERIA } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class ReviewCriteriaRatings1789013170000 implements MigrationInterface {
  name = 'ReviewCriteriaRatings1789013170000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE review_criteria_ratings (
         review_id uuid NOT NULL REFERENCES reviews (id) ON DELETE CASCADE,
         criterion text NOT NULL,
         rating smallint NOT NULL,
         PRIMARY KEY (review_id, criterion),
         CONSTRAINT review_criteria_ratings_criterion_check CHECK (criterion IN (${list(REVIEW_CRITERIA)})),
         CONSTRAINT review_criteria_ratings_rating_check
           CHECK (rating BETWEEN ${RATING_FLOOR} AND ${RATING_CEILING})
       )`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS review_criteria_ratings`);
  }
}
