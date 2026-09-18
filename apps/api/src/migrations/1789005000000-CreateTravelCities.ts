/**
 * The Travel Mode city catalogue (P70 · `GEO-3`; feature map §4 "Virtual
 * location manager, city catalog"; ADR-078). `modules/geo`'s table.
 *
 * One row per `city` an administrator offers as a Travel Mode destination. A
 * city is not travel-eligible merely because the GeoNames import created it:
 * a destination is a product decision (is JEIGER open there? are there enough
 * daters?) and the catalogue is where it is taken. `enabled = false` keeps an
 * entry while taking it off the list, so a city can be paused without losing
 * who added it.
 *
 * `location_id` references `locations` — the same module — and cascades, so a
 * deleted city leaves no dangling destination. That a referenced location is
 * a *city* is the service's check (a CHECK cannot read another row).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTravelCities1789005000000 implements MigrationInterface {
  name = 'CreateTravelCities1789005000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE travel_cities (
        location_id uuid        PRIMARY KEY REFERENCES locations(id) ON DELETE CASCADE,
        enabled     boolean     NOT NULL DEFAULT true,
        created_by  uuid,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX travel_cities_enabled_idx ON travel_cities (location_id) WHERE enabled`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS travel_cities`);
  }
}
