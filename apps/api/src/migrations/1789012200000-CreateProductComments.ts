/**
 * TASK-132 · `HOME-9`: product comments, owned by `modules/content`.
 *
 * The event comment tables' shape (`1789003200000-CommunityContentAndReputation`)
 * and the same invariants, each a CHECK the database holds:
 *
 *  1. `status` is one of `COMMUNITY_POST_STATUSES` (the watched `${list(X)}` form).
 *  2. A published comment has words, and only a published one (a tombstone has none).
 *  3. A removed comment carries its reason, and only a removed one.
 *  4. A thread is well formed: top level ⇔ depth 0 ⇔ no root.
 *  5. Counts are never negative; one like per person per comment (the key).
 *
 * `product_id` has no foreign key: `products` is `modules/business`'s table,
 * and `reviews.entity_id` names products the same way. No local report table —
 * a report on a product comment is Trust & Safety's alone (q1235).
 *
 * Purely additive, so the release before this one runs against it unchanged.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { COMMENT_DEPTH_CEILING, COMMUNITY_POST_STATUSES } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateProductComments1789012200000 implements MigrationInterface {
  name = 'CreateProductComments1789012200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE product_comments (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        product_id      uuid        NOT NULL,
        parent_id       uuid        NULL REFERENCES product_comments (id) ON DELETE CASCADE,
        root_id         uuid        NULL REFERENCES product_comments (id) ON DELETE CASCADE,
        depth           int         NOT NULL DEFAULT 0,
        reply_count     int         NOT NULL DEFAULT 0,
        author_id       uuid        NULL,
        by_owner        boolean     NOT NULL DEFAULT false,
        body            text        NULL,
        status          text        NOT NULL DEFAULT 'published',
        like_count      int         NOT NULL DEFAULT 0,
        edited_at       timestamptz NULL,
        removed_by      uuid        NULL,
        removal_reason  text        NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT product_comments_status_check CHECK (status IN (${list(COMMUNITY_POST_STATUSES)})),
        CONSTRAINT product_comments_tombstone_check CHECK ((status = 'published') = (body IS NOT NULL)),
        CONSTRAINT product_comments_removal_check
          CHECK ((status = 'removed') = (removal_reason IS NOT NULL)),
        CONSTRAINT product_comments_like_count_check CHECK (like_count >= 0),
        CONSTRAINT product_comments_thread_check CHECK (
          ((parent_id IS NULL) = (depth = 0)) AND ((parent_id IS NULL) = (root_id IS NULL))
        ),
        CONSTRAINT product_comments_depth_check CHECK (depth BETWEEN 0 AND ${COMMENT_DEPTH_CEILING}),
        CONSTRAINT product_comments_reply_count_check CHECK (reply_count >= 0)
      )
    `);
    // The product page: top-level comments, newest or oldest first.
    await queryRunner.query(
      `CREATE INDEX product_comments_product_top_idx ON product_comments (product_id, created_at)
         WHERE parent_id IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX product_comments_parent_idx ON product_comments (parent_id, created_at)
         WHERE parent_id IS NOT NULL`,
    );
    await queryRunner.query(`CREATE INDEX product_comments_root_idx ON product_comments (root_id)`);
    await queryRunner.query(
      `CREATE INDEX product_comments_author_idx ON product_comments (author_id)
         WHERE author_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE product_comment_likes (
        comment_id  uuid        NOT NULL REFERENCES product_comments (id) ON DELETE CASCADE,
        user_id     uuid        NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (comment_id, user_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX product_comment_likes_user_idx ON product_comment_likes (user_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS product_comment_likes`);
    await queryRunner.query(`DROP TABLE IF EXISTS product_comments`);
  }
}
