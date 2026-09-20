/**
 * §25 row 4's group branding (P82 · TASK-082a; `PAGE-1`).
 *
 * Two columns, because P42 built four of the row's six: the name, the
 * description, `cover_media_id` (§25's "header") and `social_links_json`. Only
 * these two are gated by `can('branding')` — a group with no plan still has a
 * name.
 *
 * **Its own file, beside the group tables**, rather than part of
 * `CreateBusinessPageUpgrades`: a migration that touches another module's table
 * is its own file (the P67 rule), so a business-only integration suite can
 * apply the listing's three columns without `groups` existing, and a group-only
 * suite the reverse. The business suite is what found this out.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateGroupBranding1789006305000 implements MigrationInterface {
  name = 'CreateGroupBranding1789006305000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE groups
        ADD COLUMN logo_media_id uuid,
        ADD COLUMN website_url text
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN groups.logo_media_id IS
        'P82 PAGE-1: §25 row 4. The name, description, cover and social links are P42''s and are not gated; this is.'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE groups
        DROP COLUMN IF EXISTS website_url,
        DROP COLUMN IF EXISTS logo_media_id
    `);
  }
}
