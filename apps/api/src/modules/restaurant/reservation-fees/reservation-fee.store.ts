/**
 * `reservation_fee_charges` — a venue's decisions about the fees its policy
 * fixed (TASK-330 · `RST-8`) — and `reservation_fee_refunds`, each time one of
 * those charges was asked to be given back. Raw SQL over the two tables: the
 * rows are read as the wire needs them and written in a few small statements.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  ReservationFeeDecisionKind,
  ReservationFeeRefundStatus,
  ReservationFeeStatus,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

export interface ReservationFeeChargeRow {
  readonly id: string;
  readonly reservationId: string;
  readonly businessId: string;
  readonly decidedBy: string;
  readonly decision: ReservationFeeDecisionKind;
  readonly status: ReservationFeeStatus;
  readonly amountMinor: number;
  readonly platformFeeMinor: number;
  readonly feeScheduleId: string | null;
  readonly currency: string;
  readonly reason: string;
  readonly transactionId: string | null;
  readonly payoutTransactionId: string | null;
  readonly paidOutAt: Date | null;
  readonly failureCode: string | null;
  readonly createdAt: Date;
}

const COLUMNS = `
  id,
  reservation_id        AS "reservationId",
  business_id           AS "businessId",
  decided_by            AS "decidedBy",
  decision,
  status,
  amount_minor          AS "amountMinor",
  platform_fee_minor    AS "platformFeeMinor",
  fee_schedule_id       AS "feeScheduleId",
  currency,
  reason,
  transaction_id        AS "transactionId",
  payout_transaction_id AS "payoutTransactionId",
  paid_out_at           AS "paidOutAt",
  failure_code          AS "failureCode",
  created_at            AS "createdAt"`;

export interface NewReservationFeeCharge {
  readonly reservationId: string;
  readonly businessId: string;
  readonly decidedBy: string;
  readonly decision: ReservationFeeDecisionKind;
  readonly status: ReservationFeeStatus;
  readonly amountMinor: number;
  readonly platformFeeMinor: number;
  readonly feeScheduleId: string | null;
  readonly currency: string;
  readonly reason: string;
}

export interface ReservationFeeRefundRow {
  readonly id: string;
  /** The `reservation_fee_charges` row this gives back. */
  readonly chargeId: string;
  readonly reservationId: string;
  readonly businessId: string;
  readonly refundedBy: string;
  readonly status: ReservationFeeRefundStatus;
  readonly amountMinor: number;
  readonly currency: string;
  readonly reason: string;
  readonly refundTransactionId: string | null;
  readonly failureCode: string | null;
  readonly createdAt: Date;
}

const REFUND_COLUMNS = `
  id,
  charge_id             AS "chargeId",
  reservation_id        AS "reservationId",
  business_id           AS "businessId",
  refunded_by           AS "refundedBy",
  status,
  amount_minor          AS "amountMinor",
  currency,
  reason,
  refund_transaction_id AS "refundTransactionId",
  failure_code          AS "failureCode",
  created_at            AS "createdAt"`;

export interface NewReservationFeeRefund {
  readonly chargeId: string;
  readonly reservationId: string;
  readonly businessId: string;
  readonly refundedBy: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly reason: string;
}

@Injectable()
export class ReservationFeeStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Every decision about one reservation, newest first. */
  listFor(reservationId: string, manager?: EntityManager): Promise<ReservationFeeChargeRow[]> {
    return (manager ?? this.dataSource.manager).query(
      `SELECT ${COLUMNS} FROM reservation_fee_charges
        WHERE reservation_id = $1 ORDER BY created_at DESC, id`,
      [reservationId],
    );
  }

  /** Written under the reservation's row lock; the unique index is the last word. */
  async insert(
    input: NewReservationFeeCharge,
    manager: EntityManager,
  ): Promise<ReservationFeeChargeRow> {
    const rows = (await manager.query(
      `INSERT INTO reservation_fee_charges
         (reservation_id, business_id, decided_by, decision, status, amount_minor,
          platform_fee_minor, fee_schedule_id, currency, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING ${COLUMNS}`,
      [
        input.reservationId,
        input.businessId,
        input.decidedBy,
        input.decision,
        input.status,
        input.amountMinor,
        input.platformFeeMinor,
        input.feeScheduleId,
        input.currency,
        input.reason,
      ],
    )) as ReservationFeeChargeRow[];
    return rows[0] as ReservationFeeChargeRow;
  }

  /**
   * What the provider answered. A CTE, because a bare `UPDATE … RETURNING`
   * through TypeORM answers `[rows, count]`.
   */
  async settle(
    id: string,
    patch: {
      readonly status: ReservationFeeStatus;
      readonly transactionId: string | null;
      readonly failureCode: string | null;
    },
  ): Promise<ReservationFeeChargeRow | null> {
    const rows = (await this.dataSource.query(
      `WITH moved AS (
         UPDATE reservation_fee_charges
            SET status = $2,
                transaction_id = COALESCE($3, transaction_id),
                failure_code = $4,
                updated_at = now()
          WHERE id = $1
         RETURNING ${COLUMNS}
       )
       SELECT * FROM moved`,
      [id, patch.status, patch.transactionId, patch.failureCode],
    )) as ReservationFeeChargeRow[];
    return rows[0] ?? null;
  }

  /** The venue's share: the payout's ledger row, and when the transfer was made. */
  async recordPayout(id: string, payoutTransactionId: string | null, paid: boolean): Promise<void> {
    await this.dataSource.query(
      `UPDATE reservation_fee_charges
          SET payout_transaction_id = COALESCE($2, payout_transaction_id),
              paid_out_at = CASE WHEN $3::boolean THEN COALESCE(paid_out_at, now()) ELSE paid_out_at END,
              updated_at = now()
        WHERE id = $1`,
      [id, payoutTransactionId, paid],
    );
  }

  /* -------------------------------------------------------------- refunds */

  /** Every refund asked for one reservation's fee, newest first. */
  listRefundsFor(
    reservationId: string,
    manager?: EntityManager,
  ): Promise<ReservationFeeRefundRow[]> {
    return (manager ?? this.dataSource.manager).query(
      `SELECT ${REFUND_COLUMNS} FROM reservation_fee_refunds
        WHERE reservation_id = $1 ORDER BY created_at DESC, id`,
      [reservationId],
    );
  }

  /**
   * Written `pending` under the reservation's row lock, before any money moves;
   * the unique index (one standing refund per charge) is the last word.
   */
  async insertRefund(
    input: NewReservationFeeRefund,
    manager: EntityManager,
  ): Promise<ReservationFeeRefundRow> {
    const rows = (await manager.query(
      `INSERT INTO reservation_fee_refunds
         (charge_id, reservation_id, business_id, refunded_by, status, amount_minor,
          currency, reason)
       VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7)
       RETURNING ${REFUND_COLUMNS}`,
      [
        input.chargeId,
        input.reservationId,
        input.businessId,
        input.refundedBy,
        input.amountMinor,
        input.currency,
        input.reason,
      ],
    )) as ReservationFeeRefundRow[];
    return rows[0] as ReservationFeeRefundRow;
  }

  /**
   * What the provider answered. Only a `pending` refund moves, so a late answer
   * never undoes one already recorded; `null` when it had moved. A CTE, for the
   * reason `settle` is one.
   */
  async settleRefund(
    id: string,
    patch: {
      readonly status: ReservationFeeRefundStatus;
      readonly refundTransactionId: string | null;
      readonly failureCode: string | null;
    },
  ): Promise<ReservationFeeRefundRow | null> {
    const rows = (await this.dataSource.query(
      `WITH moved AS (
         UPDATE reservation_fee_refunds
            SET status = $2,
                refund_transaction_id = COALESCE($3, refund_transaction_id),
                failure_code = $4,
                updated_at = now()
          WHERE id = $1 AND status = 'pending'
         RETURNING ${REFUND_COLUMNS}
       )
       SELECT * FROM moved`,
      [id, patch.status, patch.refundTransactionId, patch.failureCode],
    )) as ReservationFeeRefundRow[];
    return rows[0] ?? null;
  }
}
