/**
 * A brand campaign's budget per location (TASK-335 · `ADS-5`).
 *
 * One row per campaign and location that has a daily budget of its own. No
 * foreign key: `ad_campaigns` is reset per test by several suites, and a
 * campaign is never deleted (it is cancelled), so there is nothing to cascade.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AdCampaignLocationBudgets1789019800000 implements MigrationInterface {
  name = 'AdCampaignLocationBudgets1789019800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE ad_campaign_location_budgets (
        campaign_id        uuid NOT NULL,
        business_id        uuid NOT NULL,
        daily_budget_minor bigint NOT NULL,
        updated_by         uuid,
        updated_at         timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (campaign_id, business_id),
        CONSTRAINT ad_campaign_location_budgets_amount_check CHECK (daily_budget_minor > 0)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE ad_campaign_location_budgets`);
  }
}
