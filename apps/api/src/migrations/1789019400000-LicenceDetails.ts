/**
 * A licence's own fields (TASK-327 · `PAGE-2`, `VER-2`). The two notices about
 * its expiry are seeded by `LicenceNotificationTemplates1789019410000`, its own
 * file so a suite that borrows `verifications` need not have the notification
 * tables.
 *
 * `verification_licences` holds what a `license` verification is a licence
 * *for*: the trade, the issuing authority and the region. The number and the
 * expiry are already the request's `reference` and `expires_at`. A table of
 * its own keyed by the verification, rather than columns on `verifications`:
 * only one of the three kinds has these fields, and the suites that borrow
 * `verifications` do not have to learn a column they never read.
 *
 * Written once with the request and never edited — a corrected licence is a
 * new request, reviewed again — so there is no `updated_at`.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LicenceDetails1789019400000 implements MigrationInterface {
  name = 'LicenceDetails1789019400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE verification_licences (
        verification_id   uuid PRIMARY KEY REFERENCES verifications (id) ON DELETE CASCADE,
        trade             text NOT NULL,
        issuing_authority text NOT NULL,
        region            text NOT NULL,
        created_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT verification_licences_trade_check
          CHECK (char_length(trade) BETWEEN 1 AND 120),
        CONSTRAINT verification_licences_authority_check
          CHECK (char_length(issuing_authority) BETWEEN 1 AND 160),
        CONSTRAINT verification_licences_region_check
          CHECK (char_length(region) BETWEEN 1 AND 120)
      )
    `);
    // The sweep's two reads: approved licences by the day they run out.
    await queryRunner.query(`
      CREATE INDEX verifications_license_expiry_idx
        ON verifications (expires_at)
        WHERE kind = 'license' AND status = 'approved' AND expires_at IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX verifications_license_expiry_idx`);
    await queryRunner.query(`DROP TABLE verification_licences`);
  }
}
