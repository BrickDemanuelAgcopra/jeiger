/**
 * The price book (TASK-092c · `MON-3`; feature map §39 "Dynamic pricing
 * engine"; ADR-123).
 *
 * **`price_tests`** — an A/B price test on one plan: its variants and shares,
 * and a lifecycle (draft → running → ended) the service walks.
 *
 * **`plan_prices`** — the book: one row per scheduled price, optionally for a
 * country, a platform and a test variant, in force from `effective_from` until
 * `effective_until`. A price is never edited in place, because a price that
 * somebody was charged is a fact about the past: `plan_prices_frozen` refuses
 * every UPDATE except moving `effective_until`, and a DELETE of a row that has
 * already taken effect. Ending a price and scheduling the next one are the only
 * writes, and both leave the history readable.
 *
 * **`billing_subscriptions`** gains the terms a sale was made on — the book row,
 * and the price test and variant it was sold under — copied at the sale, so a
 * test's results are counted from commerce's own rows (no module reads the
 * other's table) and a later price change does not rewrite what was sold.
 */

import { PRICE_PLATFORMS, PRICE_TEST_STATUSES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class PriceBooks1789008700000 implements MigrationInterface {
  name = 'PriceBooks1789008700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE price_tests (
        id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        key           text        NOT NULL,
        plan_id       uuid        NOT NULL REFERENCES plans (id) ON DELETE RESTRICT,
        name          text        NOT NULL,
        status        text        NOT NULL DEFAULT 'draft',
        variants_json jsonb       NOT NULL,
        started_at    timestamptz,
        ended_at      timestamptz,
        created_by    uuid,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT price_tests_key_unique UNIQUE (key),
        CONSTRAINT price_tests_status_check CHECK (status IN (${list(PRICE_TEST_STATUSES)})),
        -- A test that has run has a start; one that has ended has an end.
        CONSTRAINT price_tests_started_check
          CHECK ((status = 'draft') = (started_at IS NULL) OR status = 'ended'),
        CONSTRAINT price_tests_ended_check CHECK ((status = 'ended') = (ended_at IS NOT NULL))
      )
    `);
    /**
     * One running test per plan: a buyer is in at most one cohort for a price,
     * so what they are quoted and what a test's results count cannot depend on
     * which of two overlapping tests was read first.
     */
    await queryRunner.query(
      `CREATE UNIQUE INDEX price_tests_one_running ON price_tests (plan_id) WHERE status = 'running'`,
    );

    await queryRunner.query(`
      CREATE TABLE plan_prices (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        plan_id         uuid        NOT NULL REFERENCES plans (id) ON DELETE RESTRICT,
        country         char(2),
        platform        text,
        currency        char(3)     NOT NULL,
        amount          bigint      NOT NULL,
        intro_amount    bigint,
        intro_periods   smallint,
        price_test_id   uuid        REFERENCES price_tests (id) ON DELETE RESTRICT,
        variant         text,
        effective_from  timestamptz NOT NULL,
        effective_until timestamptz,
        created_by      uuid,
        created_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT plan_prices_platform_check CHECK (platform IN (${list(PRICE_PLATFORMS)})),
        CONSTRAINT plan_prices_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT plan_prices_country_check CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
        CONSTRAINT plan_prices_amount_check CHECK (amount >= 0),
        CONSTRAINT plan_prices_intro_check
          CHECK ((intro_amount IS NULL) = (intro_periods IS NULL)
                 AND (intro_amount IS NULL OR (intro_amount >= 0 AND intro_amount < amount))
                 AND (intro_periods IS NULL OR intro_periods BETWEEN 1 AND 24)),
        CONSTRAINT plan_prices_test_check CHECK ((price_test_id IS NULL) = (variant IS NULL)),
        CONSTRAINT plan_prices_window_check
          CHECK (effective_until IS NULL OR effective_until > effective_from)
      )
    `);
    /** The resolver's one read: every row of a plan. */
    await queryRunner.query(
      `CREATE INDEX plan_prices_plan_idx ON plan_prices (plan_id, effective_from)`,
    );

    await queryRunner.query(`
      CREATE FUNCTION plan_prices_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          IF OLD.effective_from <= now() THEN
            RAISE EXCEPTION 'plan_prices: a price that has taken effect cannot be deleted; end it instead'
              USING ERRCODE = 'restrict_violation';
          END IF;
          RETURN OLD;
        END IF;
        IF (NEW.plan_id, NEW.country, NEW.platform, NEW.currency, NEW.amount, NEW.intro_amount,
            NEW.intro_periods, NEW.price_test_id, NEW.variant, NEW.effective_from, NEW.created_by,
            NEW.created_at)
           IS DISTINCT FROM
           (OLD.plan_id, OLD.country, OLD.platform, OLD.currency, OLD.amount, OLD.intro_amount,
            OLD.intro_periods, OLD.price_test_id, OLD.variant, OLD.effective_from, OLD.created_by,
            OLD.created_at) THEN
          RAISE EXCEPTION 'plan_prices: a price is never edited; only effective_until may move'
            USING ERRCODE = 'restrict_violation';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER plan_prices_frozen
        BEFORE UPDATE OR DELETE ON plan_prices
        FOR EACH ROW EXECUTE FUNCTION plan_prices_frozen()
    `);

    await queryRunner.query(`
      ALTER TABLE billing_subscriptions
        ADD COLUMN price_row_id  uuid,
        ADD COLUMN price_test_id uuid,
        ADD COLUMN price_variant text,
        ADD CONSTRAINT billing_subscriptions_price_test_check
          CHECK ((price_test_id IS NULL) = (price_variant IS NULL))
    `);
    await queryRunner.query(
      `CREATE INDEX billing_subscriptions_price_test_idx
         ON billing_subscriptions (price_test_id) WHERE price_test_id IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT (SELECT count(*)::int FROM plan_prices) + (SELECT count(*)::int FROM price_tests) AS n`,
    )) as { n: number }[];
    if ((rows[0]?.n ?? 0) > 0) {
      // A price somebody was charged is history; dropping the book would leave
      // subscriptions citing prices that no longer exist anywhere.
      throw new Error('Refusing to revert: plan_prices or price_tests holds rows.');
    }
    await queryRunner.query(`DROP INDEX billing_subscriptions_price_test_idx`);
    await queryRunner.query(`
      ALTER TABLE billing_subscriptions
        DROP CONSTRAINT billing_subscriptions_price_test_check,
        DROP COLUMN price_variant,
        DROP COLUMN price_test_id,
        DROP COLUMN price_row_id
    `);
    await queryRunner.query(`DROP TRIGGER plan_prices_frozen ON plan_prices`);
    await queryRunner.query(`DROP FUNCTION plan_prices_frozen()`);
    await queryRunner.query(`DROP TABLE plan_prices`);
    await queryRunner.query(`DROP TABLE price_tests`);
  }
}
