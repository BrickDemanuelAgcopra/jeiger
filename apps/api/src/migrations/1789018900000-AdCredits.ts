/**
 * Ad credits — TASK-318 (`ADS-4`, PRD §12 q1515, PDD §8.17).
 *
 * | object | change |
 * |---|---|
 * | `ad_credits` | new: the append-only ledger (`grant`, `apply`, `void`) per advertiser and currency |
 * | `ad_invoices.credit_minor` | new: what a credit bought back of this invoice's auction spend |
 * | `ad_invoices_parts_check` | re-created: `amount = auction − credit + email + syndicated` |
 * | `ad_invoices_credit_check` | new: `0 <= credit <= auction` |
 * | `ad_invoices.next_retry_at` | new: when a declined card is charged again (q516); `NULL` is never |
 *
 * **Backward-compatible with the release before.** `credit_minor` defaults to
 * 0, so a row the release before inserts satisfies the re-created CHECK exactly
 * as it satisfied the old one. `amount_minor` is already net of the credit, so
 * the release before — which charges `amount_minor` and has never heard of a
 * credit — charges the right amount for an invoice this release raised. Both
 * invoice CHECKs are `NOT VALID`, as the one they replace was: old rows are not
 * re-read.
 *
 * Row triggers only on `ad_credits`, no TRUNCATE trigger: the ads suites reset
 * `ad_invoices … CASCADE`, which reaches this table through `invoice_id`.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { AD_CREDIT_KINDS, AD_CREDIT_SOURCES } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class AdCredits1789018900000 implements MigrationInterface {
  name = 'AdCredits1789018900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE ad_invoices
        ADD COLUMN credit_minor bigint NOT NULL DEFAULT 0,
        ADD COLUMN next_retry_at timestamptz,
        DROP CONSTRAINT ad_invoices_parts_check
    `);
    await queryRunner.query(`
      ALTER TABLE ad_invoices
        ADD CONSTRAINT ad_invoices_parts_check CHECK (
          contract_id IS NOT NULL
          OR amount_minor = floor(spend_millis / 1000) - credit_minor + email_minor + syndicated_minor
        ) NOT VALID,
        ADD CONSTRAINT ad_invoices_credit_check CHECK (
          credit_minor >= 0 AND credit_minor <= floor(spend_millis / 1000)
        ) NOT VALID
    `);
    // The daily run's read: failed invoices whose retry has come due.
    await queryRunner.query(
      `CREATE INDEX ad_invoices_retry_idx ON ad_invoices (next_retry_at) WHERE next_retry_at IS NOT NULL`,
    );
    await queryRunner.query(`
      CREATE TABLE ad_credits (
        id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        -- No foreign key: a listing is the business module's row, as on every ads table.
        business_id   uuid        NOT NULL,
        currency      char(3)     NOT NULL,
        kind          text        NOT NULL,
        amount_minor  bigint      NOT NULL,
        source        text,
        reason        text,
        -- An apply names the invoice it was spent on; a void the grant it takes back.
        invoice_id    uuid        REFERENCES ad_invoices (id) ON DELETE RESTRICT,
        grant_id      uuid        REFERENCES ad_credits (id) ON DELETE RESTRICT,
        created_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_credits_kind_check CHECK (kind IN (${list(AD_CREDIT_KINDS)})),
        CONSTRAINT ad_credits_source_check CHECK (source IN (${list(AD_CREDIT_SOURCES)})),
        CONSTRAINT ad_credits_amount_check CHECK (amount_minor > 0),
        CONSTRAINT ad_credits_shape_check CHECK (
          (kind = 'grant' AND source IS NOT NULL AND reason IS NOT NULL
             AND invoice_id IS NULL AND grant_id IS NULL)
          OR (kind = 'apply' AND invoice_id IS NOT NULL AND grant_id IS NULL AND source IS NULL)
          OR (kind = 'void' AND grant_id IS NOT NULL AND reason IS NOT NULL
             AND invoice_id IS NULL AND source IS NULL)
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_credits_business_idx ON ad_credits (business_id, currency, created_at)`,
    );
    // One apply per invoice, one void per grant: a retried run or a second press changes nothing.
    await queryRunner.query(
      `CREATE UNIQUE INDEX ad_credits_invoice_key ON ad_credits (invoice_id) WHERE kind = 'apply'`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX ad_credits_void_key ON ad_credits (grant_id) WHERE kind = 'void'`,
    );
    await queryRunner.query(`
      CREATE FUNCTION ad_credits_append_only() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'ad_credits is append-only' USING ERRCODE = '0A000';
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER ad_credits_no_change BEFORE UPDATE OR DELETE ON ad_credits
      FOR EACH ROW EXECUTE FUNCTION ad_credits_append_only()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Drops freely: a suite that resets this migration per test must be able to,
    // whatever rows a test left (the TASK-106i rule).
    await queryRunner.query(`DROP TABLE IF EXISTS ad_credits`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS ad_credits_append_only()`);
    await queryRunner.query(`
      ALTER TABLE ad_invoices
        DROP CONSTRAINT IF EXISTS ad_invoices_credit_check,
        DROP CONSTRAINT IF EXISTS ad_invoices_parts_check,
        DROP COLUMN IF EXISTS next_retry_at,
        DROP COLUMN IF EXISTS credit_minor
    `);
    await queryRunner.query(`
      ALTER TABLE ad_invoices
        ADD CONSTRAINT ad_invoices_parts_check CHECK (
          contract_id IS NOT NULL
          OR amount_minor = floor(spend_millis / 1000) + email_minor + syndicated_minor
        ) NOT VALID
    `);
  }
}
