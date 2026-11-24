/**
 * Golf tee sheets — TASK-243c (`RST-7`; PRD §12 q1350, ADR-181 §3).
 *
 * - `venue_tee_sheets`: one per golf offer (`business_venue_types` row) — the
 *   first and last tee time in minutes after local midnight, the interval, the
 *   weekdays, places per tee time, the smallest booking, the pairing policy and
 *   the rounds sold with their price per player. Tee times are derived from it
 *   in the listing's zone (`teeTimesOn`), never stored.
 * - `venue_tee_blocks`: dated closures, tournaments and maintenance over it.
 *
 * **Backward-compatible.** Two new tables; the release before reads neither.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  VENUE_TEE_BLOCK_REASONS,
  VENUE_TEE_INTERVAL_MAX,
  VENUE_TEE_INTERVAL_MIN,
  VENUE_TEE_PAIRINGS,
  VENUE_TEE_PLAYERS_MAX,
} from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueTeeSheets1789013100000 implements MigrationInterface {
  name = 'VenueTeeSheets1789013100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_tee_sheets (
         business_id uuid NOT NULL,
         venue_type_id uuid NOT NULL,
         first_tee_min smallint NOT NULL,
         last_tee_min smallint NOT NULL,
         interval_min smallint NOT NULL,
         days smallint[] NOT NULL,
         players_per_tee_time smallint NOT NULL,
         min_players smallint NOT NULL,
         pairing text NOT NULL,
         products jsonb NOT NULL,
         updated_by uuid,
         updated_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (business_id, venue_type_id),
         FOREIGN KEY (business_id, venue_type_id)
           REFERENCES business_venue_types (business_id, venue_type_id) ON DELETE CASCADE,
         CONSTRAINT venue_tee_sheets_pairing_check CHECK (pairing IN (${list(VENUE_TEE_PAIRINGS)})),
         CONSTRAINT venue_tee_sheets_clock_check
           CHECK (first_tee_min BETWEEN 0 AND 1439 AND last_tee_min BETWEEN first_tee_min AND 1439),
         CONSTRAINT venue_tee_sheets_interval_check
           CHECK (interval_min BETWEEN ${VENUE_TEE_INTERVAL_MIN} AND ${VENUE_TEE_INTERVAL_MAX}),
         CONSTRAINT venue_tee_sheets_players_check
           CHECK (players_per_tee_time BETWEEN 1 AND ${VENUE_TEE_PLAYERS_MAX}
             AND min_players BETWEEN 1 AND players_per_tee_time),
         CONSTRAINT venue_tee_sheets_days_check
           CHECK (cardinality(days) BETWEEN 1 AND 7 AND days <@ ARRAY[0,1,2,3,4,5,6]::smallint[]),
         CONSTRAINT venue_tee_sheets_products_check CHECK (jsonb_typeof(products) = 'array')
       )`,
    );
    await queryRunner.query(
      `CREATE TABLE venue_tee_blocks (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         business_id uuid NOT NULL,
         venue_type_id uuid NOT NULL,
         starts_at timestamptz NOT NULL,
         ends_at timestamptz NOT NULL,
         reason text NOT NULL,
         note text,
         created_by uuid,
         created_at timestamptz NOT NULL DEFAULT now(),
         FOREIGN KEY (business_id, venue_type_id)
           REFERENCES business_venue_types (business_id, venue_type_id) ON DELETE CASCADE,
         CONSTRAINT venue_tee_blocks_reason_check CHECK (reason IN (${list(VENUE_TEE_BLOCK_REASONS)})),
         CONSTRAINT venue_tee_blocks_span_check CHECK (ends_at > starts_at)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_tee_blocks_offer_idx
         ON venue_tee_blocks (business_id, venue_type_id, ends_at)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_tee_blocks`);
    await queryRunner.query(`DROP TABLE IF EXISTS venue_tee_sheets`);
  }
}
