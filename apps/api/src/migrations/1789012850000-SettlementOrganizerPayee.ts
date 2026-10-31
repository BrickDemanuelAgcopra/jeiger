/**
 * A venueless Meetup pays its organizer — TASK-222 (`CS-8`, `PAY-3`; PRD §12
 * q1341, the owner's option B, 2026-10-31; q1342).
 *
 * `settlements.payee_user_id` names the organizer when the settlement pays a
 * person rather than a venue. `settlements_payee_check` ("somebody to pay, or
 * nothing to settle") is re-written so that somebody is exactly one of the two,
 * and `settlements_one_payee_check` refuses both at once.
 *
 * Additive and backward-compatible: the release before this one never writes
 * the column, and a row this release wrote reads to it as a settlement with no
 * venue — its `venuePayable(null)` answers false, so its charge run holds the
 * settlement `venue_not_payable` and takes no money. `down()` drops the column
 * and restores the old CHECK `NOT VALID`, so a database holding an organizer's
 * settlement can still be taken down locally.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SettlementOrganizerPayee1789012850000 implements MigrationInterface {
  name = 'SettlementOrganizerPayee1789012850000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE settlements ADD COLUMN payee_user_id uuid`);
    await queryRunner.query(`ALTER TABLE settlements DROP CONSTRAINT settlements_payee_check`);
    await queryRunner.query(
      `ALTER TABLE settlements ADD CONSTRAINT settlements_payee_check
         CHECK (status = 'not_required' OR num_nonnulls(venue_business_id, payee_user_id) = 1)`,
    );
    await queryRunner.query(
      `ALTER TABLE settlements ADD CONSTRAINT settlements_one_payee_check
         CHECK (num_nonnulls(venue_business_id, payee_user_id) <= 1)`,
    );
    await queryRunner.query(
      `CREATE INDEX settlements_payee_user_idx ON settlements (payee_user_id, created_at DESC)
         WHERE payee_user_id IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS settlements_payee_user_idx`);
    await queryRunner.query(`ALTER TABLE settlements DROP CONSTRAINT settlements_one_payee_check`);
    await queryRunner.query(`ALTER TABLE settlements DROP CONSTRAINT settlements_payee_check`);
    await queryRunner.query(`ALTER TABLE settlements DROP COLUMN payee_user_id`);
    await queryRunner.query(
      `ALTER TABLE settlements ADD CONSTRAINT settlements_payee_check
         CHECK (status = 'not_required' OR venue_business_id IS NOT NULL) NOT VALID`,
    );
  }
}
