/**
 * The settlement rows, read and written (P77 · `CS-8`, `PAY-3`; ADR-085).
 *
 * **Every status change is one of two methods** — `moveSettlement` and
 * `moveCharge` — which write the new status and its columns and append the
 * `settlement_transitions` row in the caller's transaction. The caller has
 * locked the row first (the settlement, then its charges, always in that
 * order), and it is the caller that asks `canTransitionSettlement` /
 * `canTransitionSettlementCharge`: the store writes what it is told, the rule
 * lives with the decision (the `GiftStore` arrangement).
 *
 * Narrowed updates only, never a whole-entity `save()`.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import type {
  CurrencyCode,
  SettlementChargeStatus,
  SettlementStatus,
  SettlementTransitionActor,
} from '@jeiger/contracts';

import {
  SettlementChargeRow,
  SettlementRow,
  SettlementTransitionRow,
  type SettlementStream,
} from './settlement.entity.js';

export type NewSettlement = Pick<
  SettlementRow,
  | 'eventId'
  | 'eventType'
  | 'organizerUserId'
  | 'venueBusinessId'
  | 'payeeUserId'
  | 'region'
  | 'currency'
  | 'stream'
  | 'decidedByRps'
  | 'chargePolicy'
  | 'confirmedAt'
  | 'eventStartsAt'
  | 'eventEndsAt'
  | 'chargeDueAt'
  | 'payoutDueAt'
  | 'status'
  | 'closeReason'
> & { readonly totalAmount: number; readonly depositAmount: number };

export interface NewSettlementCharge {
  readonly party: 'organizer' | 'participant';
  readonly participantId: string | null;
  readonly payerUserId: string | null;
  readonly sharePct: number;
  readonly amount: number;
  readonly feeAmount: number;
  readonly feeScheduleId: string | null;
}

export interface SettlementActor {
  readonly type: SettlementTransitionActor;
  readonly id: string | null;
}

/** Columns a settlement move may set beside `status`. */
export interface SettlementPatch {
  readonly holdReason?: SettlementRow['holdReason'];
  readonly heldFrom?: SettlementRow['heldFrom'];
  readonly closeReason?: SettlementRow['closeReason'];
  readonly payoutStatus?: SettlementRow['payoutStatus'];
  readonly payoutTransactionId?: string;
  readonly paidOutAt?: Date;
  readonly closedAt?: Date;
  readonly retainedAmount?: number;
  readonly chargeDueAt?: Date;
  readonly payoutDueAt?: Date;
  readonly eventStartsAt?: Date | null;
  readonly eventEndsAt?: Date | null;
}

/** Columns a charge move may set beside `status`. */
export interface ChargePatch {
  readonly transactionId?: string | null;
  readonly attempts?: number;
  readonly lastFailureCode?: string | null;
  readonly nextRetryAt?: Date | null;
  readonly askedAt?: Date | null;
  readonly payBy?: Date | null;
  readonly remindersSent?: number;
  readonly nextReminderAt?: Date | null;
  readonly payTokenHash?: string | null;
  readonly paidAt?: Date | null;
  readonly refundedAmount?: number;
}

export interface SettlementListFilter {
  readonly status?: SettlementStatus | undefined;
  readonly eventId?: string | undefined;
  readonly venueBusinessId?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

export interface SettlementTotalsRow {
  readonly currency: CurrencyCode;
  readonly total: number;
  readonly collected: number;
  readonly paidOut: number;
  readonly refunded: number;
  readonly count: number;
}

const BIGINT_KEYS = new Set(['retainedAmount', 'refundedAmount']);

function toSet(patch: Record<string, unknown>): Record<string, unknown> {
  const set: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    set[key] = BIGINT_KEYS.has(key) && typeof value === 'number' ? String(value) : value;
  }
  return set;
}

@Injectable()
export class SettlementStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /*
   * -------------------------------------------------------------------- write
   */

  /**
   * The settlement and its charges, or the settlement another delivery of the
   * same `event.confirmed` already wrote — `event_id` is unique, and the
   * `ON CONFLICT DO NOTHING` shape keeps the loser's transaction alive.
   *
   * @returns `inserted: false` when the row existed.
   */
  async insert(
    manager: EntityManager,
    settlement: NewSettlement,
    charges: readonly NewSettlementCharge[],
    actor: SettlementActor,
  ): Promise<{ readonly row: SettlementRow; readonly inserted: boolean }> {
    const result = await manager
      .getRepository(SettlementRow)
      .createQueryBuilder()
      .insert()
      .into(SettlementRow)
      .values({
        ...settlement,
        totalAmount: String(settlement.totalAmount),
        depositAmount: String(settlement.depositAmount),
        retainedAmount: '0',
        payoutStatus: 'none',
        closedAt: settlement.status === 'not_required' ? new Date() : null,
      })
      .orIgnore()
      .returning(['id'])
      .execute();
    const inserted = (result.raw as { id: string }[])[0];
    if (inserted === undefined) {
      const existing = await this.findByEvent(settlement.eventId, manager);
      if (existing === null) throw new Error('settlement insert ignored with no row to return');
      return { row: existing, inserted: false };
    }

    await this.appendTransition(manager, {
      settlementId: inserted.id,
      chargeId: null,
      from: null,
      to: settlement.status,
      actor,
      reason: settlement.closeReason ?? 'event_confirmed',
    });

    for (const charge of charges) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection: sequential.
      const insertedCharge = await manager.getRepository(SettlementChargeRow).insert({
        settlementId: inserted.id,
        party: charge.party,
        participantId: charge.participantId,
        payerUserId: charge.payerUserId,
        sharePct: charge.sharePct,
        amount: String(charge.amount),
        feeAmount: String(charge.feeAmount),
        feeScheduleId: charge.feeScheduleId,
        refundedAmount: '0',
        status: 'scheduled',
      });
      const chargeId = (insertedCharge.identifiers[0] as { id: string }).id;
      // oxlint-disable-next-line no-await-in-loop
      await this.appendTransition(manager, {
        settlementId: inserted.id,
        chargeId,
        from: null,
        to: 'scheduled',
        actor,
        reason: 'event_confirmed',
      });
    }

    const row = await this.findById(inserted.id, manager);
    if (row === null) throw new Error('settlement vanished between insert and read');
    return { row, inserted: true };
  }

  async moveSettlement(
    manager: EntityManager,
    settlement: SettlementRow,
    to: SettlementStatus,
    actor: SettlementActor,
    reason: string,
    patch: SettlementPatch = {},
  ): Promise<void> {
    await this.patchSettlement(manager, settlement.id, { ...patch, status: to });
    await this.appendTransition(manager, {
      settlementId: settlement.id,
      chargeId: null,
      from: settlement.status,
      to,
      actor,
      reason,
    });
  }

  async patchSettlement(
    manager: EntityManager,
    id: string,
    patch: SettlementPatch & { readonly status?: SettlementStatus },
  ): Promise<void> {
    const set = toSet(patch as Record<string, unknown>);
    if (Object.keys(set).length === 0) return;
    await manager
      .getRepository(SettlementRow)
      .createQueryBuilder()
      .update()
      .set(set)
      .where('id = :id', { id })
      .execute();
  }

  async moveCharge(
    manager: EntityManager,
    charge: SettlementChargeRow,
    to: SettlementChargeStatus,
    actor: SettlementActor,
    reason: string,
    patch: ChargePatch = {},
  ): Promise<void> {
    await this.patchCharge(manager, charge.id, { ...patch, status: to });
    await this.appendTransition(manager, {
      settlementId: charge.settlementId,
      chargeId: charge.id,
      from: charge.status,
      to,
      actor,
      reason,
    });
  }

  async patchCharge(
    manager: EntityManager,
    id: string,
    patch: ChargePatch & { readonly status?: SettlementChargeStatus },
  ): Promise<void> {
    const set = toSet(patch as Record<string, unknown>);
    if (Object.keys(set).length === 0) return;
    await manager
      .getRepository(SettlementChargeRow)
      .createQueryBuilder()
      .update()
      .set(set)
      .where('id = :id', { id })
      .execute();
  }

  private async appendTransition(
    manager: EntityManager,
    entry: {
      readonly settlementId: string;
      readonly chargeId: string | null;
      readonly from: string | null;
      readonly to: string;
      readonly actor: SettlementActor;
      readonly reason: string;
    },
  ): Promise<void> {
    await manager.getRepository(SettlementTransitionRow).insert({
      settlementId: entry.settlementId,
      chargeId: entry.chargeId,
      subject: entry.chargeId === null ? 'settlement' : 'charge',
      fromStatus: entry.from,
      toStatus: entry.to,
      actorType: entry.actor.type,
      actorId: entry.actor.id,
      reason: entry.reason.slice(0, 200),
    });
  }

  /*
   * --------------------------------------------------------------------- read
   */

  findById(id: string, manager?: EntityManager): Promise<SettlementRow | null> {
    return this.manager(manager).getRepository(SettlementRow).findOneBy({ id });
  }

  findByEvent(eventId: string, manager?: EntityManager): Promise<SettlementRow | null> {
    return this.manager(manager).getRepository(SettlementRow).findOneBy({ eventId });
  }

  /** The settlement, row-locked. Always locked before any of its charges. */
  lockSettlement(manager: EntityManager, id: string): Promise<SettlementRow | null> {
    return manager
      .getRepository(SettlementRow)
      .createQueryBuilder('s')
      .setLock('pessimistic_write')
      .where('s.id = :id', { id })
      .getOne();
  }

  /** Every charge of a settlement, locked in id order (after the settlement). */
  lockCharges(manager: EntityManager, settlementId: string): Promise<SettlementChargeRow[]> {
    return manager
      .getRepository(SettlementChargeRow)
      .createQueryBuilder('c')
      .setLock('pessimistic_write')
      .where('c.settlement_id = :settlementId', { settlementId })
      .orderBy('c.id', 'ASC')
      .getMany();
  }

  chargesOf(settlementId: string, manager?: EntityManager): Promise<SettlementChargeRow[]> {
    return this.manager(manager)
      .getRepository(SettlementChargeRow)
      .find({ where: { settlementId }, order: { createdAt: 'ASC', id: 'ASC' } });
  }

  chargesOfMany(settlementIds: readonly string[]): Promise<SettlementChargeRow[]> {
    if (settlementIds.length === 0) return Promise.resolve([]);
    return this.dataSource
      .getRepository(SettlementChargeRow)
      .find({ where: { settlementId: In([...settlementIds]) } });
  }

  findCharge(id: string, manager?: EntityManager): Promise<SettlementChargeRow | null> {
    return this.manager(manager).getRepository(SettlementChargeRow).findOneBy({ id });
  }

  findChargeByTokenHash(hash: string): Promise<SettlementChargeRow | null> {
    return this.dataSource.getRepository(SettlementChargeRow).findOneBy({ payTokenHash: hash });
  }

  transitionsOf(settlementId: string): Promise<SettlementTransitionRow[]> {
    return this.dataSource
      .getRepository(SettlementTransitionRow)
      .find({ where: { settlementId }, order: { at: 'ASC' } });
  }

  /** A payer's charges, newest first — every one they were ever asked for. */
  chargesForPayer(userId: string, limit: number): Promise<SettlementChargeRow[]> {
    return this.dataSource
      .getRepository(SettlementChargeRow)
      .find({ where: { payerUserId: userId }, order: { createdAt: 'DESC' }, take: limit });
  }

  findMany(ids: readonly string[]): Promise<SettlementRow[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.dataSource.getRepository(SettlementRow).find({ where: { id: In([...ids]) } });
  }

  forOrganizer(userId: string, limit: number): Promise<SettlementRow[]> {
    return this.dataSource.getRepository(SettlementRow).find({
      where: { organizerUserId: userId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  async list(filter: SettlementListFilter): Promise<{ items: SettlementRow[]; total: number }> {
    const query = this.dataSource.getRepository(SettlementRow).createQueryBuilder('s');
    if (filter.status !== undefined)
      query.andWhere('s.status = :status', { status: filter.status });
    if (filter.eventId !== undefined)
      query.andWhere('s.event_id = :eventId', { eventId: filter.eventId });
    if (filter.venueBusinessId !== undefined) {
      query.andWhere('s.venue_business_id = :venue', { venue: filter.venueBusinessId });
    }
    const [items, total] = await query
      .orderBy('s.created_at', 'DESC')
      .skip(filter.offset)
      .take(filter.limit)
      .getManyAndCount();
    return { items, total };
  }

  /**
   * Per-currency totals over the filtered set: what was agreed, what is held
   * (paid less refunded, a charged-back share excluded), what reached a venue
   * and what went back.
   */
  async totals(
    filter: Omit<SettlementListFilter, 'limit' | 'offset'>,
  ): Promise<SettlementTotalsRow[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.status !== undefined) {
      params.push(filter.status);
      where.push(`s.status = $${params.length}`);
    }
    if (filter.eventId !== undefined) {
      params.push(filter.eventId);
      where.push(`s.event_id = $${params.length}`);
    }
    if (filter.venueBusinessId !== undefined) {
      params.push(filter.venueBusinessId);
      where.push(`s.venue_business_id = $${params.length}`);
    }
    const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`;
    const rows = await this.dataSource.query<
      {
        currency: CurrencyCode;
        total: string;
        collected: string;
        paid_out: string;
        refunded: string;
        count: string;
      }[]
    >(
      `SELECT s.currency,
              coalesce(sum(s.total_amount), 0)::text AS total,
              coalesce(sum(c.collected), 0)::text AS collected,
              coalesce(sum(t.amount - t.fee_amount) FILTER (WHERE t.status = 'succeeded'), 0)::text AS paid_out,
              coalesce(sum(c.refunded), 0)::text AS refunded,
              count(*)::text AS count
         FROM settlements s
         LEFT JOIN LATERAL (
           SELECT sum(amount - refunded_amount) FILTER (
                    WHERE status IN ('paid', 'partially_refunded', 'disputed', 'refunded')) AS collected,
                  sum(refunded_amount) AS refunded
             FROM settlement_charges WHERE settlement_id = s.id
         ) c ON true
         LEFT JOIN transactions t ON t.id = s.payout_transaction_id
         ${clause}
        GROUP BY s.currency
        ORDER BY s.currency`,
      params,
    );
    return rows.map((row) => ({
      currency: row.currency,
      total: Number(row.total),
      collected: Number(row.collected),
      paidOut: Number(row.paid_out),
      refunded: Number(row.refunded),
      count: Number(row.count),
    }));
  }

  /*
   * -------------------------------------------------------------------- sweep
   */

  /** Scheduled settlements whose charge time has passed. */
  async dueForCharge(now: Date, limit: number): Promise<SettlementRow[]> {
    return this.dataSource
      .getRepository(SettlementRow)
      .createQueryBuilder('s')
      .where(`s.status = 'scheduled' AND s.charge_due_at <= :now`, { now })
      .orderBy('s.charge_due_at', 'ASC')
      .take(limit)
      .getMany();
  }

  /** Collected settlements whose payout time has passed and nothing was tried. */
  async dueForPayout(now: Date, limit: number): Promise<SettlementRow[]> {
    return this.dataSource
      .getRepository(SettlementRow)
      .createQueryBuilder('s')
      .where(`s.status = 'collected' AND s.payout_status = 'none' AND s.payout_due_at <= :now`, {
        now,
      })
      .orderBy('s.payout_due_at', 'ASC')
      .take(limit)
      .getMany();
  }

  /** Settlements held only because the venue could not be paid — re-checked by the sweep. */
  async heldForPayee(limit: number): Promise<SettlementRow[]> {
    return this.dataSource
      .getRepository(SettlementRow)
      .find({ where: { status: 'on_hold', holdReason: 'venue_not_payable' }, take: limit });
  }

  /** Collecting settlements with nothing left open — a completion a crash may have dropped. */
  async collectingWithoutOpenCharges(limit: number): Promise<string[]> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `SELECT s.id FROM settlements s
        WHERE s.status = 'collecting'
          AND NOT EXISTS (
            SELECT 1 FROM settlement_charges c
             WHERE c.settlement_id = s.id AND c.status IN ('scheduled', 'processing', 'action_required'))
        LIMIT $1`,
      [limit],
    );
    return rows.map((row) => row.id);
  }

  /** Open charges with something due: a retry, a reminder window, the deadline. */
  async chargesWithWorkDue(now: Date, limit: number): Promise<SettlementChargeRow[]> {
    return this.dataSource
      .getRepository(SettlementChargeRow)
      .createQueryBuilder('c')
      .where(`c.status IN ('processing', 'action_required')`)
      .andWhere('least(c.next_retry_at, c.next_reminder_at, c.pay_by) <= :now', { now })
      .orderBy('least(c.next_retry_at, c.next_reminder_at, c.pay_by)', 'ASC')
      .take(limit)
      .getMany();
  }

  /*
   * ----------------------------------------------------------------- erasure
   */

  /**
   * `AUTH-6`: a settlement is part of a financial record, so erasure unlinks
   * rather than deletes — the payer off each charge, the organizer off each
   * settlement, the actor off the log. The money and its terms stay.
   */
  async detach(userId: string): Promise<{ readonly charges: number; readonly organized: number }> {
    return this.dataSource.transaction(async (manager) => {
      const charges = await manager.query<{ n: string }[]>(
        `WITH changed AS (
           UPDATE settlement_charges SET payer_user_id = NULL, updated_at = now()
            WHERE payer_user_id = $1 RETURNING 1
         ) SELECT count(*)::text AS n FROM changed`,
        [userId],
      );
      const organized = await manager.query<{ n: string }[]>(
        `WITH changed AS (
           UPDATE settlements SET organizer_user_id = NULL, updated_at = now()
            WHERE organizer_user_id = $1 RETURNING 1
         ) SELECT count(*)::text AS n FROM changed`,
        [userId],
      );
      await manager.query(`UPDATE settlement_transitions SET actor_id = NULL WHERE actor_id = $1`, [
        userId,
      ]);
      return { charges: Number(charges[0]?.n ?? 0), organized: Number(organized[0]?.n ?? 0) };
    });
  }
}

export type { SettlementStream };
