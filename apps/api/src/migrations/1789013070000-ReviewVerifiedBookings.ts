/**
 * Verified-booking reviews — TASK-241g (`REV-4`; PRD §12 q1348, ADR-180 §7).
 *
 * `review_verified_bookings` names the booking that verifies a review's writer
 * at the place reviewed. Its own table rather than a `reviews` column, so the
 * suites that borrow `reviews` need nothing; a row is written (or removed) when
 * the review is written or edited.
 *
 * **Backward-compatible.** A new table.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ReviewVerifiedBookings1789013070000 implements MigrationInterface {
  name = 'ReviewVerifiedBookings1789013070000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE review_verified_bookings (
         review_id uuid PRIMARY KEY REFERENCES reviews (id) ON DELETE CASCADE,
         booking_id uuid NOT NULL,
         verified_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS review_verified_bookings`);
  }
}
