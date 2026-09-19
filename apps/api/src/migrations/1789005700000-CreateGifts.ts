/**
 * "Gift this" (P76 · `HOME-5`, `COL-2`; PDD §5.2 `gifts(id, product_id,
 * sender_id, recipient_user_id NULL, recipient_email, recipient_phone, status,
 * redeem_code_hash, expires_at, transaction_id)`, §13 "Gifts"; ADR-084).
 *
 * Two tables, both `modules/commerce`'s:
 *
 * - **`gifts`** — PDD §5.2's columns as built, plus what the rules need:
 *   - the recipient is a **kind** and its columns: an account (`user`, or
 *     `wishlist`, which also names the list and the item) or a sealed address
 *     or number (`*_encrypted` through `CONTACT_VAULT` plus its blind index —
 *     PDD's `recipient_email`/`recipient_phone`, never plaintext). A CHECK per
 *     kind keeps the other kinds' columns empty; the pairs are all-or-nothing
 *     so `AUTH-6` erasure can clear a contact without leaving half of it.
 *   - the **terms that were sold** — product and business name, price, gift
 *     fee and commission, currency and region — fixed at purchase, so a
 *     `fee_schedule` edit or a renamed product does not change a gift already
 *     bought (the `transactions` rule).
 *   - `redeem_code_hash` is SHA-256 of the code, **unique**, so a code
 *     identifies one gift; the code itself is never stored.
 *   - `status` and `payout_status` are two machines (`@jeiger/contracts`
 *     `GIFT_TRANSITIONS`): an active gift must hold a code, an expiry and its
 *     paid transaction; a payout exists only for a redeemed gift.
 *   - `sender_id` and `recipient_user_id` have no foreign key and may be
 *     detached by erasure: a gift is part of a financial record.
 * - **`gift_transitions`** — every status change, **append-only**: a row
 *   trigger refuses DELETE and every UPDATE but detaching `actor_id` (erasure),
 *   a statement trigger refuses TRUNCATE (the `wallet_ledger` precedent).
 */

import {
  GIFT_PAYOUT_STATUSES,
  GIFT_RECIPIENT_KINDS,
  GIFT_STATUSES,
  GIFT_TRANSITION_ACTORS,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateGifts1789005700000 implements MigrationInterface {
  name = 'CreateGifts1789005700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE gifts (
        id                        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        product_id                uuid        NOT NULL,
        business_id               uuid        NOT NULL,
        product_name              text        NOT NULL,
        business_name             text        NOT NULL,
        sender_id                 uuid,
        recipient_kind            text        NOT NULL,
        recipient_user_id         uuid,
        recipient_email_encrypted bytea,
        recipient_email_index     text,
        recipient_phone_encrypted bytea,
        recipient_phone_index     text,
        collection_id             uuid,
        collection_item_id        uuid,
        currency                  char(3)     NOT NULL,
        region                    char(2),
        price_amount              bigint      NOT NULL,
        gift_fee_amount           bigint      NOT NULL DEFAULT 0,
        commission_amount         bigint      NOT NULL DEFAULT 0,
        -- The fee_schedule row the commission came from, cited on the payout row.
        commission_fee_schedule_id uuid       REFERENCES fee_schedule (id) ON DELETE SET NULL,
        breakage_amount           bigint      NOT NULL DEFAULT 0,
        status                    text        NOT NULL DEFAULT 'pending',
        payout_status             text        NOT NULL DEFAULT 'none',
        redeem_code_hash          text,
        code_issued_at            timestamptz,
        expires_at                timestamptz,
        transaction_id            uuid        UNIQUE REFERENCES transactions (id) ON DELETE RESTRICT,
        payout_transaction_id     uuid        UNIQUE REFERENCES transactions (id) ON DELETE RESTRICT,
        refund_transaction_id     uuid        UNIQUE REFERENCES transactions (id) ON DELETE RESTRICT,
        activated_at              timestamptz,
        redeemed_at               timestamptz,
        redeemed_by               uuid,
        closed_at                 timestamptz,
        created_at                timestamptz NOT NULL DEFAULT now(),
        updated_at                timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT gifts_status_check CHECK (status IN (${list(GIFT_STATUSES)})),
        CONSTRAINT gifts_payout_status_check CHECK (payout_status IN (${list(GIFT_PAYOUT_STATUSES)})),
        CONSTRAINT gifts_recipient_kind_check CHECK (recipient_kind IN (${list(GIFT_RECIPIENT_KINDS)})),
        CONSTRAINT gifts_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT gifts_region_check CHECK (region IS NULL OR region ~ '^[A-Z]{2}$'),
        CONSTRAINT gifts_amounts_check CHECK (
          price_amount >= 0 AND gift_fee_amount >= 0 AND breakage_amount >= 0
          AND commission_amount >= 0 AND commission_amount <= price_amount
        ),
        -- Each pair is whole or empty, so erasure can clear it and nothing else can half-write it.
        CONSTRAINT gifts_email_pair_check
          CHECK ((recipient_email_encrypted IS NULL) = (recipient_email_index IS NULL)),
        CONSTRAINT gifts_phone_pair_check
          CHECK ((recipient_phone_encrypted IS NULL) = (recipient_phone_index IS NULL)),
        -- A kind's columns, and no other kind's.
        CONSTRAINT gifts_recipient_columns_check CHECK (
          CASE recipient_kind
            WHEN 'user' THEN recipient_email_index IS NULL AND recipient_phone_index IS NULL
                         AND collection_id IS NULL AND collection_item_id IS NULL
            WHEN 'wishlist' THEN recipient_email_index IS NULL AND recipient_phone_index IS NULL
                         AND collection_id IS NOT NULL AND collection_item_id IS NOT NULL
            WHEN 'email' THEN recipient_user_id IS NULL AND recipient_phone_index IS NULL
                         AND collection_id IS NULL
            WHEN 'phone' THEN recipient_user_id IS NULL AND recipient_email_index IS NULL
                         AND collection_id IS NULL
          END
        ),
        CONSTRAINT gifts_not_to_self_check
          CHECK (sender_id IS NULL OR recipient_user_id IS NULL OR sender_id <> recipient_user_id),
        CONSTRAINT gifts_active_check CHECK (
          status <> 'active'
          OR (redeem_code_hash IS NOT NULL AND expires_at IS NOT NULL AND transaction_id IS NOT NULL)
        ),
        CONSTRAINT gifts_redeemed_check CHECK (status <> 'redeemed' OR redeemed_at IS NOT NULL),
        CONSTRAINT gifts_payout_check CHECK (payout_status = 'none' OR status = 'redeemed'),
        CONSTRAINT gifts_breakage_check CHECK (breakage_amount = 0 OR status = 'expired')
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX gifts_redeem_code_unique ON gifts (redeem_code_hash)
         WHERE redeem_code_hash IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX gifts_sender_idx ON gifts (sender_id, created_at DESC) WHERE sender_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX gifts_recipient_idx ON gifts (recipient_user_id, created_at DESC)
         WHERE recipient_user_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX gifts_business_idx ON gifts (business_id, created_at DESC)`,
    );
    /** The breakage sweep: active gifts by expiry. */
    await queryRunner.query(
      `CREATE INDEX gifts_expiry_idx ON gifts (expires_at) WHERE status = 'active'`,
    );

    await queryRunner.query(`
      CREATE TABLE gift_transitions (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        gift_id     uuid        NOT NULL REFERENCES gifts (id) ON DELETE RESTRICT,
        from_status text,
        to_status   text        NOT NULL,
        actor_type  text        NOT NULL,
        actor_id    uuid,
        reason      text        NOT NULL,
        at          timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT gift_transitions_to_check CHECK (to_status IN (${list(GIFT_STATUSES)})),
        CONSTRAINT gift_transitions_from_check
          CHECK (from_status IS NULL OR from_status IN (${list(GIFT_STATUSES)})),
        CONSTRAINT gift_transitions_actor_check CHECK (actor_type IN (${list(GIFT_TRANSITION_ACTORS)})),
        CONSTRAINT gift_transitions_reason_check CHECK (length(reason) BETWEEN 1 AND 200)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX gift_transitions_gift_idx ON gift_transitions (gift_id, at)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION gift_transitions_append_only() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE'
           AND NEW.actor_id IS NULL
           AND NEW.id          IS NOT DISTINCT FROM OLD.id
           AND NEW.gift_id     IS NOT DISTINCT FROM OLD.gift_id
           AND NEW.from_status IS NOT DISTINCT FROM OLD.from_status
           AND NEW.to_status   IS NOT DISTINCT FROM OLD.to_status
           AND NEW.actor_type  IS NOT DISTINCT FROM OLD.actor_type
           AND NEW.reason      IS NOT DISTINCT FROM OLD.reason
           AND NEW.at          IS NOT DISTINCT FROM OLD.at THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION
          'gift_transitions is append-only; % is not permitted (only detaching actor_id for AUTH-6 erasure is)', TG_OP
          USING ERRCODE = '0A000';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER gift_transitions_no_mutation
        BEFORE UPDATE OR DELETE ON gift_transitions
        FOR EACH ROW EXECUTE FUNCTION gift_transitions_append_only()
    `);
    await queryRunner.query(`
      CREATE TRIGGER gift_transitions_no_truncate
        BEFORE TRUNCATE ON gift_transitions
        FOR EACH STATEMENT EXECUTE FUNCTION gift_transitions_append_only()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE gift_transitions`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS gift_transitions_append_only()`);
    await queryRunner.query(`DROP TABLE gifts`);
  }
}
