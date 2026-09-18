/**
 * The consumables wallet (P68 · `PAY-2`; PDD §13 "wallet/coins use an
 * append-only ledger with balance snapshots"; ADR-076).
 *
 * Five tables, all `modules/commerce`'s:
 *
 * - **`consumable_skus`** and **`consumable_sku_prices`** — the catalogue
 *   (feature map §28 "Consumables catalog, package manager, pricing,
 *   expiration"). A SKU's kind and quantity are what was sold and never change;
 *   a price is one row per country plus at most one global row
 *   (`NULLS NOT DISTINCT`), both administrator decisions, so both ship empty.
 * - **`wallet_lots`** — where credits are: a weekly grant (`grant_key`
 *   unique, so two replicas granting the same period collide), a purchase
 *   (`transaction_id` unique, so a redelivered webhook credits once) or an
 *   adjustment. `0 ≤ remaining ≤ quantity`. Erasure zeroes nothing and
 *   deletes nothing here: it detaches `user_id`, because ledger rows point at
 *   the lot and a ledger row may not be deleted.
 * - **`wallet_balances`** — the snapshot a screen reads, `balance ≥ 0`.
 * - **`wallet_ledger`** — the history, **append-only**: a row trigger refuses
 *   DELETE and every UPDATE but detaching `user_id` (`AUTH-6` erasure may not
 *   destroy a financial record, only unlink it — the `transactions`
 *   precedent), and a statement trigger refuses TRUNCATE. Each row's `delta`
 *   carries the sign its reason implies and `balance_after` is never negative.
 *
 * The invariant that spans them — balance = Σ remaining = Σ delta — is kept by
 * the advisory lock every write takes (`wallet.store.ts`) and stated as
 * `walletViolations` in `@jeiger/contracts`, which the integration suite runs
 * over these rows.
 */

import { CONSUMABLE_KINDS, WALLET_LEDGER_REASONS, WALLET_LOT_SOURCES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateWallet1789004300000 implements MigrationInterface {
  name = 'CreateWallet1789004300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE consumable_skus (
        id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        code           text        NOT NULL UNIQUE,
        kind           text        NOT NULL,
        quantity       integer     NOT NULL,
        expiry_days    integer     NULL,
        active         boolean     NOT NULL DEFAULT false,
        store_products jsonb       NOT NULL DEFAULT '{}'::jsonb,
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT consumable_skus_code_check CHECK (code ~ '^[a-z0-9][a-z0-9._-]{1,63}$'),
        CONSTRAINT consumable_skus_kind_check CHECK (kind IN (${list(CONSUMABLE_KINDS)})),
        CONSTRAINT consumable_skus_quantity_check CHECK (quantity BETWEEN 1 AND 10000),
        CONSTRAINT consumable_skus_expiry_check
          CHECK (expiry_days IS NULL OR expiry_days BETWEEN 1 AND 3650),
        CONSTRAINT consumable_skus_store_products_check
          CHECK (jsonb_typeof(store_products) = 'object')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE consumable_sku_prices (
        id       uuid     PRIMARY KEY DEFAULT gen_random_uuid(),
        sku_id   uuid     NOT NULL REFERENCES consumable_skus (id) ON DELETE CASCADE,
        country  char(2)  NULL,
        currency char(3)  NOT NULL,
        amount   bigint   NOT NULL,
        CONSTRAINT consumable_sku_prices_one_per_country UNIQUE NULLS NOT DISTINCT (sku_id, country),
        CONSTRAINT consumable_sku_prices_amount_check CHECK (amount > 0),
        CONSTRAINT consumable_sku_prices_country_check CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
        CONSTRAINT consumable_sku_prices_currency_check CHECK (currency ~ '^[A-Z]{3}$')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE wallet_balances (
        user_id    uuid        NOT NULL,
        kind       text        NOT NULL,
        balance    integer     NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, kind),
        CONSTRAINT wallet_balances_kind_check CHECK (kind IN (${list(CONSUMABLE_KINDS)})),
        CONSTRAINT wallet_balances_non_negative CHECK (balance >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE wallet_lots (
        id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        -- NULL only after AUTH-6 erasure detached it, like the ledger rows naming it.
        user_id        uuid        NULL,
        kind           text        NOT NULL,
        source         text        NOT NULL,
        quantity       integer     NOT NULL,
        remaining      integer     NOT NULL,
        expires_at     timestamptz NULL,
        grant_key      text        NULL UNIQUE,
        transaction_id uuid        NULL UNIQUE,
        sku_id         uuid        NULL,
        created_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT wallet_lots_kind_check CHECK (kind IN (${list(CONSUMABLE_KINDS)})),
        CONSTRAINT wallet_lots_source_check CHECK (source IN (${list(WALLET_LOT_SOURCES)})),
        CONSTRAINT wallet_lots_quantity_check CHECK (quantity > 0),
        CONSTRAINT wallet_lots_remaining_check CHECK (remaining BETWEEN 0 AND quantity),
        CONSTRAINT wallet_lots_grant_keyed_check CHECK ((source = 'grant') = (grant_key IS NOT NULL)),
        CONSTRAINT wallet_lots_grant_expires_check CHECK (source <> 'grant' OR expires_at IS NOT NULL),
        CONSTRAINT wallet_lots_purchase_paid_check
          CHECK ((source = 'purchase') = (transaction_id IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX wallet_lots_live_idx ON wallet_lots (user_id, kind, expires_at)
        WHERE remaining > 0`,
    );
    await queryRunner.query(
      `CREATE INDEX wallet_lots_due_idx ON wallet_lots (expires_at)
        WHERE remaining > 0 AND expires_at IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE wallet_ledger (
        id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        user_id         uuid        NULL,
        kind            text        NOT NULL,
        lot_id          uuid        NOT NULL REFERENCES wallet_lots (id),
        reason          text        NOT NULL,
        delta           integer     NOT NULL,
        balance_after   integer     NOT NULL,
        reference       text        NULL,
        idempotency_key text        NULL UNIQUE,
        created_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT wallet_ledger_kind_check CHECK (kind IN (${list(CONSUMABLE_KINDS)})),
        CONSTRAINT wallet_ledger_reason_check CHECK (reason IN (${list(WALLET_LEDGER_REASONS)})),
        CONSTRAINT wallet_ledger_delta_sign_check CHECK (
          (reason IN ('spend', 'expire') AND delta < 0)
          OR (reason IN ('grant', 'purchase', 'adjustment', 'release') AND delta > 0)
        ),
        CONSTRAINT wallet_ledger_balance_after_check CHECK (balance_after >= 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX wallet_ledger_user_idx ON wallet_ledger (user_id, kind, id DESC)`,
    );
    await queryRunner.query(`CREATE INDEX wallet_ledger_lot_idx ON wallet_ledger (lot_id)`);

    await queryRunner.query(`
      CREATE FUNCTION wallet_ledger_append_only() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE'
           AND NEW.user_id IS NULL
           AND NEW.id              IS NOT DISTINCT FROM OLD.id
           AND NEW.kind            IS NOT DISTINCT FROM OLD.kind
           AND NEW.lot_id          IS NOT DISTINCT FROM OLD.lot_id
           AND NEW.reason          IS NOT DISTINCT FROM OLD.reason
           AND NEW.delta           IS NOT DISTINCT FROM OLD.delta
           AND NEW.balance_after   IS NOT DISTINCT FROM OLD.balance_after
           AND NEW.reference       IS NOT DISTINCT FROM OLD.reference
           AND NEW.idempotency_key IS NOT DISTINCT FROM OLD.idempotency_key
           AND NEW.created_at      IS NOT DISTINCT FROM OLD.created_at THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION
          'wallet_ledger is append-only; % is not permitted (only detaching user_id for AUTH-6 erasure is)', TG_OP
          USING ERRCODE = '0A000';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER wallet_ledger_no_mutation
        BEFORE UPDATE OR DELETE ON wallet_ledger
        FOR EACH ROW EXECUTE FUNCTION wallet_ledger_append_only()
    `);
    await queryRunner.query(`
      CREATE TRIGGER wallet_ledger_no_truncate
        BEFORE TRUNCATE ON wallet_ledger
        FOR EACH STATEMENT EXECUTE FUNCTION wallet_ledger_append_only()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE wallet_ledger`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS wallet_ledger_append_only()`);
    await queryRunner.query(`DROP TABLE wallet_lots`);
    await queryRunner.query(`DROP TABLE wallet_balances`);
    await queryRunner.query(`DROP TABLE consumable_sku_prices`);
    await queryRunner.query(`DROP TABLE consumable_skus`);
  }
}
