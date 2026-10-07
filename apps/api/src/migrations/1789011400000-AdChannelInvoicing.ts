/**
 * Invoicing email placements and syndicated spend — TASK-106k (`MON-3`
 * "syndicated and email ads"; feature map §39; ADR-169; PRD §12 q1126–q1128).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `ad_invoice_email_lines` | one email send group, on the one invoice that billed it (append-only) |
 * | `ad_invoice_syndication_lines` | one difference of one syndicated campaign-day, on the invoice that billed it (append-only) |
 *
 * `ad_invoices` gains the two new parts of a business's daily invoice:
 * `email_millis` (exact) and `email_minor` (rounded down), `syndicated_minor`
 * (the network gross billed) and `syndicated_share_minor` (what of it JEIGER
 * owes the networks).
 *
 * ## What the database holds
 *
 * 1. **A send group is billed once** (`UNIQUE (send_id)`), whatever day's run
 *    claims it.
 * 2. **A syndicated day is billed by difference**: a network may restate a day,
 *    so a day may have several lines, and what is billed of it is their sum.
 * 3. **A business's invoice is the sum of its parts** — the auction's spend
 *    rounded down, the email part rounded down, and the syndicated gross
 *    (`ad_invoices_parts_check`, added `NOT VALID` so the previous release's
 *    rows are not re-read; every row written since obeys it). An
 *    organization's contract invoice (P101c) is its terms', not this sum.
 *
 * Lines are append-only row by row (no UPDATE, no DELETE), like
 * `ad_syndication_daily`; a `TRUNCATE` is left to a test reset, because every
 * ad suite's `TRUNCATE ad_campaigns … CASCADE` reaches them. `down` drops
 * freely for the same reason (the TASK-106i rule).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AdChannelInvoicing1789011400000 implements MigrationInterface {
  name = 'AdChannelInvoicing1789011400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE ad_invoices
        ADD COLUMN email_millis bigint NOT NULL DEFAULT 0,
        ADD COLUMN email_minor bigint NOT NULL DEFAULT 0,
        ADD COLUMN syndicated_minor bigint NOT NULL DEFAULT 0,
        ADD COLUMN syndicated_share_minor bigint NOT NULL DEFAULT 0,
        ADD CONSTRAINT ad_invoices_email_check
          CHECK (email_millis >= 0 AND email_minor = floor(email_millis / 1000)),
        ADD CONSTRAINT ad_invoices_syndicated_check CHECK (syndicated_minor >= 0)
    `);
    await queryRunner.query(`
      ALTER TABLE ad_invoices
        ADD CONSTRAINT ad_invoices_parts_check CHECK (
          contract_id IS NOT NULL
          OR amount_minor = floor(spend_millis / 1000) + email_minor + syndicated_minor
        ) NOT VALID
    `);

    await queryRunner.query(`
      CREATE TABLE ad_invoice_email_lines (
        invoice_id uuid NOT NULL REFERENCES ad_invoices (id),
        send_id uuid NOT NULL REFERENCES email_ad_sends (id),
        booking_id uuid NOT NULL REFERENCES email_ad_bookings (id),
        recipients integer NOT NULL CHECK (recipients >= 0),
        price_per_thousand_minor bigint NOT NULL CHECK (price_per_thousand_minor >= 0),
        millis bigint NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_invoice_email_lines_send_unique UNIQUE (send_id),
        CONSTRAINT ad_invoice_email_lines_millis_check
          CHECK (millis = price_per_thousand_minor * recipients)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_invoice_email_lines_invoice ON ad_invoice_email_lines (invoice_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE ad_invoice_syndication_lines (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        invoice_id uuid NOT NULL REFERENCES ad_invoices (id),
        daily_id uuid NOT NULL REFERENCES ad_syndication_daily (id),
        gross_minor bigint NOT NULL,
        share_minor bigint NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_invoice_syndication_lines_once UNIQUE (invoice_id, daily_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_invoice_syndication_lines_daily ON ad_invoice_syndication_lines (daily_id)`,
    );

    for (const table of ['ad_invoice_email_lines', 'ad_invoice_syndication_lines']) {
      // oxlint-disable-next-line no-await-in-loop -- two tables, in order.
      await queryRunner.query(`
        CREATE FUNCTION ${table}_append_only() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION '${table} is append-only' USING ERRCODE = '0A000';
        END;
        $$ LANGUAGE plpgsql
      `);
      // oxlint-disable-next-line no-await-in-loop
      await queryRunner.query(`
        CREATE TRIGGER ${table}_no_change BEFORE UPDATE OR DELETE ON ${table}
        FOR EACH ROW EXECUTE FUNCTION ${table}_append_only()
      `);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['ad_invoice_syndication_lines', 'ad_invoice_email_lines']) {
      // oxlint-disable-next-line no-await-in-loop -- two tables, in order.
      await queryRunner.query(`DROP TABLE IF EXISTS ${table}`);
      // oxlint-disable-next-line no-await-in-loop
      await queryRunner.query(`DROP FUNCTION IF EXISTS ${table}_append_only()`);
    }
    await queryRunner.query(`
      ALTER TABLE ad_invoices
        DROP CONSTRAINT IF EXISTS ad_invoices_parts_check,
        DROP CONSTRAINT IF EXISTS ad_invoices_syndicated_check,
        DROP CONSTRAINT IF EXISTS ad_invoices_email_check,
        DROP COLUMN IF EXISTS syndicated_share_minor,
        DROP COLUMN IF EXISTS syndicated_minor,
        DROP COLUMN IF EXISTS email_minor,
        DROP COLUMN IF EXISTS email_millis
    `);
  }
}
