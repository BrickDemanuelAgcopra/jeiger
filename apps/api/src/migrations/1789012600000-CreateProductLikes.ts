/**
 * TASK-181 · `HOME-3`, PRD §12 q1292: a Like is a toggle, so it is a row.
 *
 * `product_likes` is one row per person per product, and the row *is* the
 * like: `PUT /products/:id/like` inserts it (`ON CONFLICT DO NOTHING`, so a
 * second press is a no-op) and `DELETE` removes it. The product's like count is
 * a `count(*)` of these rows — people, not taps. `product_stats.likes` stays
 * the tap total `HOME-6` charts, fed from `product_action_log` as before.
 *
 * No foreign key either way, the `product_comment_likes` position: `product_id`
 * names a product the way `reviews.entity_id` does, and `user_id` is removed by
 * `ProductDataRightsContributor` in `ErasureService`'s order, not the
 * database's.
 *
 * The primary key answers "has this person liked this" for one product and
 * the like count; the `user_id` index answers the viewer-state page (which of
 * these ids has this person liked) and the erasure.
 *
 * Purely additive: `v0.7.6` neither reads nor writes the table, so the release
 * before this one runs against it unchanged, and a rollback leaves it unused.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateProductLikes1789012600000 implements MigrationInterface {
  name = 'CreateProductLikes1789012600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE product_likes (
        user_id     uuid        NOT NULL,
        product_id  uuid        NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (product_id, user_id)
      )
    `);
    await queryRunner.query(`CREATE INDEX product_likes_user_idx ON product_likes (user_id)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS product_likes`);
  }
}
