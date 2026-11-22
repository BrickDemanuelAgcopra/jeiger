/**
 * Venue types — TASK-240 (`TAX-5`, `BIZ-8`, `EVT-21`; PRD §12 q1347, ADR-179).
 *
 * Three new tables, one per owning module, and nothing altered:
 *
 * - `venue_types` (taxonomy): the administrator's registry — a kind (sport or
 *   hospitality), the business categories the type belongs to, and two field
 *   lists written as data (`facility_fields`, `event_fields`).
 * - `business_venue_types` (business): the types a venue offers, how many units
 *   of each (courts, tables, rooms) and its facility answers.
 * - `event_venue_setups` (event): the type one event is held as, and the
 *   organizer's answers to that type's event fields.
 *
 * The registry is seeded from `VENUE_TYPE_SEED`, each type linked to the
 * categories whose slugs it names that exist here (TASK-195b's sports, lodging
 * and venue kinds; the launch catalogue's restaurants when it is loaded).
 *
 * **Backward-compatible.** Only new tables: the release before reads none of
 * them, so a `helm rollback` serves on, ignoring what was written here.
 * `category_ids` is an array rather than a join table with foreign keys: a
 * category deleted later only stops matching, it never blocks the delete.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { TAXONOMY_STATUSES, VENUE_TYPE_KINDS, VENUE_TYPE_SEED } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueTypes1789012900000 implements MigrationInterface {
  name = 'VenueTypes1789012900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_types (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         key text NOT NULL,
         kind text NOT NULL,
         name text NOT NULL,
         description text,
         unit_noun text NOT NULL,
         status text NOT NULL DEFAULT 'active',
         position integer NOT NULL DEFAULT 0,
         category_ids uuid[] NOT NULL DEFAULT '{}',
         facility_fields jsonb NOT NULL DEFAULT '[]',
         event_fields jsonb NOT NULL DEFAULT '[]',
         updated_by uuid,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_types_key_key UNIQUE (key),
         CONSTRAINT venue_types_kind_check CHECK (kind IN (${list(VENUE_TYPE_KINDS)})),
         CONSTRAINT venue_types_status_check CHECK (status IN (${list(TAXONOMY_STATUSES)})),
         CONSTRAINT venue_types_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
         CONSTRAINT venue_types_facility_fields_check CHECK (jsonb_typeof(facility_fields) = 'array'),
         CONSTRAINT venue_types_event_fields_check CHECK (jsonb_typeof(event_fields) = 'array')
       )`,
    );

    await queryRunner.query(
      `CREATE TABLE business_venue_types (
         business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
         venue_type_id uuid NOT NULL,
         units smallint NOT NULL,
         details jsonb NOT NULL DEFAULT '{}',
         updated_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (business_id, venue_type_id),
         CONSTRAINT business_venue_types_units_check CHECK (units BETWEEN 1 AND 999),
         CONSTRAINT business_venue_types_details_check CHECK (jsonb_typeof(details) = 'object')
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX business_venue_types_type_idx ON business_venue_types (venue_type_id)`,
    );

    await queryRunner.query(
      `CREATE TABLE event_venue_setups (
         event_id uuid PRIMARY KEY REFERENCES events (id) ON DELETE CASCADE,
         venue_type_id uuid NOT NULL,
         details jsonb NOT NULL DEFAULT '{}',
         updated_by uuid,
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT event_venue_setups_details_check CHECK (jsonb_typeof(details) = 'object')
       )`,
    );

    for (const [position, seed] of VENUE_TYPE_SEED.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- twelve rows, in order
      await queryRunner.query(
        `INSERT INTO venue_types
           (key, kind, name, description, unit_noun, position, category_ids, facility_fields, event_fields)
         SELECT $1, $2, $3, $4, $5, $6,
                COALESCE((SELECT array_agg(id ORDER BY id) FROM categories
                           WHERE kind = 'business' AND slug = ANY($7::text[])), '{}'),
                $8::jsonb, $9::jsonb
         ON CONFLICT (key) DO NOTHING`,
        [
          seed.key,
          seed.kind,
          seed.name,
          seed.description,
          seed.unitNoun,
          position * 10,
          [...seed.categorySlugs],
          JSON.stringify(seed.facilityFields),
          JSON.stringify(seed.eventFields),
        ],
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS event_venue_setups`);
    await queryRunner.query(`DROP TABLE IF EXISTS business_venue_types`);
    await queryRunner.query(`DROP TABLE IF EXISTS venue_types`);
  }
}
