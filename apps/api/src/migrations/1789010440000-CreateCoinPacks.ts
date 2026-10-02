/**
 * Coin packs — what money buys in the RPS economy (P102b · `RPS-8`, `MON-1`;
 * PDD §9.4, §13; ADR-147).
 *
 * Three tables, all `modules/commerce`'s:
 *
 * - **`coin_packs`** — the catalogue: a code and a fixed number of coins, both
 *   what was sold and never changed; created inactive, because selling is a
 *   second decision taken once it has a price. Its store product ids are what
 *   P78's decider maps an App Store consumable or a Play one-time product to.
 * - **`coin_pack_prices`** — one row per country plus at most one global row
 *   (`NULLS NOT DISTINCT`), the P68 shape. Ships empty: a price is an
 *   administrator's decision (PRD §12 q1015).
 * - **`coin_pack_purchases`** — one row per charge that bought a pack, keyed by
 *   the `transactions` row: the coins it bought (fixed at sale), when they were
 *   credited, and what a reversal has since taken back (`revoked_coins`) or
 *   could not take because they were spent (`unrecovered_coins`, q1020). The
 *   two never exceed the pack. Erasure detaches `user_id`; the charge it
 *   points at is a financial record and stays.
 *
 * The coins themselves are `modules/game`'s `coin_ledger`, reached only through
 * `COIN_WALLET`; nothing here reads it.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateCoinPacks1789010440000 implements MigrationInterface {
  name = 'CreateCoinPacks1789010440000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE coin_packs (
        id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        code           text        NOT NULL UNIQUE,
        coins          integer     NOT NULL,
        active         boolean     NOT NULL DEFAULT false,
        store_products jsonb       NOT NULL DEFAULT '{}'::jsonb,
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT coin_packs_code_check CHECK (code ~ '^[a-z0-9][a-z0-9._-]{1,63}$'),
        CONSTRAINT coin_packs_coins_check CHECK (coins BETWEEN 1 AND 1000000),
        CONSTRAINT coin_packs_store_products_check CHECK (jsonb_typeof(store_products) = 'object')
      )
    `);
    // One pack per store product: a store purchase must map to exactly one thing.
    await queryRunner.query(`
      CREATE UNIQUE INDEX coin_packs_apple_product
        ON coin_packs ((store_products ->> 'apple')) WHERE store_products ? 'apple'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX coin_packs_google_product
        ON coin_packs ((store_products ->> 'google')) WHERE store_products ? 'google'
    `);

    await queryRunner.query(`
      CREATE TABLE coin_pack_prices (
        id       uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
        pack_id  uuid    NOT NULL REFERENCES coin_packs (id) ON DELETE CASCADE,
        country  char(2) NULL,
        currency char(3) NOT NULL,
        amount   bigint  NOT NULL,
        CONSTRAINT coin_pack_prices_one_per_country UNIQUE NULLS NOT DISTINCT (pack_id, country),
        CONSTRAINT coin_pack_prices_amount_check CHECK (amount > 0),
        CONSTRAINT coin_pack_prices_country_check CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
        CONSTRAINT coin_pack_prices_currency_check CHECK (currency ~ '^[A-Z]{3}$')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE coin_pack_purchases (
        transaction_id    uuid        PRIMARY KEY REFERENCES transactions (id),
        user_id           uuid        NULL,
        pack_id           uuid        NOT NULL REFERENCES coin_packs (id),
        coins             integer     NOT NULL,
        credited_at       timestamptz NULL,
        revoked_coins     integer     NOT NULL DEFAULT 0,
        unrecovered_coins integer     NOT NULL DEFAULT 0,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT coin_pack_purchases_coins_check CHECK (coins BETWEEN 1 AND 1000000),
        CONSTRAINT coin_pack_purchases_reversal_check
          CHECK (revoked_coins >= 0 AND unrecovered_coins >= 0
                 AND revoked_coins + unrecovered_coins <= coins),
        -- Nothing is taken back from coins that were never given.
        CONSTRAINT coin_pack_purchases_credited_check
          CHECK (credited_at IS NOT NULL OR revoked_coins + unrecovered_coins = 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX coin_pack_purchases_user ON coin_pack_purchases (user_id) WHERE user_id IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE coin_pack_purchases`);
    await queryRunner.query(`DROP TABLE coin_pack_prices`);
    await queryRunner.query(`DROP TABLE coin_packs`);
  }
}
