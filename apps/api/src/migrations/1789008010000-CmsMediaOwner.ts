/**
 * P90 · `CMS-1` — `cms` joins `MEDIA_OWNER_TYPES` (the CMS's images), so
 * `media_owner_type_check` is rewritten from the catalogue (the P75 rule: a
 * CHECK built from a live catalogue never widens on an older database). Its
 * own file, beside `media`'s, so a suite applying the media tables without the
 * CMS tables still gets the constraint it needs.
 *
 * And `media.public_owner_types` gains `cms`: a published page is public and
 * its images with it. The seeded row is updated **only where nobody has
 * edited it** (`updated_by IS NULL`, the `MaintainPeopleIndex` rule) — an
 * operator who chose the list keeps their choice, and the console shows the
 * catalogued default beside it.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { MEDIA_OWNER_TYPES } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CmsMediaOwner1789008010000 implements MigrationInterface {
  name = 'CmsMediaOwner1789008010000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_owner_type_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_owner_type_check CHECK (owner_type IN (${list(MEDIA_OWNER_TYPES)}))`,
    );
    await queryRunner.query(
      `UPDATE config
          SET value_json = value_json || '["cms"]'::jsonb, updated_at = now()
        WHERE key = 'media.public_owner_types'
          AND scope = 'global'
          AND updated_by IS NULL
          AND NOT (value_json ? 'cms')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE config
          SET value_json = value_json - 'cms', updated_at = now()
        WHERE key = 'media.public_owner_types'
          AND scope = 'global'
          AND updated_by IS NULL`,
    );
    await queryRunner.query(`DELETE FROM media WHERE owner_type = 'cms'`);
    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_owner_type_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_owner_type_check CHECK (owner_type IN (${list(
        MEDIA_OWNER_TYPES.filter((value) => value !== 'cms'),
      )}))`,
    );
  }
}
