/**
 * Yelp's amenities and services checkboxes — TASK-291 (`TAX-3`, `BIZ-2`;
 * PRD §12 q1499, q1501).
 *
 * The eleven attribute families shipped empty because no document named an
 * attribute (P16). Yelp's published lists are that document
 * (`docs/research/yelp-attributes.md`), and `insertYelpAttributeDefaults`
 * seeds them: the attributes and options, and which business categories each
 * is asked of.
 *
 * ## One table: `category_attributes`
 *
 * `category_attribute_groups` links whole families to a category, exactly. With
 * Yelp's lists seeded, one family holds every kind of business's answers — the
 * Services family has a barber's "Beard trim only" and a plumber's "Drain" — so
 * an attribute names the categories it belongs to here, and
 * `scopeAttributeTree` (contracts) asks a category and its ancestors. An
 * attribute with **no** rows applies wherever its family does, which is every
 * attribute an administrator created before this table: their behaviour is
 * unchanged.
 *
 * **Additive and backward-compatible.** A new table and new rows. The release
 * before reads neither the table nor knows the rule, so after a `helm rollback`
 * it offers a family's seeded attributes to every category the family is
 * linked to — wider than intended, never broken.
 *
 * **`down()`** refuses while any business has answered a seeded attribute (the
 * answers would cascade away), then removes the seeded attributes by key — their
 * options and `category_attributes` rows cascade — and the family links between
 * the seeded families and the seeded categories, then drops the table.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  YELP_ATTRIBUTE_SEED,
  insertYelpAttributeDefaults,
} from '../modules/taxonomy/seed/yelp-attribute-defaults.js';

export class YelpAttributes1789018500000 implements MigrationInterface {
  name = 'YelpAttributes1789018500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE category_attributes (
        category_id  uuid        NOT NULL,
        attribute_id uuid        NOT NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT category_attributes_pkey PRIMARY KEY (category_id, attribute_id),
        CONSTRAINT category_attributes_category_fkey FOREIGN KEY (category_id)
          REFERENCES categories (id) ON DELETE CASCADE,
        CONSTRAINT category_attributes_attribute_fkey FOREIGN KEY (attribute_id)
          REFERENCES attributes (id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX category_attributes_attribute_idx ON category_attributes (attribute_id)`,
    );

    await insertYelpAttributeDefaults(queryRunner);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const keys = YELP_ATTRIBUTE_SEED.map((attribute) => attribute.key);

    const [usage] = (await queryRunner.query(
      `SELECT count(*)::int AS answers
         FROM business_attribute_values v
         JOIN attributes a ON a.id = v.attribute_id
        WHERE a.key = ANY($1::text[])`,
      [keys],
    )) as [{ answers: number }];
    if (usage.answers > 0) {
      throw new Error(
        `YelpAttributes: refusing to delete the seeded attributes — ${String(usage.answers)} ` +
          'business answer(s) still use them. Remove the answers first.',
      );
    }

    // The family links the seed made: a seeded family on a category one of its
    // seeded attributes was linked to. Read before the attributes go.
    await queryRunner.query(
      `DELETE FROM category_attribute_groups cag
        USING category_attributes ca
        JOIN attributes a ON a.id = ca.attribute_id
       WHERE a.key = ANY($1::text[])
         AND cag.category_id = ca.category_id
         AND cag.group_id = a.group_id`,
      [keys],
    );
    await queryRunner.query(`DELETE FROM attributes WHERE key = ANY($1::text[])`, [keys]);
    await queryRunner.query(`DROP TABLE category_attributes`);
  }
}
