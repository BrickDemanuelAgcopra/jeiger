/**
 * TASK-282 (`EVT-26`, `BIZ-11`; PRD §12 q1494–q1496) — paying a venue by QR,
 * confirmed by the venue.
 *
 * - **`venue_payment_profiles`**: one row per venue — its QR Ph image (a
 *   `venue_payment` media item owned by the business), the account name, the
 *   wallet, instructions, and whether it is in use.
 * - **`venue_booking_payments`** gains the rail (`card`, as every row before,
 *   or `manual_qr`) and the proof: the reference as typed and as compared
 *   (`proof_reference_key`, unique across JEIGER so a receipt cannot be sent
 *   twice), the amount, the receipt, when it was sent, until when the venue may
 *   answer, and the answer with who gave it.
 *
 * **Backward-compatible.** Columns with defaults or nulls and a new table; the
 * release before reads and writes payments without them and every row it
 * writes is `card`.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  VENUE_PAYMENT_RAILS,
  VENUE_PAYMENT_WALLETS,
  VENUE_PROOF_OUTCOMES,
} from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueManualPayments1789017920000 implements MigrationInterface {
  name = 'VenueManualPayments1789017920000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_payment_profiles (
         business_id uuid PRIMARY KEY,
         active boolean NOT NULL DEFAULT false,
         qr_media_id uuid,
         account_name text NOT NULL,
         wallet text NOT NULL,
         instructions text,
         updated_by uuid,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_payment_profiles_wallet_check CHECK (wallet IN (${list(VENUE_PAYMENT_WALLETS)})),
         CONSTRAINT venue_payment_profiles_name_check CHECK (length(account_name) BETWEEN 1 AND 100),
         CONSTRAINT venue_payment_profiles_instructions_check
           CHECK (instructions IS NULL OR length(instructions) <= 500),
         CONSTRAINT venue_payment_profiles_active_check CHECK (NOT active OR qr_media_id IS NOT NULL)
       )`,
    );
    await queryRunner.query(
      `ALTER TABLE venue_booking_payments
         ADD COLUMN rail text NOT NULL DEFAULT 'card',
         ADD COLUMN proof_reference text,
         ADD COLUMN proof_reference_key text,
         ADD COLUMN proof_amount_minor bigint,
         ADD COLUMN proof_media_id uuid,
         ADD COLUMN proof_submitted_at timestamptz,
         ADD COLUMN confirm_by timestamptz,
         ADD COLUMN proof_outcome text,
         ADD COLUMN proof_decided_at timestamptz,
         ADD COLUMN proof_decided_by uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE venue_booking_payments
         ADD CONSTRAINT venue_booking_payments_rail_check CHECK (rail IN (${list(VENUE_PAYMENT_RAILS)}))`,
    );
    await queryRunner.query(
      `ALTER TABLE venue_booking_payments
         ADD CONSTRAINT venue_booking_payments_outcome_check
         CHECK (proof_outcome IN (${list(VENUE_PROOF_OUTCOMES)}))`,
    );
    await queryRunner.query(
      `ALTER TABLE venue_booking_payments
         ADD CONSTRAINT venue_booking_payments_proof_check
         CHECK (proof_submitted_at IS NULL
                OR (rail = 'manual_qr' AND proof_reference_key IS NOT NULL
                    AND proof_amount_minor IS NOT NULL AND proof_media_id IS NOT NULL))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX venue_booking_payments_reference_key
         ON venue_booking_payments (proof_reference_key) WHERE proof_reference_key IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_booking_payments_receipts_idx ON venue_booking_payments (slot_end)
         WHERE proof_media_id IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS venue_booking_payments_receipts_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS venue_booking_payments_reference_key`);
    await queryRunner.query(
      `ALTER TABLE venue_booking_payments
         DROP CONSTRAINT IF EXISTS venue_booking_payments_proof_check,
         DROP CONSTRAINT IF EXISTS venue_booking_payments_outcome_check,
         DROP CONSTRAINT IF EXISTS venue_booking_payments_rail_check,
         DROP COLUMN IF EXISTS proof_decided_by,
         DROP COLUMN IF EXISTS proof_decided_at,
         DROP COLUMN IF EXISTS proof_outcome,
         DROP COLUMN IF EXISTS confirm_by,
         DROP COLUMN IF EXISTS proof_submitted_at,
         DROP COLUMN IF EXISTS proof_media_id,
         DROP COLUMN IF EXISTS proof_amount_minor,
         DROP COLUMN IF EXISTS proof_reference_key,
         DROP COLUMN IF EXISTS proof_reference,
         DROP COLUMN IF EXISTS rail`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS venue_payment_profiles`);
  }
}
