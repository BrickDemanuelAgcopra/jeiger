/**
 * Merchant vouchers: deals and gift certificates (TASK-338 · `PAY-4`, PRD §12 q1517).
 *
 * - **`voucher_offers`** — what a business puts on sale, reviewed by the
 *   platform before anybody can buy it.
 * - **`vouchers`** — one bought voucher. Its terms (price, worth, the end of
 *   its promotional value, the fee and the fee row cited, the words) are
 *   **copied from the offer at purchase**, so a later edit cannot move a
 *   bargain already struck. `redeemed_minor`, `fee_taken_minor` and
 *   `refunded_minor` only ever grow, and the CHECKs hold them inside the
 *   voucher's worth.
 * - **`voucher_redemptions`** — append-only: each part redeemed, how it split
 *   into paid and promotional value, the fee and the merchant's payout.
 *
 * No foreign key onto `transactions`, `businesses` or `users`: the ledger is
 * reset per test by many suites, and a person is erased by nulling the buyer.
 */

import { VOUCHER_KINDS, VOUCHER_OFFER_STATUSES, VOUCHER_STATUSES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class Vouchers1789019910000 implements MigrationInterface {
  name = 'Vouchers1789019910000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE voucher_offers (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id   uuid NOT NULL,
        kind          text NOT NULL,
        title         text NOT NULL,
        fine_print    text NOT NULL DEFAULT '',
        paid_minor    bigint NOT NULL,
        face_minor    bigint NOT NULL,
        currency      char(3) NOT NULL,
        promo_ends_at timestamptz,
        quantity_cap  integer,
        sold_count    integer NOT NULL DEFAULT 0,
        status        text NOT NULL DEFAULT 'draft',
        review_note   text,
        reviewed_by   uuid,
        reviewed_at   timestamptz,
        created_by    uuid,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT voucher_offers_kind_check CHECK (kind IN (${list(VOUCHER_KINDS)})),
        CONSTRAINT voucher_offers_status_check CHECK (status IN (${list(VOUCHER_OFFER_STATUSES)})),
        CONSTRAINT voucher_offers_amounts_check CHECK (paid_minor > 0 AND face_minor >= paid_minor),
        CONSTRAINT voucher_offers_sold_check
          CHECK (sold_count >= 0 AND (quantity_cap IS NULL OR quantity_cap > 0))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX voucher_offers_business_idx ON voucher_offers (business_id, status)`,
    );
    await queryRunner.query(
      `CREATE INDEX voucher_offers_review_idx ON voucher_offers (updated_at) WHERE status = 'in_review'`,
    );

    await queryRunner.query(`
      CREATE TABLE vouchers (
        id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        offer_id         uuid NOT NULL REFERENCES voucher_offers (id),
        business_id      uuid NOT NULL,
        buyer_user_id    uuid,
        kind             text NOT NULL,
        title            text NOT NULL,
        fine_print       text NOT NULL DEFAULT '',
        paid_minor       bigint NOT NULL,
        face_minor       bigint NOT NULL,
        currency         char(3) NOT NULL,
        promo_ends_at    timestamptz,
        fee_minor        bigint NOT NULL,
        fee_schedule_id  uuid,
        redeemed_minor   bigint NOT NULL DEFAULT 0,
        fee_taken_minor  bigint NOT NULL DEFAULT 0,
        refunded_minor   bigint NOT NULL DEFAULT 0,
        status           text NOT NULL DEFAULT 'pending',
        redeem_code_hash text,
        transaction_id   uuid,
        region           text,
        refund_transaction_id uuid,
        created_at       timestamptz NOT NULL DEFAULT now(),
        activated_at     timestamptz,
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT vouchers_kind_check CHECK (kind IN (${list(VOUCHER_KINDS)})),
        CONSTRAINT vouchers_status_check CHECK (status IN (${list(VOUCHER_STATUSES)})),
        CONSTRAINT vouchers_amounts_check CHECK (paid_minor > 0 AND face_minor >= paid_minor),
        CONSTRAINT vouchers_fee_check CHECK (fee_minor >= 0 AND fee_minor <= paid_minor),
        CONSTRAINT vouchers_redeemed_check
          CHECK (redeemed_minor >= 0 AND redeemed_minor <= face_minor),
        CONSTRAINT vouchers_fee_taken_check
          CHECK (fee_taken_minor >= 0 AND fee_taken_minor <= fee_minor),
        -- Money given back and paid value redeemed never exceed what was paid.
        CONSTRAINT vouchers_refunded_check
          CHECK (refunded_minor >= 0
             AND refunded_minor + LEAST(redeemed_minor, paid_minor) <= paid_minor)
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX vouchers_code_idx ON vouchers (redeem_code_hash)
        WHERE redeem_code_hash IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX vouchers_transaction_idx ON vouchers (transaction_id)
        WHERE transaction_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX vouchers_buyer_idx ON vouchers (buyer_user_id, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX vouchers_business_idx ON vouchers (business_id, created_at)`,
    );

    await queryRunner.query(`
      CREATE TABLE voucher_redemptions (
        id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        voucher_id            uuid NOT NULL REFERENCES vouchers (id),
        amount_minor          bigint NOT NULL,
        from_paid_minor       bigint NOT NULL,
        from_promo_minor      bigint NOT NULL,
        fee_minor             bigint NOT NULL,
        payout_minor          bigint NOT NULL,
        payout_transaction_id uuid,
        paid_out              boolean NOT NULL DEFAULT false,
        redeemed_by           uuid,
        created_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT voucher_redemptions_split_check
          CHECK (amount_minor > 0
             AND from_paid_minor >= 0 AND from_promo_minor >= 0
             AND from_paid_minor + from_promo_minor = amount_minor),
        CONSTRAINT voucher_redemptions_payout_check
          CHECK (fee_minor >= 0 AND payout_minor >= 0 AND fee_minor + payout_minor = from_paid_minor)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX voucher_redemptions_voucher_idx ON voucher_redemptions (voucher_id, created_at)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE voucher_redemptions`);
    await queryRunner.query(`DROP TABLE vouchers`);
    await queryRunner.query(`DROP TABLE voucher_offers`);
  }
}
