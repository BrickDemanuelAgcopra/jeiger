/**
 * A subscription may belong to one listing (TASK-324 · `PLAN-4`, PRD §12 q867).
 *
 * `user_subscriptions.business_id`, nullable. `NULL` keeps the meaning every
 * existing row has: the account's own plan, read at every listing it owns. A
 * value is an add-on bought for that listing, read there and nowhere else.
 *
 * No foreign key to `businesses`: that table is another module's, and the
 * suites that borrow this table do not create it (`ad_credits`' reason).
 *
 * The "one live subscription per account per plan" index becomes two: one for
 * account plans, one per listing, so the same add-on can be held on two
 * listings and still not twice on one. Nothing in the previous release names
 * the old index (no `ON CONFLICT`), so rolling back leaves it working; it
 * would only read a listing's add-on as the account's.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ListingUserSubscriptions1789019300000 implements MigrationInterface {
  name = 'ListingUserSubscriptions1789019300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE user_subscriptions ADD COLUMN business_id uuid`);
    await queryRunner.query(`DROP INDEX user_subscriptions_live_unique`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX user_subscriptions_live_unique
        ON user_subscriptions (user_id, plan_id)
        WHERE business_id IS NULL AND status IN ('trialing', 'active', 'grace')
    `);
    // Whoever pays: a listing holds a plan once.
    await queryRunner.query(`
      CREATE UNIQUE INDEX user_subscriptions_listing_live_unique
        ON user_subscriptions (business_id, plan_id)
        WHERE business_id IS NOT NULL AND status IN ('trialing', 'active', 'grace')
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT count(*)::int AS rows FROM user_subscriptions WHERE business_id IS NOT NULL`,
    )) as { rows: number }[];
    if ((rows[0]?.rows ?? 0) > 0) {
      throw new Error(
        'user_subscriptions holds add-ons bought for a listing; without business_id each would ' +
          'read as its payer’s own plan at every listing.',
      );
    }
    await queryRunner.query(`DROP INDEX user_subscriptions_listing_live_unique`);
    await queryRunner.query(`DROP INDEX user_subscriptions_live_unique`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX user_subscriptions_live_unique
        ON user_subscriptions (user_id, plan_id)
        WHERE status IN ('trialing', 'active', 'grace')
    `);
    await queryRunner.query(`ALTER TABLE user_subscriptions DROP COLUMN business_id`);
  }
}
