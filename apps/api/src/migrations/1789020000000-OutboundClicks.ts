/**
 * Tracked click-outs (TASK-339 · `MON-6`): one row each time a visitor follows
 * a listing's booking link to another site. Which listing, which kind of link,
 * from which surface, when — and nothing about who. `client_token` is the
 * page's random id for that link on that view, unique, so a double tap or a
 * retry records one click.
 */

import { OUTBOUND_CLICK_KINDS, OUTBOUND_CLICK_SURFACES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class OutboundClicks1789020000000 implements MigrationInterface {
  name = 'OutboundClicks1789020000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE outbound_clicks (
        id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id  uuid NOT NULL,
        kind         text NOT NULL,
        surface      text NOT NULL,
        client_token uuid NOT NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT outbound_clicks_kind_check CHECK (kind IN (${list(OUTBOUND_CLICK_KINDS)})),
        CONSTRAINT outbound_clicks_surface_check
          CHECK (surface IN (${list(OUTBOUND_CLICK_SURFACES)})),
        CONSTRAINT outbound_clicks_once UNIQUE (client_token)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX outbound_clicks_business_idx ON outbound_clicks (business_id, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX outbound_clicks_created_idx ON outbound_clicks (created_at)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Counts of taps, naming nobody; nothing refers to them.
    await queryRunner.query(`DROP TABLE outbound_clicks`);
  }
}
