/**
 * Menus, Menu Vision imports and ordering (P98a · `RST-3`; ADR-132).
 *
 * **`restaurant_menus` → `restaurant_menu_sections` → `restaurant_menu_items`.**
 * Feature map §22's "categories, items, prices". A price is `bigint` minor
 * units of its menu's currency (CLAUDE.md: no float money), `NULL` for a dish
 * printed without one. `dietary` holds taxonomy attribute keys, checked against
 * the `dietary` group's catalogue by the service — a text array rather than a
 * join table, because nothing queries a dish by its marks and the catalogue is
 * `modules/taxonomy`'s to hold. `photo_ids` orders media the business owns, as
 * `products.images` does. Nothing is ever deleted: a menu, a section or a dish
 * is archived, so a referral or an import that names one still reads.
 *
 * **`restaurant_menu_imports`** — one Menu Vision reading of one photograph:
 * the draft the model produced, awaiting a person, then applied (naming the
 * menu it became) or discarded. `created_by` is forgotten on erasure.
 *
 * **`restaurant_ordering_links`** — which provider a restaurant orders through,
 * per mode. One active link per provider and mode.
 *
 * **`restaurant_order_referrals`** — one Order tap: the reference a reporting
 * provider hands back. It records the surface, never who tapped (§39's
 * attribution is "originating surface", and a referral outlives a session).
 *
 * **`restaurant_orders`** — one order a provider reported as coming from a
 * referral, with the commission the ledger recorded on it. Unique per provider
 * order, which is what makes a redelivered callback a no-op.
 *
 * No foreign key to `businesses` or `media`: another module's tables (P97a's
 * rule). Keys between these tables are real ones.
 */

import {
  MENU_IMPORT_STATUSES,
  MENU_STATUSES,
  ORDER_EVENT_STATUSES,
  ORDER_REFERRAL_SURFACES,
  ORDERING_MODES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class CreateMenusAndOrdering1789009100000 implements MigrationInterface {
  name = 'CreateMenusAndOrdering1789009100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE restaurant_menus (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id uuid        NOT NULL,
        name        text        NOT NULL,
        description text,
        currency    char(3)     NOT NULL,
        position    integer     NOT NULL DEFAULT 0,
        status      text        NOT NULL DEFAULT 'active',
        updated_by  uuid,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT restaurant_menus_status_check CHECK (status IN (${list(MENU_STATUSES)})),
        CONSTRAINT restaurant_menus_currency_check CHECK (currency ~ '^[A-Z]{3}$')
      )
    `);
    await queryRunner.query(
      `CREATE INDEX restaurant_menus_business_idx ON restaurant_menus (business_id, position)
         WHERE status = 'active'`,
    );

    await queryRunner.query(`
      CREATE TABLE restaurant_menu_sections (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        menu_id     uuid        NOT NULL REFERENCES restaurant_menus (id),
        business_id uuid        NOT NULL,
        name        text        NOT NULL,
        description text,
        position    integer     NOT NULL DEFAULT 0,
        status      text        NOT NULL DEFAULT 'active',
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT restaurant_menu_sections_status_check CHECK (status IN (${list(MENU_STATUSES)}))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX restaurant_menu_sections_menu_idx ON restaurant_menu_sections (menu_id, position)`,
    );

    await queryRunner.query(`
      CREATE TABLE restaurant_menu_items (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        section_id  uuid        NOT NULL REFERENCES restaurant_menu_sections (id),
        menu_id     uuid        NOT NULL REFERENCES restaurant_menus (id),
        business_id uuid        NOT NULL,
        name        text        NOT NULL,
        description text,
        price_minor bigint,
        dietary     text[]      NOT NULL DEFAULT '{}',
        popular     boolean     NOT NULL DEFAULT false,
        photo_ids   uuid[]      NOT NULL DEFAULT '{}',
        available   boolean     NOT NULL DEFAULT true,
        position    integer     NOT NULL DEFAULT 0,
        status      text        NOT NULL DEFAULT 'active',
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT restaurant_menu_items_status_check CHECK (status IN (${list(MENU_STATUSES)})),
        CONSTRAINT restaurant_menu_items_price_check CHECK (price_minor IS NULL OR price_minor >= 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX restaurant_menu_items_menu_idx ON restaurant_menu_items (menu_id, section_id, position)`,
    );

    await queryRunner.query(`
      CREATE TABLE restaurant_menu_imports (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id       uuid        NOT NULL,
        media_id          uuid        NOT NULL,
        currency          char(3)     NOT NULL,
        status            text        NOT NULL DEFAULT 'draft',
        draft             jsonb       NOT NULL,
        unmatched_dietary text[]      NOT NULL DEFAULT '{}',
        applied_menu_id   uuid        REFERENCES restaurant_menus (id),
        created_by        uuid,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT restaurant_menu_imports_status_check
          CHECK (status IN (${list(MENU_IMPORT_STATUSES)})),
        CONSTRAINT restaurant_menu_imports_applied_check
          CHECK ((status = 'applied') = (applied_menu_id IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX restaurant_menu_imports_business_idx
         ON restaurant_menu_imports (business_id, created_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE restaurant_ordering_links (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id  uuid        NOT NULL,
        provider     text        NOT NULL,
        mode         text        NOT NULL,
        external_ref text        NOT NULL,
        status       text        NOT NULL DEFAULT 'active',
        updated_by   uuid,
        created_at   timestamptz NOT NULL DEFAULT now(),
        updated_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT restaurant_ordering_links_mode_check CHECK (mode IN (${list(ORDERING_MODES)})),
        CONSTRAINT restaurant_ordering_links_status_check CHECK (status IN (${list(MENU_STATUSES)}))
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX restaurant_ordering_links_active_key
         ON restaurant_ordering_links (business_id, provider, mode) WHERE status = 'active'`,
    );

    await queryRunner.query(`
      CREATE TABLE restaurant_order_referrals (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id uuid        NOT NULL,
        link_id     uuid        NOT NULL REFERENCES restaurant_ordering_links (id),
        provider    text        NOT NULL,
        mode        text        NOT NULL,
        surface     text        NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT restaurant_order_referrals_mode_check CHECK (mode IN (${list(ORDERING_MODES)})),
        CONSTRAINT restaurant_order_referrals_surface_check
          CHECK (surface IN (${list(ORDER_REFERRAL_SURFACES)}))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX restaurant_order_referrals_business_idx
         ON restaurant_order_referrals (business_id, created_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE restaurant_orders (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id       uuid        NOT NULL,
        provider          text        NOT NULL,
        provider_order_id text        NOT NULL,
        referral_id       uuid        NOT NULL REFERENCES restaurant_order_referrals (id),
        mode              text        NOT NULL,
        surface           text        NOT NULL,
        subtotal_minor    bigint      NOT NULL,
        currency          char(3)     NOT NULL,
        commission_minor  bigint      NOT NULL,
        fee_schedule_id   uuid,
        transaction_id    uuid        NOT NULL,
        status            text        NOT NULL DEFAULT 'completed',
        completed_at      timestamptz NOT NULL,
        cancelled_at      timestamptz,
        created_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT restaurant_orders_status_check CHECK (status IN (${list(ORDER_EVENT_STATUSES)})),
        CONSTRAINT restaurant_orders_mode_check CHECK (mode IN (${list(ORDERING_MODES)})),
        CONSTRAINT restaurant_orders_amounts_check
          CHECK (subtotal_minor >= 0 AND commission_minor >= 0 AND commission_minor <= subtotal_minor),
        CONSTRAINT restaurant_orders_cancelled_check
          CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX restaurant_orders_provider_key
         ON restaurant_orders (provider, provider_order_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX restaurant_orders_business_idx ON restaurant_orders (business_id, completed_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS restaurant_orders`);
    await queryRunner.query(`DROP TABLE IF EXISTS restaurant_order_referrals`);
    await queryRunner.query(`DROP TABLE IF EXISTS restaurant_ordering_links`);
    await queryRunner.query(`DROP TABLE IF EXISTS restaurant_menu_imports`);
    await queryRunner.query(`DROP TABLE IF EXISTS restaurant_menu_items`);
    await queryRunner.query(`DROP TABLE IF EXISTS restaurant_menu_sections`);
    await queryRunner.query(`DROP TABLE IF EXISTS restaurant_menus`);
  }
}
