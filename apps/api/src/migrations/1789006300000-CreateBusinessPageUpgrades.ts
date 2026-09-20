/**
 * §25's Upgrade package and the group's branding (P82 · TASK-082a; `PAGE-1`).
 *
 * Five columns on two existing tables, and nothing else — the page upgrades are
 * mostly a *rendering* decision (`PageUpgradesService` asks `can('branding')`
 * on the owner's plan) rather than new state.
 *
 * **The columns are kept when the plan lapses.** Nothing here clears them and
 * the public projection simply stops reading them, which is what makes buying
 * the plan again bring a logo back rather than asking a business to upload it
 * twice.
 *
 * `cta_json` carries `{ action, label }` and never a URL: a click goes to
 * JEIGER (PRD §12 q503), so the CHECK refuses a row that is neither null nor
 * both keys. `slideshow_media_ids` is a plain `uuid[]` for the reason
 * `service_projects.photo_media_ids` records — no foreign key leaves the
 * module, and the ids are validated against this listing's own gallery on the
 * way in.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateBusinessPageUpgrades1789006300000 implements MigrationInterface {
  name = 'CreateBusinessPageUpgrades1789006300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE businesses
        ADD COLUMN logo_media_id uuid,
        ADD COLUMN cta_json jsonb,
        ADD COLUMN slideshow_media_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
        ADD CONSTRAINT businesses_cta_shape_check CHECK (
          cta_json IS NULL
          OR (cta_json ? 'action' AND cta_json ? 'label' AND NOT (cta_json ? 'url'))
        ),
        ADD CONSTRAINT businesses_slideshow_size_check CHECK (
          cardinality(slideshow_media_ids) <= 30
        )
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN businesses.logo_media_id IS
        'P82 PAGE-1: §9 "logo (upgrade)". Rendered only while the owner holds can(''branding'').'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN businesses.cta_json IS
        'P82 PAGE-1: { action, label } over BIZ-5''s closed action set. Never a URL (PRD §12 q503).'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN businesses.slideshow_media_ids IS
        'P82 PAGE-1: §25''s photo slideshow, in the listing''s order. Ids of its own photos.'
    `);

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
    await queryRunner.query(`
      ALTER TABLE businesses
        DROP CONSTRAINT IF EXISTS businesses_slideshow_size_check,
        DROP CONSTRAINT IF EXISTS businesses_cta_shape_check,
        DROP COLUMN IF EXISTS slideshow_media_ids,
        DROP COLUMN IF EXISTS cta_json,
        DROP COLUMN IF EXISTS logo_media_id
    `);
  }
}
