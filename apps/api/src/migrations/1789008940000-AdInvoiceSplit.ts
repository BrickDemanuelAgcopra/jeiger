/**
 * TASK-092h · `MON-5` — the advertising invoice's CPC/CPM and per-market split
 * (PRD §12 q512, q786; ADR-127).
 *
 * A postpaid advertising invoice is one charge and one `ad_spend` ledger row on
 * stream `ad_cpc`, whatever mix of CPC and CPM campaigns, in whatever markets,
 * accrued it (P79, P92a). That stays true — invoicing per market would change
 * what an advertiser is charged (q786). What changes is the report:
 * `ad_invoices.split_json` (`AdInvoiceSplitSchema`) is written **when the
 * invoice is raised**, from the statistics rows it claims, apportioned exactly
 * (`adInvoiceSplit`), and frozen like the invoice's amount. An invoice raised
 * before this migration carries none and is reported as unsplit.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AdInvoiceSplit1789008940000 implements MigrationInterface {
  name = 'AdInvoiceSplit1789008940000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE ad_invoices
        ADD COLUMN split_json jsonb,
        ADD CONSTRAINT ad_invoices_split_check CHECK (
          split_json IS NULL OR (
            jsonb_typeof(split_json -> 'lines') = 'array'
            AND jsonb_typeof(split_json -> 'markets') = 'array'
          )
        )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE ad_invoices
        DROP CONSTRAINT ad_invoices_split_check,
        DROP COLUMN split_json
    `);
  }
}
