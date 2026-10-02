/**
 * The RPS virtual-goods economy (P102a · `RPS-8`; PDD §9.4, §13; ADR-146).
 *
 * Five tables, all `modules/game`'s:
 *
 * - **`virtual_goods`** — the catalogue (PDD §9.4 `virtual_goods(id, kind,
 *   sku, price_coins, price_money_json, rarity, drop_rate)`; the money price
 *   is P102b's). A SKU and a kind never change. The compliance guard lives in
 *   `@jeiger/contracts` and the service; the CHECKs here are the part a
 *   database can say: a cosmetic kind, a drop rate in [0, 1], a positive coin
 *   price, a free default neither sold nor dropped.
 * - **`user_inventory`** — one row per owned item, `UNIQUE (user_id, item_id)`
 *   so a redelivered purchase cannot own twice. Defaults have no row.
 * - **`user_cosmetic_equips`** — one item per slot per account.
 * - **`coin_balances`** — the snapshot a screen reads, `balance ≥ 0`.
 * - **`coin_ledger`** — the history, **append-only** exactly as P68's
 *   `wallet_ledger`: a row trigger refuses DELETE and every UPDATE but detaching
 *   `user_id` (`AUTH-6`), a statement trigger refuses TRUNCATE, every `delta`
 *   carries its reason's sign and `balance_after` is never negative. There is no
 *   `transfer` reason: coins never move between accounts.
 *
 * Seeds the P62 stub's ids so the room and the clients keep drawing what they
 * draw today: the `default` arena and the four emotes as free defaults, and
 * `phobos`/`tycho` **off sale with no price** — a price is an administrator's
 * decision (PRD §12 q1015).
 */

import {
  COIN_LEDGER_REASONS,
  EQUIP_SLOTS,
  VIRTUAL_GOOD_KINDS,
  VIRTUAL_GOOD_RARITIES,
  VIRTUAL_GOOD_SOURCES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const SEED: readonly {
  sku: string;
  kind: string;
  name: string;
  defaultOwned: boolean;
  assets: Record<string, string>;
}[] = [
  {
    sku: 'default',
    kind: 'arena_theme',
    name: 'Night arena',
    defaultOwned: true,
    assets: { floor: '#0f1117', grid: '#2a2f3d', accent: '#8b5cf6' },
  },
  {
    sku: 'phobos',
    kind: 'arena_theme',
    name: 'Phobos',
    defaultOwned: false,
    assets: { floor: '#140b0b', grid: '#3d1f1f', accent: '#f59e0b' },
  },
  {
    sku: 'tycho',
    kind: 'arena_theme',
    name: 'Tycho',
    defaultOwned: false,
    assets: { floor: '#070d14', grid: '#173042', accent: '#a78bfa' },
  },
  { sku: 'wave', kind: 'emote', name: 'Wave', defaultOwned: true, assets: { glyph: '👋' } },
  { sku: 'gg', kind: 'emote', name: 'GG', defaultOwned: true, assets: { glyph: '🤝' } },
  { sku: 'nice', kind: 'emote', name: 'Nice', defaultOwned: true, assets: { glyph: '🔥' } },
  { sku: 'hurry', kind: 'emote', name: 'Hurry', defaultOwned: true, assets: { glyph: '⏳' } },
];

export class CreateVirtualGoods1789010430000 implements MigrationInterface {
  name = 'CreateVirtualGoods1789010430000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE virtual_goods (
        id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        sku           text        NOT NULL UNIQUE,
        kind          text        NOT NULL,
        name          text        NOT NULL,
        description   text        NOT NULL DEFAULT '',
        rarity        text        NOT NULL DEFAULT 'common',
        drop_rate     numeric(7,6) NULL,
        price_coins   integer     NULL,
        default_owned boolean     NOT NULL DEFAULT false,
        active        boolean     NOT NULL DEFAULT false,
        assets        jsonb       NOT NULL DEFAULT '{}'::jsonb,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT virtual_goods_sku_check CHECK (sku ~ '^[a-z0-9_]{1,32}$'),
        CONSTRAINT virtual_goods_kind_check CHECK (kind IN (${list(VIRTUAL_GOOD_KINDS)})),
        CONSTRAINT virtual_goods_rarity_check CHECK (rarity IN (${list(VIRTUAL_GOOD_RARITIES)})),
        CONSTRAINT virtual_goods_drop_rate_check CHECK (drop_rate IS NULL OR drop_rate BETWEEN 0 AND 1),
        CONSTRAINT virtual_goods_price_check CHECK (price_coins IS NULL OR price_coins > 0),
        CONSTRAINT virtual_goods_default_free_check
          CHECK (NOT default_owned OR (price_coins IS NULL AND drop_rate IS NULL)),
        CONSTRAINT virtual_goods_name_check CHECK (char_length(name) BETWEEN 1 AND 60),
        CONSTRAINT virtual_goods_description_check CHECK (char_length(description) <= 280),
        CONSTRAINT virtual_goods_assets_check CHECK (jsonb_typeof(assets) = 'object')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE user_inventory (
        id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id        uuid        NOT NULL,
        item_id        uuid        NOT NULL REFERENCES virtual_goods (id),
        source         text        NOT NULL,
        coin_ledger_id bigint      NULL,
        gifted_by      uuid        NULL,
        acquired_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT user_inventory_once UNIQUE (user_id, item_id),
        CONSTRAINT user_inventory_source_check CHECK (source IN (${list(VIRTUAL_GOOD_SOURCES)})),
        -- A gift names its sender until AUTH-6 erasure detaches the sender.
        CONSTRAINT user_inventory_gift_check CHECK (gifted_by IS NULL OR source = 'gift'),
        CONSTRAINT user_inventory_not_self_gift CHECK (gifted_by IS NULL OR gifted_by <> user_id)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE user_cosmetic_equips (
        user_id    uuid        NOT NULL,
        slot       text        NOT NULL,
        item_id    uuid        NOT NULL REFERENCES virtual_goods (id),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, slot),
        CONSTRAINT user_cosmetic_equips_slot_check CHECK (slot IN (${list(EQUIP_SLOTS)}))
      )
    `);

    await queryRunner.query(`
      CREATE TABLE coin_balances (
        user_id    uuid        PRIMARY KEY,
        balance    integer     NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT coin_balances_non_negative CHECK (balance >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE coin_ledger (
        id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        -- NULL only after AUTH-6 erasure detached it.
        user_id         uuid        NULL,
        reason          text        NOT NULL,
        delta           integer     NOT NULL,
        balance_after   integer     NOT NULL,
        reference       text        NULL,
        idempotency_key text        NULL UNIQUE,
        created_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT coin_ledger_reason_check CHECK (reason IN (${list(COIN_LEDGER_REASONS)})),
        CONSTRAINT coin_ledger_delta_sign_check CHECK (
          (reason IN ('spend', 'revoke') AND delta < 0)
          OR (reason IN ('earn', 'purchase', 'refund', 'adjustment') AND delta > 0)
        ),
        CONSTRAINT coin_ledger_balance_after_check CHECK (balance_after >= 0)
      )
    `);
    await queryRunner.query(`CREATE INDEX coin_ledger_user_idx ON coin_ledger (user_id, id DESC)`);
    await queryRunner.query(
      `CREATE INDEX coin_ledger_earn_day_idx ON coin_ledger (user_id, created_at) WHERE reason = 'earn'`,
    );
    await queryRunner.query(
      `ALTER TABLE user_inventory ADD CONSTRAINT user_inventory_ledger_fk
         FOREIGN KEY (coin_ledger_id) REFERENCES coin_ledger (id)`,
    );

    await queryRunner.query(`
      CREATE FUNCTION coin_ledger_append_only() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE'
           AND NEW.user_id IS NULL
           AND NEW.id              IS NOT DISTINCT FROM OLD.id
           AND NEW.reason          IS NOT DISTINCT FROM OLD.reason
           AND NEW.delta           IS NOT DISTINCT FROM OLD.delta
           AND NEW.balance_after   IS NOT DISTINCT FROM OLD.balance_after
           AND NEW.reference       IS NOT DISTINCT FROM OLD.reference
           AND NEW.idempotency_key IS NOT DISTINCT FROM OLD.idempotency_key
           AND NEW.created_at      IS NOT DISTINCT FROM OLD.created_at THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION
          'coin_ledger is append-only; % is not permitted (only detaching user_id for AUTH-6 erasure is)', TG_OP
          USING ERRCODE = '0A000';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER coin_ledger_no_mutation
        BEFORE UPDATE OR DELETE ON coin_ledger
        FOR EACH ROW EXECUTE FUNCTION coin_ledger_append_only()
    `);
    await queryRunner.query(`
      CREATE TRIGGER coin_ledger_no_truncate
        BEFORE TRUNCATE ON coin_ledger
        FOR EACH STATEMENT EXECUTE FUNCTION coin_ledger_append_only()
    `);

    await queryRunner.query(
      `INSERT INTO virtual_goods (sku, kind, name, default_owned, active, assets)
       SELECT seed.sku, seed.kind, seed.name, seed.default_owned, seed.default_owned, seed.assets
         FROM jsonb_to_recordset($1::jsonb)
           AS seed (sku text, kind text, name text, default_owned boolean, assets jsonb)`,
      [
        JSON.stringify(
          SEED.map((item) => ({
            sku: item.sku,
            kind: item.kind,
            name: item.name,
            default_owned: item.defaultOwned,
            assets: item.assets,
          })),
        ),
      ],
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE user_cosmetic_equips`);
    await queryRunner.query(`DROP TABLE user_inventory`);
    await queryRunner.query(`DROP TABLE coin_ledger`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS coin_ledger_append_only()`);
    await queryRunner.query(`DROP TABLE coin_balances`);
    await queryRunner.query(`DROP TABLE virtual_goods`);
  }
}
