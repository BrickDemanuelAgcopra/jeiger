/**
 * TASK-092f · per-group Pro pricing and free-Starter eligibility, the
 * subscription half (`MON-2`; ADR-125). Beside `OrganizerPlanPricing`, which
 * holds the plan half for the reason given there.
 *
 * **`billing_subscriptions` learns its quantity and why it is free.**
 * `quantity` is what Stripe's subscription item carries; `free_grant` names the
 * reason a row costs nothing. A free-granted row is a web row with no payment
 * provider and no purchase behind it (`billing_subscriptions_free_grant_check`),
 * and an account can take each free grant **once** (the partial unique index):
 * "first-time" is then a database rule for the grant itself, whatever the race
 * between two tabs.
 *
 * `free_grant`'s values are the watched `${list(FREE_GRANTS)}` form, so a
 * catalogue change fails `check-catalogues.test.ts` until a migration re-creates
 * it. No existing row moves: every subscription stays quantity 1 and paid.
 */

import { FREE_GRANTS } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class OrganizerSubscriptionQuantity1789008810000 implements MigrationInterface {
  name = 'OrganizerSubscriptionQuantity1789008810000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE billing_subscriptions
        ADD COLUMN quantity   integer NOT NULL DEFAULT 1,
        ADD COLUMN free_grant text,
        ADD CONSTRAINT billing_subscriptions_quantity_check CHECK (quantity >= 0),
        ADD CONSTRAINT billing_subscriptions_free_grant_values_check
          CHECK (free_grant IN (${list(FREE_GRANTS)})),
        -- A free row has nothing behind it that could bill: no provider
        -- subscription, no purchase, not a store's.
        ADD CONSTRAINT billing_subscriptions_free_grant_check
          CHECK (free_grant IS NULL OR (
            stripe_subscription_id IS NULL AND NOT perpetual AND store = 'web'
          ))
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX billing_subscriptions_free_grant_once
         ON billing_subscriptions (user_id, free_grant) WHERE free_grant IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Refused while anything depends on the columns: without `free_grant` a
    // free row reads as a web subscription nobody bills, and without
    // `quantity` a per-group row reads as one group.
    const rows = (await queryRunner.query(`
      SELECT count(*)::int AS rows FROM billing_subscriptions
       WHERE free_grant IS NOT NULL OR quantity <> 1
    `)) as { rows: number }[];
    if ((rows[0]?.rows ?? 0) > 0) {
      throw new Error(
        'OrganizerSubscriptionQuantity cannot be reverted while free-granted or per-group subscriptions exist.',
      );
    }
    await queryRunner.query(`DROP INDEX IF EXISTS billing_subscriptions_free_grant_once`);
    await queryRunner.query(`
      ALTER TABLE billing_subscriptions
        DROP CONSTRAINT billing_subscriptions_free_grant_check,
        DROP CONSTRAINT billing_subscriptions_free_grant_values_check,
        DROP CONSTRAINT billing_subscriptions_quantity_check,
        DROP COLUMN free_grant,
        DROP COLUMN quantity
    `);
  }
}
