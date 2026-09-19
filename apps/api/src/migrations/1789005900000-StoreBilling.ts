/**
 * App Store and Google Play billing (P78 · TASK-078; `PAY-1` mobile; PDD §13
 * "Mobile billing"; ADR-086).
 *
 * **`store_accounts`** — one row per account that has opened the store screen:
 * the UUID the phone hands the store with every purchase (StoreKit's
 * `appAccountToken`, Play's `obfuscatedAccountId`), which the store signs back
 * into the transaction. A signed transaction is a bearer credential until it is
 * bound to an account; this is the binding. Random rather than derived from the
 * account id, so the store never holds a JEIGER identifier.
 *
 * **`billing_subscriptions` gains the store** — commerce's own row beside the
 * `user_subscriptions` projection, the P26 two-row rule, for every provider:
 *
 * - `store` (`web` for Stripe) and `store_original_id` (Apple's
 *   `originalTransactionId`, Play's first purchase token), unique together, so a
 *   store subscription is **one row whoever presents it** — which is what makes
 *   a replayed notification, a restore and a second account presenting the same
 *   receipt all resolve to the same row;
 * - `store_state_at` — the signed instant of the store snapshot last applied, so
 *   an out-of-order notification cannot overwrite a newer state;
 * - `store_environment` — a sandbox purchase is kept apart from revenue.
 *
 * The CHECKs say what a row of each kind may hold: a web row has no store id, a
 * store row has no Stripe id. The one-live-per-plan index narrows to `web`:
 * Stripe's double-submitted checkout is what it prevents, and a store purchase
 * the store has already charged for must be recordable (PRD §12 q495).
 *
 * The wallet's `revoke` reason is `WalletRevokeReason`, its own file so a suite
 * that applies the billing tables need not apply the wallet's.
 */

import { STORE_ENVIRONMENTS } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class StoreBilling1789005900000 implements MigrationInterface {
  name = 'StoreBilling1789005900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE store_accounts (
        user_id            uuid        PRIMARY KEY,
        app_account_token  uuid        NOT NULL DEFAULT gen_random_uuid(),
        created_at         timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT store_accounts_token_unique UNIQUE (app_account_token)
      )
    `);

    await queryRunner.query(`
      ALTER TABLE billing_subscriptions
        ADD COLUMN store              text        NOT NULL DEFAULT 'web',
        ADD COLUMN store_original_id  text,
        ADD COLUMN store_product_id   text,
        ADD COLUMN store_environment  text,
        ADD COLUMN store_state_at     timestamptz,
        ADD COLUMN auto_renew         boolean     NOT NULL DEFAULT true,
        ADD CONSTRAINT billing_subscriptions_store_check
          CHECK (store IN ('web', 'apple', 'google')),
        ADD CONSTRAINT billing_subscriptions_store_identity_check
          CHECK ((store = 'web') = (store_original_id IS NULL)
             AND (store = 'web') = (store_product_id IS NULL)
             AND (store = 'web') = (store_environment IS NULL)),
        ADD CONSTRAINT billing_subscriptions_store_stripe_check
          CHECK (store = 'web' OR (stripe_subscription_id IS NULL AND stripe_customer_id IS NULL)),
        -- NULL (a web row) passes a CHECK, so no IS NULL arm is needed.
        ADD CONSTRAINT billing_subscriptions_store_environment_check
          CHECK (store_environment IN (${list(STORE_ENVIRONMENTS)}))
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX billing_subscriptions_store_unique
         ON billing_subscriptions (store, store_original_id)
         WHERE store_original_id IS NOT NULL`,
    );
    await queryRunner.query(`DROP INDEX billing_subscriptions_live_unique`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX billing_subscriptions_live_unique
         ON billing_subscriptions (user_id, plan_id)
         WHERE store = 'web' AND status IN ('trialing', 'active', 'grace', 'past_due')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const stores = (await queryRunner.query(
      `SELECT count(*)::int AS n FROM billing_subscriptions WHERE store <> 'web'`,
    )) as { n: number }[];
    if ((stores[0]?.n ?? 0) > 0) {
      // Dropping the columns would leave rows that claim a Stripe subscription
      // they never had; deleting them is not a decision a migration may take.
      throw new Error('Refusing to revert: billing_subscriptions holds store subscriptions.');
    }
    await queryRunner.query(`DROP INDEX billing_subscriptions_live_unique`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX billing_subscriptions_live_unique
         ON billing_subscriptions (user_id, plan_id)
         WHERE status IN ('trialing', 'active', 'grace', 'past_due')`,
    );
    await queryRunner.query(`DROP INDEX billing_subscriptions_store_unique`);
    await queryRunner.query(`
      ALTER TABLE billing_subscriptions
        DROP CONSTRAINT billing_subscriptions_store_environment_check,
        DROP CONSTRAINT billing_subscriptions_store_stripe_check,
        DROP CONSTRAINT billing_subscriptions_store_identity_check,
        DROP CONSTRAINT billing_subscriptions_store_check,
        DROP COLUMN auto_renew,
        DROP COLUMN store_state_at,
        DROP COLUMN store_environment,
        DROP COLUMN store_product_id,
        DROP COLUMN store_original_id,
        DROP COLUMN store
    `);
    await queryRunner.query(`DROP TABLE store_accounts`);
  }
}
