/**
 * Priced extras — TASK-243d (`RST-6`, `RST-7`; PRD §12 q1350, ADR-181 §5).
 *
 * An offer's extras (carts, shoes, rental clubs): how each is charged, its
 * price in the venue's pricing currency and how many exist (`stock`, null when
 * not counted). Keyed by the offer and deleted with it.
 *
 * **Backward-compatible.** A new table; the release before reads nothing here.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  VENUE_EXTRA_CHARGES,
  VENUE_EXTRA_PERSONS_MAX,
  VENUE_EXTRA_STOCK_MAX,
} from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueExtras1789013120000 implements MigrationInterface {
  name = 'VenueExtras1789013120000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_extras (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         business_id uuid NOT NULL,
         venue_type_id uuid NOT NULL,
         position smallint NOT NULL,
         name text NOT NULL,
         charge text NOT NULL,
         price_minor bigint NOT NULL,
         persons_per_item smallint,
         stock smallint,
         active boolean NOT NULL DEFAULT true,
         updated_by uuid,
         updated_at timestamptz NOT NULL DEFAULT now(),
         FOREIGN KEY (business_id, venue_type_id)
           REFERENCES business_venue_types (business_id, venue_type_id) ON DELETE CASCADE,
         CONSTRAINT venue_extras_charge_check CHECK (charge IN (${list(VENUE_EXTRA_CHARGES)})),
         CONSTRAINT venue_extras_persons_check
           CHECK (persons_per_item IS NULL OR persons_per_item BETWEEN 1 AND ${VENUE_EXTRA_PERSONS_MAX}),
         CONSTRAINT venue_extras_per_person_check
           CHECK ((charge = 'per_person') = (persons_per_item IS NOT NULL)),
         CONSTRAINT venue_extras_stock_check
           CHECK (stock IS NULL OR stock BETWEEN 0 AND ${VENUE_EXTRA_STOCK_MAX}),
         CONSTRAINT venue_extras_price_check CHECK (price_minor >= 0),
         CONSTRAINT venue_extras_name_check CHECK (char_length(name) BETWEEN 1 AND 60)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_extras_offer_idx ON venue_extras (business_id, venue_type_id, position)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_extras`);
  }
}
