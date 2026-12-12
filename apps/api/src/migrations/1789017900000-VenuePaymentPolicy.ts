/**
 * TASK-279 (`BIZ-11`; PRD §12 q1497): a court payment copies the offer's
 * cancellation policy when it opens, beside its cut-off — `final_resale`
 * refunds an organizer's withdrawal never, `cutoff` before the cut-off.
 *
 * **Backward-compatible.** A column with a default; the release before reads
 * and writes the table without it and every row it writes reads as `cutoff`.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_CANCELLATION_POLICIES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenuePaymentPolicy1789017900000 implements MigrationInterface {
  name = 'VenuePaymentPolicy1789017900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE venue_booking_payments
         ADD COLUMN cancellation_policy text NOT NULL DEFAULT 'cutoff'`,
    );
    await queryRunner.query(
      `ALTER TABLE venue_booking_payments
         ADD CONSTRAINT venue_booking_payments_policy_check
         CHECK (cancellation_policy IN (${list(VENUE_CANCELLATION_POLICIES)}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE venue_booking_payments DROP COLUMN IF EXISTS cancellation_policy`,
    );
  }
}
