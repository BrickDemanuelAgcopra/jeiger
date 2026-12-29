/**
 * `vouchers` and `voucher_redemptions` (TASK-338 · `PAY-4`). Raw SQL; every
 * change to a voucher's amounts happens under its row lock, and the table's
 * CHECKs are the last word on what the amounts may be.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { VoucherKind, VoucherStatus } from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

import type { VoucherOfferRow } from './voucher-offer.store.js';

export interface VoucherRow {
  readonly id: string;
  readonly offerId: string;
  readonly businessId: string;
  readonly buyerUserId: string | null;
  readonly kind: VoucherKind;
  readonly title: string;
  readonly finePrint: string;
  /** `bigint` columns arrive as strings. */
  readonly paidMinor: string;
  readonly faceMinor: string;
  readonly currency: string;
  readonly promoEndsAt: Date | null;
  readonly feeMinor: string;
  readonly feeScheduleId: string | null;
  readonly redeemedMinor: string;
  readonly feeTakenMinor: string;
  readonly refundedMinor: string;
  readonly status: VoucherStatus;
  readonly transactionId: string | null;
  readonly refundTransactionId: string | null;
  readonly region: string | null;
  readonly createdAt: Date;
}

const COLUMNS = `
  id, offer_id AS "offerId", business_id AS "businessId", buyer_user_id AS "buyerUserId",
  kind, title, fine_print AS "finePrint", paid_minor AS "paidMinor", face_minor AS "faceMinor",
  currency, promo_ends_at AS "promoEndsAt", fee_minor AS "feeMinor",
  fee_schedule_id AS "feeScheduleId", redeemed_minor AS "redeemedMinor",
  fee_taken_minor AS "feeTakenMinor", refunded_minor AS "refundedMinor", status,
  transaction_id AS "transactionId", refund_transaction_id AS "refundTransactionId", region,
  created_at AS "createdAt"`;

export interface RedemptionRow {
  readonly id: string;
  readonly voucherId: string;
  readonly fromPaidMinor: string;
  readonly feeMinor: string;
  readonly payoutTransactionId: string | null;
}

@Injectable()
export class VoucherStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* ----------------------------------------------------------------- sale */

  /** Offers a visitor may buy from this business now. The cap and the end date are judged by the caller. */
  onSale(businessId: string): Promise<VoucherOfferRow[]> {
    return this.dataSource.query(
      `SELECT id, business_id AS "businessId", kind, title, fine_print AS "finePrint",
              paid_minor AS "paidMinor", face_minor AS "faceMinor", currency,
              promo_ends_at AS "promoEndsAt", quantity_cap AS "quantityCap",
              sold_count AS "soldCount", status, review_note AS "reviewNote",
              updated_at AS "updatedAt"
         FROM voucher_offers
        WHERE business_id = $1 AND status = 'approved'
        ORDER BY created_at, id`,
      [businessId],
    );
  }

  /** Count one sale against the offer. The caller holds the offer's row lock. */
  async countSale(manager: EntityManager, offerId: string, delta: 1 | -1): Promise<void> {
    await manager.query(
      `UPDATE voucher_offers SET sold_count = GREATEST(sold_count + $2, 0), updated_at = now()
        WHERE id = $1`,
      [offerId, delta],
    );
  }

  /** A pending voucher with the offer's terms copied onto it. */
  async insertPending(
    manager: EntityManager,
    offer: VoucherOfferRow,
    input: {
      readonly buyerUserId: string;
      readonly feeMinor: number;
      readonly feeScheduleId: string | null;
      readonly region: string | null;
    },
  ): Promise<string> {
    const rows = (await manager.query(
      `INSERT INTO vouchers
         (offer_id, business_id, buyer_user_id, kind, title, fine_print, paid_minor, face_minor,
          currency, promo_ends_at, fee_minor, fee_schedule_id, region)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING id`,
      [
        offer.id,
        offer.businessId,
        input.buyerUserId,
        offer.kind,
        offer.title,
        offer.finePrint,
        offer.paidMinor,
        offer.faceMinor,
        offer.currency,
        offer.promoEndsAt,
        input.feeMinor,
        input.feeScheduleId,
        input.region,
      ],
    )) as { id: string }[];
    return (rows[0] as { id: string }).id;
  }

  async attachTransaction(voucherId: string, transactionId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE vouchers SET transaction_id = $2, updated_at = now() WHERE id = $1`,
      [voucherId, transactionId],
    );
  }

  /* ---------------------------------------------------------------- reads */

  async find(voucherId: string): Promise<VoucherRow | null> {
    const rows = (await this.dataSource.query(`SELECT ${COLUMNS} FROM vouchers WHERE id = $1`, [
      voucherId,
    ])) as VoucherRow[];
    return rows[0] ?? null;
  }

  async findForUpdate(manager: EntityManager, voucherId: string): Promise<VoucherRow | null> {
    const rows = (await manager.query(`SELECT ${COLUMNS} FROM vouchers WHERE id = $1 FOR UPDATE`, [
      voucherId,
    ])) as VoucherRow[];
    return rows[0] ?? null;
  }

  /** By the hash of its code, at one business: another business's code finds nothing. */
  async findByCode(
    manager: EntityManager | null,
    businessId: string,
    codeHash: string,
  ): Promise<VoucherRow | null> {
    const rows = (await (manager ?? this.dataSource).query(
      `SELECT ${COLUMNS} FROM vouchers
        WHERE redeem_code_hash = $2 AND business_id = $1${manager === null ? '' : ' FOR UPDATE'}`,
      [businessId, codeHash],
    )) as VoucherRow[];
    return rows[0] ?? null;
  }

  listForBuyer(buyerUserId: string): Promise<VoucherRow[]> {
    return this.dataSource.query(
      `SELECT ${COLUMNS} FROM vouchers
        WHERE buyer_user_id = $1 AND status <> 'cancelled'
        ORDER BY created_at DESC, id
        LIMIT 200`,
      [buyerUserId],
    );
  }

  /* -------------------------------------------------------------- changes */

  async setStatus(manager: EntityManager, voucherId: string, status: VoucherStatus): Promise<void> {
    await manager.query(
      `UPDATE vouchers
          SET status = $2,
              activated_at = CASE WHEN $2 = 'active' THEN COALESCE(activated_at, now())
                                  ELSE activated_at END,
              updated_at = now()
        WHERE id = $1`,
      [voucherId, status],
    );
  }

  /** A new code replaces the old one, which stops working. */
  async setCodeHash(manager: EntityManager, voucherId: string, codeHash: string): Promise<void> {
    await manager.query(
      `UPDATE vouchers SET redeem_code_hash = $2, updated_at = now() WHERE id = $1`,
      [voucherId, codeHash],
    );
  }

  async applyRedemption(
    manager: EntityManager,
    voucher: VoucherRow,
    split: {
      readonly fromPaidMinor: number;
      readonly fromPromoMinor: number;
      readonly feeMinor: number;
      readonly payoutMinor: number;
      readonly exhausts: boolean;
    },
    staffId: string,
  ): Promise<string> {
    const amount = split.fromPaidMinor + split.fromPromoMinor;
    await manager.query(
      `UPDATE vouchers
          SET redeemed_minor = redeemed_minor + $2,
              fee_taken_minor = fee_taken_minor + $3,
              status = CASE WHEN $4::boolean THEN 'redeemed' ELSE status END,
              -- Spent: the code has nothing left to open.
              redeem_code_hash = CASE WHEN $4::boolean THEN NULL ELSE redeem_code_hash END,
              updated_at = now()
        WHERE id = $1`,
      [voucher.id, amount, split.feeMinor, split.exhausts],
    );
    const rows = (await manager.query(
      `INSERT INTO voucher_redemptions
         (voucher_id, amount_minor, from_paid_minor, from_promo_minor, fee_minor, payout_minor,
          paid_out, redeemed_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        voucher.id,
        amount,
        split.fromPaidMinor,
        split.fromPromoMinor,
        split.feeMinor,
        split.payoutMinor,
        // Nothing of the buyer's money in it: nothing to transfer.
        split.fromPaidMinor === 0,
        staffId,
      ],
    )) as { id: string }[];
    return (rows[0] as { id: string }).id;
  }

  async markPayout(
    redemptionId: string,
    payoutTransactionId: string | null,
    paid: boolean,
  ): Promise<void> {
    await this.dataSource.query(
      `UPDATE voucher_redemptions
          SET payout_transaction_id = COALESCE($2, payout_transaction_id), paid_out = $3
        WHERE id = $1`,
      [redemptionId, payoutTransactionId, paid],
    );
  }

  /** Redemptions whose transfer has not gone out, oldest first, for a retry. */
  unpaidRedemptions(voucherId: string): Promise<RedemptionRow[]> {
    return this.dataSource.query(
      `SELECT id, voucher_id AS "voucherId", from_paid_minor AS "fromPaidMinor",
              fee_minor AS "feeMinor", payout_transaction_id AS "payoutTransactionId"
         FROM voucher_redemptions
        WHERE voucher_id = $1 AND NOT paid_out
        ORDER BY created_at, id`,
      [voucherId],
    );
  }

  async applyRefund(manager: EntityManager, voucherId: string, amount: number): Promise<void> {
    await manager.query(
      `UPDATE vouchers
          SET refunded_minor = refunded_minor + $2, status = 'refunded',
              redeem_code_hash = NULL, updated_at = now()
        WHERE id = $1`,
      [voucherId, amount],
    );
  }

  async setRefundTransaction(voucherId: string, refundTransactionId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE vouchers SET refund_transaction_id = $2, updated_at = now() WHERE id = $1`,
      [voucherId, refundTransactionId],
    );
  }

  /* ---------------------------------------------------------- data rights */

  /** Erasure: the voucher and its money records stay; the buyer's name leaves them. */
  async detachBuyer(userId: string): Promise<number> {
    const rows = (await this.dataSource.query(
      `WITH detached AS (
         UPDATE vouchers SET buyer_user_id = NULL, redeem_code_hash = NULL, updated_at = now()
          WHERE buyer_user_id = $1
         RETURNING id
       )
       SELECT count(*)::int AS n FROM detached`,
      [userId],
    )) as { n: number }[];
    return rows[0]?.n ?? 0;
  }
}
