/**
 * TASK-092f · per-group Pro pricing and free-Starter eligibility, the plan half
 * (`MON-2`; feature map §39 "Organizer & Pro subscriptions incl. per-group Pro
 * charges"; ADR-125).
 *
 * **`plans` learns how its price is multiplied and whether a first-time
 * organizer pays it.** `quantity_rule_json` is `PlanQuantityRuleSchema`
 * (`null` = flat); `first_time_free` marks a plan free for an account that has
 * never held an organizer subscription. Both are rows an administrator writes
 * in the plan builder, so no code names Starter or Pro.
 *
 * Its own file, apart from `OrganizerSubscriptionQuantity`, because `plans` is
 * entitlement's table and `billing_subscriptions` commerce's: a suite that maps
 * the `Plan` entity without the commerce tables (entitlement, dating) applies
 * this one alone.
 *
 * Nothing is seeded and no existing row moves: every plan stays flat and paid.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class OrganizerPlanPricing1789008800000 implements MigrationInterface {
  name = 'OrganizerPlanPricing1789008800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE plans
        ADD COLUMN quantity_rule_json jsonb,
        ADD COLUMN first_time_free    boolean NOT NULL DEFAULT false,
        -- A quantity follows a subscription; a lifetime plan is one payment.
        ADD CONSTRAINT plans_quantity_rule_check
          CHECK (quantity_rule_json IS NULL OR interval <> 'lifetime'),
        ADD CONSTRAINT plans_first_time_free_check
          CHECK (NOT first_time_free OR (interval <> 'lifetime' AND NOT is_default))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE plans
        DROP CONSTRAINT plans_first_time_free_check,
        DROP CONSTRAINT plans_quantity_rule_check,
        DROP COLUMN first_time_free,
        DROP COLUMN quantity_rule_json
    `);
  }
}
