/**
 * *Suggest a Date* on `event_drafts` (P69 · `DATE-6`; PDD §10; ADR-077).
 *
 * > "`POST /events/drafts { type: 'date', matchId }` seeds both participants"
 *
 * P43 reserved `match_id` and refused a value. A draft from a match may name no
 * product, so four things change, each stated where it can be enforced:
 *
 * 1. **`from_product_id` is nullable**, and the draft's source is a CHECK:
 *    a product draft keeps at least one theme (P23's rule); a draft with no
 *    product must carry a match and no themes. A draft from nothing cannot
 *    exist.
 * 2. **Only a Date Event is suggested from a match**: `match_id IS NULL OR
 *    type = 'date'`, the same rule `EventDraftWriteSchema` states.
 * 3. **`invitee_user_id`** — the other person, resolved from the match when
 *    the draft is made (an active match the author holds a seat in), and what
 *    conversion seeds as the participant. Nullable, and paired with `match_id`
 *    by CHECK. No foreign key into `matches` or `users`, the module rule.
 * 4. **The open-draft index includes the match**, `NULLS NOT DISTINCT` so a
 *    second tap on Suggest a Date returns the first draft exactly as a second
 *    tap on a card does, and a product draft and a product-plus-match draft
 *    are different drafts.
 *
 * `down` restores P43's shape and refuses to run while any match draft
 * exists: a match-only draft has no product to restore, and a product draft
 * beside a product-plus-match draft would collide on P43's index. Deleting
 * somebody's drafts is not a migration's decision.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SuggestADate1789004600000 implements MigrationInterface {
  name = 'SuggestADate1789004600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE event_drafts ADD COLUMN invitee_user_id uuid`);
    await queryRunner.query(`ALTER TABLE event_drafts ALTER COLUMN from_product_id DROP NOT NULL`);
    await queryRunner.query(`ALTER TABLE event_drafts DROP CONSTRAINT event_drafts_themes_check`);
    await queryRunner.query(`
      ALTER TABLE event_drafts
        ADD CONSTRAINT event_drafts_source_check CHECK (
          (from_product_id IS NOT NULL AND cardinality(theme_product_ids) >= 1)
          OR (from_product_id IS NULL AND match_id IS NOT NULL AND cardinality(theme_product_ids) = 0)
        ),
        ADD CONSTRAINT event_drafts_match_type_check CHECK (match_id IS NULL OR type = 'date'),
        ADD CONSTRAINT event_drafts_match_invitee_check
          CHECK ((match_id IS NULL) = (invitee_user_id IS NULL))
    `);
    await queryRunner.query(`DROP INDEX event_drafts_open_unique`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX event_drafts_open_unique
        ON event_drafts (created_by, from_product_id, match_id, type) NULLS NOT DISTINCT
        WHERE converted_event_id IS NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT count(*)::int AS count FROM event_drafts WHERE match_id IS NOT NULL`,
    )) as { count: number }[];
    const count = rows[0]?.count ?? 0;
    if (count > 0) {
      throw new Error(`${count} Suggest a Date draft(s) exist; delete them before reverting P69.`);
    }
    await queryRunner.query(`DROP INDEX event_drafts_open_unique`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX event_drafts_open_unique
        ON event_drafts (created_by, from_product_id, type)
        WHERE converted_event_id IS NULL
    `);
    await queryRunner.query(`
      ALTER TABLE event_drafts
        DROP CONSTRAINT event_drafts_match_invitee_check,
        DROP CONSTRAINT event_drafts_match_type_check,
        DROP CONSTRAINT event_drafts_source_check,
        ADD CONSTRAINT event_drafts_themes_check CHECK (cardinality(theme_product_ids) >= 1)
    `);
    await queryRunner.query(`ALTER TABLE event_drafts ALTER COLUMN from_product_id SET NOT NULL`);
    await queryRunner.query(`ALTER TABLE event_drafts DROP COLUMN invitee_user_id`);
  }
}
