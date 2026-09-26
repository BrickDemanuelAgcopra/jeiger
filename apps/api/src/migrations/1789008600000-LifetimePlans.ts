/**
 * Bundles and lifetime plans (TASK-092b · `MON-3`; feature map §39
 * "Subscription bundles & lifetime plans"; ADR-122).
 *
 * **`plans.interval` learns the 3- and 6-month bundles.** The constraint was
 * written literally at P07 (`'weekly', 'monthly', 'annual', 'lifetime'`); it is
 * re-created in the watched `${list(PLAN_INTERVALS)}` form, so the next change
 * to the duration catalogue fails `check-catalogues.test.ts` until it has a
 * migration of its own (P75).
 *
 * **`billing_subscriptions` learns `perpetual`.** A lifetime plan's purchase
 * is one row with `perpetual = true` and the charge it was bought with in
 * `purchase_transaction_id` (unique — a redelivered `payment_intent.succeeded`
 * or a replayed store receipt finds the row rather than making a second).
 * `billing_subscriptions_perpetual_check` is the acceptance line — "lifetime
 * plan never renews" — as a database rule rather than a service's memory: a
 * perpetual row has no period end, no trial, no grace window, no dunning
 * retry, no snooze, no Stripe subscription, and neither renews nor is set to
 * cancel at a period end it does not have. So an invoice handler, a store
 * notification, the dunning worker or any later sweep that tried to put a
 * renewal on one would be refused by PostgreSQL, whichever code path it took.
 * Its statuses are written literally: they are a fixed subset of
 * `SUBSCRIPTION_STATUSES` (a lifetime purchase is held or it was taken back),
 * not a catalogue, and `lifetime-plans.test.ts` pins them.
 */

import { PLAN_INTERVALS } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

/** The constraint as P07 wrote it, for `down`. */
const PRE_092B_INTERVALS = ['weekly', 'monthly', 'annual', 'lifetime'] as const;

export class LifetimePlans1789008600000 implements MigrationInterface {
  name = 'LifetimePlans1789008600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE plans
        DROP CONSTRAINT plans_interval_check,
        ADD CONSTRAINT plans_interval_check CHECK (interval IN (${list(PLAN_INTERVALS)}))
    `);

    await queryRunner.query(`
      ALTER TABLE billing_subscriptions
        ADD COLUMN perpetual               boolean NOT NULL DEFAULT false,
        ADD COLUMN purchase_transaction_id uuid
          REFERENCES transactions (id) ON DELETE RESTRICT,
        ADD CONSTRAINT billing_subscriptions_purchase_unique UNIQUE (purchase_transaction_id),
        -- A perpetual row is bought with a charge, and only a perpetual row is.
        ADD CONSTRAINT billing_subscriptions_perpetual_purchase_check
          CHECK (perpetual = (purchase_transaction_id IS NOT NULL)),
        ADD CONSTRAINT billing_subscriptions_perpetual_check
          CHECK (NOT perpetual OR (
            current_period_end IS NULL
            AND trial_ends_at IS NULL
            AND grace_ends_at IS NULL
            AND next_retry_at IS NULL
            AND dunning_attempt = 0
            AND snoozed_until IS NULL
            AND stripe_subscription_id IS NULL
            AND NOT auto_renew
            AND NOT cancel_at_period_end
            AND status IN ('active', 'cancelled', 'expired')
          ))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT
         (SELECT count(*)::int FROM billing_subscriptions WHERE perpetual) AS perpetual,
         (SELECT count(*)::int FROM plans WHERE interval IN ('quarterly', 'semiannual')) AS bundles`,
    )) as { perpetual: number; bundles: number }[];
    if ((rows[0]?.perpetual ?? 0) > 0) {
      // Dropping the column would turn a lifetime purchase into a row with no
      // period end that nothing marks as perpetual — an entitlement nobody
      // could explain. Deleting it is not a decision a migration may take.
      throw new Error('Refusing to revert: billing_subscriptions holds lifetime purchases.');
    }
    if ((rows[0]?.bundles ?? 0) > 0) {
      throw new Error('Refusing to revert: plans uses the 3- or 6-month interval.');
    }
    await queryRunner.query(`
      ALTER TABLE billing_subscriptions
        DROP CONSTRAINT billing_subscriptions_perpetual_check,
        DROP CONSTRAINT billing_subscriptions_perpetual_purchase_check,
        DROP CONSTRAINT billing_subscriptions_purchase_unique,
        DROP COLUMN purchase_transaction_id,
        DROP COLUMN perpetual
    `);
    await queryRunner.query(`
      ALTER TABLE plans
        DROP CONSTRAINT plans_interval_check,
        ADD CONSTRAINT plans_interval_check CHECK (interval IN (${list(PRE_092B_INTERVALS)}))
    `);
  }
}
