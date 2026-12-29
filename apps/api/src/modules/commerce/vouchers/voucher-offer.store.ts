/**
 * `voucher_offers` (TASK-338 · `PAY-4`). Raw SQL over the one table; the
 * vouchers themselves and their redemptions are `voucher.store.ts`'s.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { VoucherKind, VoucherOfferStatus, VoucherOfferWrite } from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

export interface VoucherOfferRow {
  readonly id: string;
  readonly businessId: string;
  readonly kind: VoucherKind;
  readonly title: string;
  readonly finePrint: string;
  /** `bigint` columns arrive as strings. */
  readonly paidMinor: string;
  readonly faceMinor: string;
  readonly currency: string;
  readonly promoEndsAt: Date | null;
  readonly quantityCap: number | null;
  readonly soldCount: number;
  readonly status: VoucherOfferStatus;
  readonly reviewNote: string | null;
  readonly updatedAt: Date;
}

const COLUMNS = `
  id, business_id AS "businessId", kind, title, fine_print AS "finePrint",
  paid_minor AS "paidMinor", face_minor AS "faceMinor", currency,
  promo_ends_at AS "promoEndsAt", quantity_cap AS "quantityCap", sold_count AS "soldCount",
  status, review_note AS "reviewNote", updated_at AS "updatedAt"`;

@Injectable()
export class VoucherOfferStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  listForBusiness(businessId: string): Promise<VoucherOfferRow[]> {
    return this.dataSource.query(
      `SELECT ${COLUMNS} FROM voucher_offers WHERE business_id = $1 ORDER BY created_at DESC, id`,
      [businessId],
    );
  }

  /** The review queue, oldest first, or every offer in another status newest first. */
  listByStatus(status: VoucherOfferStatus, limit: number): Promise<VoucherOfferRow[]> {
    return this.dataSource.query(
      `SELECT ${COLUMNS} FROM voucher_offers WHERE status = $1
        ORDER BY CASE WHEN $1 = 'in_review' THEN updated_at END ASC, updated_at DESC, id
        LIMIT $2`,
      [status, limit],
    );
  }

  async find(offerId: string): Promise<VoucherOfferRow | null> {
    const rows = (await this.dataSource.query(
      `SELECT ${COLUMNS} FROM voucher_offers WHERE id = $1`,
      [offerId],
    )) as VoucherOfferRow[];
    return rows[0] ?? null;
  }

  async findForUpdate(manager: EntityManager, offerId: string): Promise<VoucherOfferRow | null> {
    const rows = (await manager.query(
      `SELECT ${COLUMNS} FROM voucher_offers WHERE id = $1 FOR UPDATE`,
      [offerId],
    )) as VoucherOfferRow[];
    return rows[0] ?? null;
  }

  async insert(
    businessId: string,
    write: VoucherOfferWrite,
    actorId: string,
  ): Promise<VoucherOfferRow> {
    const rows = (await this.dataSource.query(
      `INSERT INTO voucher_offers
         (business_id, kind, title, fine_print, paid_minor, face_minor, currency,
          promo_ends_at, quantity_cap, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING ${COLUMNS}`,
      [
        businessId,
        write.kind,
        write.title,
        write.finePrint,
        write.paidMinor,
        write.faceMinor,
        write.currency,
        write.promoEndsAt,
        write.quantityCap,
        actorId,
      ],
    )) as VoucherOfferRow[];
    return rows[0] as VoucherOfferRow;
  }

  /** Rewrite the terms. An `UPDATE` in a CTE: a bare `UPDATE … RETURNING` answers `[rows, count]`. */
  async rewrite(manager: EntityManager, offerId: string, write: VoucherOfferWrite): Promise<void> {
    await manager.query(
      `UPDATE voucher_offers
          SET kind = $2, title = $3, fine_print = $4, paid_minor = $5, face_minor = $6,
              currency = $7, promo_ends_at = $8, quantity_cap = $9, updated_at = now()
        WHERE id = $1`,
      [
        offerId,
        write.kind,
        write.title,
        write.finePrint,
        write.paidMinor,
        write.faceMinor,
        write.currency,
        write.promoEndsAt,
        write.quantityCap,
      ],
    );
  }

  async setStatus(
    manager: EntityManager,
    offerId: string,
    status: VoucherOfferStatus,
    review?: { readonly note: string | null; readonly reviewerId: string },
  ): Promise<void> {
    await manager.query(
      `UPDATE voucher_offers
          SET status = $2,
              review_note = CASE WHEN $3::boolean THEN $4 ELSE review_note END,
              reviewed_by = CASE WHEN $3::boolean THEN $5::uuid ELSE reviewed_by END,
              reviewed_at = CASE WHEN $3::boolean THEN now() ELSE reviewed_at END,
              updated_at = now()
        WHERE id = $1`,
      [offerId, status, review !== undefined, review?.note ?? null, review?.reviewerId ?? null],
    );
  }
}
