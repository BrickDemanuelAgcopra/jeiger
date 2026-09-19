/**
 * P80 · `SVC-1` — `service_project` joins `MEDIA_OWNER_TYPES` (a Request-a-Quote
 * project's photos), so `media_owner_type_check` is rewritten from the
 * catalogue. The P75 rule: a CHECK built from a live catalogue never widens on
 * a database created before the value existed, and only staging would notice.
 * Its own file, beside `media`'s, so a suite that applies the media tables
 * without the services tables still gets the constraint it needs.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { MEDIA_OWNER_TYPES } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class ServiceProjectMediaOwner1789006110000 implements MigrationInterface {
  name = 'ServiceProjectMediaOwner1789006110000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_owner_type_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_owner_type_check CHECK (owner_type IN (${list(MEDIA_OWNER_TYPES)}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM media WHERE owner_type = 'service_project'`);
    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_owner_type_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_owner_type_check CHECK (owner_type IN (${list(
        MEDIA_OWNER_TYPES.filter((value) => value !== 'service_project'),
      )}))`,
    );
  }
}
