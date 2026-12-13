/**
 * TASK-295 (`BIZ-12` D): `media_owner_type_check` learns `permit` — a permit's
 * proof files, owned by the business. Never public: `media.public_owner_types`
 * is not touched (and its schema refuses `permit`), so every read is a
 * short-lived signed URL. A migration of its own, apart from the permit tables,
 * because the suites that hand-list the product migrations build no media table.
 *
 * **Backward-compatible.** A wider CHECK; the release before writes none of
 * these rows.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { MEDIA_OWNER_TYPES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class PermitMediaOwner1789018310000 implements MigrationInterface {
  name = 'PermitMediaOwner1789018310000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_owner_type_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_owner_type_check CHECK (owner_type IN (${list(MEDIA_OWNER_TYPES)}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM media WHERE owner_type = 'permit'`);
    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_owner_type_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_owner_type_check CHECK (owner_type IN (${list(
        MEDIA_OWNER_TYPES.filter((value) => value !== 'permit'),
      )}))`,
    );
  }
}
