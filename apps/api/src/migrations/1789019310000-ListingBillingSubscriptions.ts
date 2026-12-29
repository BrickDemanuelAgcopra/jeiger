/**
 * Commerce's half of a subscription bought for one listing (TASK-324 ·
 * `PLAN-4`). The same column and the same pair of indexes as
 * `ListingUserSubscriptions1789019300000`, on `billing_subscriptions` — its own
 * file because the two tables have different owners and different suites
 * borrow each.
 *
 * The live statuses here include `past_due`, as the index it replaces did: a
 * listing whose add-on is in dunning must not be sold a second one.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

const LIVE = `status IN ('trialing', 'active', 'grace', 'past_due')`;

export class ListingBillingSubscriptions1789019310000 implements MigrationInterface {
  name = 'ListingBillingSubscriptions1789019310000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE billing_subscriptions ADD COLUMN business_id uuid`);
    await queryRunner.query(`DROP INDEX billing_subscriptions_live_unique`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX billing_subscriptions_live_unique
         ON billing_subscriptions (user_id, plan_id)
         WHERE business_id IS NULL AND ${LIVE}`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX billing_subscriptions_listing_live_unique
         ON billing_subscriptions (business_id, plan_id)
         WHERE business_id IS NOT NULL AND ${LIVE}`,
    );
    await queryRunner.query(
      `CREATE INDEX billing_subscriptions_business_idx
         ON billing_subscriptions (business_id, created_at DESC)
         WHERE business_id IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT count(*)::int AS rows FROM billing_subscriptions WHERE business_id IS NOT NULL`,
    )) as { rows: number }[];
    if ((rows[0]?.rows ?? 0) > 0) {
      throw new Error(
        'billing_subscriptions holds add-ons bought for a listing; without business_id each ' +
          'would read as its payer’s own plan.',
      );
    }
    await queryRunner.query(`DROP INDEX billing_subscriptions_business_idx`);
    await queryRunner.query(`DROP INDEX billing_subscriptions_listing_live_unique`);
    await queryRunner.query(`DROP INDEX billing_subscriptions_live_unique`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX billing_subscriptions_live_unique
         ON billing_subscriptions (user_id, plan_id) WHERE ${LIVE}`,
    );
    await queryRunner.query(`ALTER TABLE billing_subscriptions DROP COLUMN business_id`);
  }
}
