/**
 * Sponsored quote requests — TASK-322 (`SVC-2`, PRD §12 q1516, PDD §8.17).
 *
 * | object | change |
 * |---|---|
 * | `service_sponsored_offers` | new: the sponsored businesses a project's matches showed, each with the served unit's id |
 * | `service_sponsored_leads` | new: the leads delivered through one, with the campaign charged and what it cost |
 *
 * Both are the services module's, read and written by name. An offer is
 * remembered on the server so that what is charged at delivery never depends
 * on what a client sends back; a sponsored lead is the record TASK-323's
 * credit is decided from.
 *
 * **Backward-compatible.** Two new tables the release before never touches.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SponsoredQuoteLeads1789019100000 implements MigrationInterface {
  name = 'SponsoredQuoteLeads1789019100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE service_sponsored_offers (
        project_id    uuid        NOT NULL REFERENCES service_projects (id) ON DELETE CASCADE,
        -- No foreign key: a listing is the business module's row.
        business_id   uuid        NOT NULL,
        impression_id text        NOT NULL,
        offered_at    timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (project_id, business_id)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE service_sponsored_leads (
        lead_id       uuid        PRIMARY KEY REFERENCES service_leads (id) ON DELETE CASCADE,
        -- No foreign key: a campaign is the ads module's row.
        campaign_id   uuid        NOT NULL,
        impression_id text        NOT NULL,
        cost_millis   bigint      NOT NULL,
        recorded_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT service_sponsored_leads_cost_check CHECK (cost_millis >= 0)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS service_sponsored_leads`);
    await queryRunner.query(`DROP TABLE IF EXISTS service_sponsored_offers`);
  }
}
