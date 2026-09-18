/**
 * `dating_swipes` — the current relation from one dater to another
 * (P66 · TASK-066; `DATE-1`; PDD §10 "Swipes"; ADR-074 §1).
 *
 * PDD §10 names a PostgreSQL `likes` pair table for the "mutual like detection
 * via a unique pair check". This is that table, generalised to both swipes —
 * the way `quota:v1` generalised `like_quota` — because the feed's "exclude
 * blocked/passed" needs the passes in the same store, and one row per pair is
 * what makes the pair check a primary key rather than a query.
 *
 * ## One row per pair; a backtrack is a column, not a delete
 *
 * `(actor_id, target_id)` is the key. A re-swipe after a backtrack upserts the
 * row (`action`, `created_at = now`, `undone_at = NULL`); nothing is deleted,
 * so "the actor's most recent swipe" is always `ORDER BY created_at DESC
 * LIMIT 1` over rows that still exist. The append-only history — including
 * every backtrack — is the Cassandra `swipe_actions` log, not this table.
 *
 * ## The two CHECKs are the rule, in the database
 *
 * `undone_at IS NULL OR action = 'pass'`: feature map §15 says Backtrack is
 * "undo left only", and a row that claimed an undone like would be a row that
 * says a like was withdrawn after P67 may have matched on it. The database
 * refuses it (the P58 rule: a state that means one thing must not be able to
 * say another).
 *
 * ## No foreign keys
 *
 * Neither column references `users`, for the reason `quotas.user_id` has
 * none: `DatingDataRightsContributor` erases these rows — both directions —
 * through the data-rights registry, and `ErasureService` deletes the `users`
 * row *last*, so a cascade here would run before the receipt is written.
 *
 * ## Indexes, one per reader
 *
 * - the primary key: the pair check and "everyone this actor swiped" (the
 *   exclusion contributor);
 * - `(actor_id, created_at DESC)`: the latest swipe, which Backtrack reads;
 * - the partial `(target_id, actor_id) WHERE action = 'like' AND undone_at IS
 *   NULL`: "which of these candidates liked me" (`INCOMING_LIKES`) and the
 *   mutual check, over live likes only;
 * - `(target_id)`: erasure of the rows that name a deleted account.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateDatingSwipes1789004000000 implements MigrationInterface {
  name = 'CreateDatingSwipes1789004000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE dating_swipes (
        actor_id   uuid        NOT NULL,
        target_id  uuid        NOT NULL,
        action     text        NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        undone_at  timestamptz NULL,
        PRIMARY KEY (actor_id, target_id),
        CONSTRAINT dating_swipes_not_self_check
          CHECK (actor_id <> target_id),
        CONSTRAINT dating_swipes_action_check
          CHECK (action IN ('like', 'pass')),
        CONSTRAINT dating_swipes_undo_pass_only_check
          CHECK (undone_at IS NULL OR action = 'pass')
      )
    `);
    await queryRunner.query(
      `CREATE INDEX dating_swipes_actor_recent_idx ON dating_swipes (actor_id, created_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX dating_swipes_live_likes_idx ON dating_swipes (target_id, actor_id)
        WHERE action = 'like' AND undone_at IS NULL`,
    );
    await queryRunner.query(`CREATE INDEX dating_swipes_target_idx ON dating_swipes (target_id)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE dating_swipes`);
  }
}
