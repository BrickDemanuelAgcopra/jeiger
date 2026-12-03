/**
 * A held approval on a business submission — TASK-254 (`BIZ-2`).
 *
 * An administrator who approves an `add` or `claim` before the submitter has
 * opened the email link no longer gets a refusal: the decision is stored here
 * and applied the moment the address is proven. The row stays `pending`, so no
 * status CHECK changes.
 *
 * **Backward-compatible.** Three nullable columns; the release before reads and
 * writes none of them, and a held approval left behind by a rollback is a
 * pending row the queue still shows.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SubmissionHeldApproval1789016600000 implements MigrationInterface {
  name = 'SubmissionHeldApproval1789016600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE business_submissions
         ADD COLUMN approval_held_at timestamptz,
         ADD COLUMN approval_held_by uuid,
         ADD COLUMN approval_held_decision jsonb,
         ADD CONSTRAINT business_submissions_approval_held_check
           CHECK ((approval_held_at IS NULL) = (approval_held_decision IS NULL))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE business_submissions
         DROP CONSTRAINT IF EXISTS business_submissions_approval_held_check,
         DROP COLUMN IF EXISTS approval_held_decision,
         DROP COLUMN IF EXISTS approval_held_by,
         DROP COLUMN IF EXISTS approval_held_at`,
    );
  }
}
