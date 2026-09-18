/**
 * A dater's Travel Mode destination (P70 · `GEO-3`; feature map §4 "Change
 * city (premium)", §15; ADR-078). `modules/profile`'s table — its own file
 * beside `travel_cities` because the two belong to two modules (the P67 rule),
 * so a module-only integration suite can apply one without the other.
 *
 * At most one row per account (the primary key): travelling is being placed
 * in one city instead of the home location, for candidates and for the people
 * document, until the dater comes home (`DELETE`). No foreign key into
 * `locations` — another module's table; the destination is checked against the
 * catalogue through geo's `TravelCatalogService` when it is set, and a city
 * later taken off the catalogue reads as "not travelling" rather than as a
 * dangling pin.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateProfileTravel1789005100000 implements MigrationInterface {
  name = 'CreateProfileTravel1789005100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE profile_travel (
        user_id     uuid        PRIMARY KEY,
        location_id uuid        NOT NULL,
        started_at  timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX profile_travel_location_idx ON profile_travel (location_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS profile_travel`);
  }
}
