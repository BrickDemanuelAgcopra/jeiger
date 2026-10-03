/**
 * Every read and write of the four `RSVP-5` dues tables. Nothing outside
 * `modules/rsvp` calls it, and it reads no other module's table.
 *
 * **One lock order: the member's dues, then the charge.** Every write that can
 * move both takes `findDuesForUpdate` first and `findChargeForUpdate` second, so
 * a renewal, a webhook and an organizer's waiver reaching one member at once
 * queue rather than deadlock.
 *
 * **A status change and its transition row commit together.** `transitionDues`
 * and `transitionCharge` write both in one `manager`; the caller asks the
 * contracts table first (`canTransitionMemberDues`, `canTransitionDuesCharge`) —
 * `TicketStore`'s arrangement.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import {
  LIVE_MEMBER_DUES_STATUSES,
  type DuesChargeStatus,
  type DuesTransitionActor,
  type MemberDuesStatus,
} from '@jeiger/contracts';

import { minorUnits } from '../tickets/ticket.store.js';
import {
  DuesChargeRow,
  DuesTransitionRow,
  GroupDuesPlanRow,
  MemberDuesRow,
} from './dues.entity.js';

export type PlanWrite = Pick<
  GroupDuesPlanRow,
  'groupId' | 'status' | 'amountMinor' | 'currency' | 'interval' | 'trialDays' | 'updatedBy'
>;

export type NewDues = Pick<
  MemberDuesRow,
  | 'groupId'
  | 'userId'
  | 'status'
  | 'currency'
  | 'interval'
  | 'region'
  | 'feeExempt'
  | 'anchorDay'
  | 'currentPeriodStart'
  | 'currentPeriodEnd'
  | 'nextChargeAt'
  | 'nextReminderAt'
  | 'trialUsed'
  | 'trialEndsAt'
>;

export type DuesPatch = Partial<
  Pick<
    MemberDuesRow,
    | 'currency'
    | 'interval'
    | 'region'
    | 'feeExempt'
    | 'anchorDay'
    | 'currentPeriodStart'
    | 'currentPeriodEnd'
    | 'nextChargeAt'
    | 'nextReminderAt'
    | 'trialUsed'
    | 'trialEndsAt'
    | 'cancelAtPeriodEnd'
    | 'waiveNextPeriod'
    | 'cancelledAt'
  >
>;

export type NewCharge = Pick<
  DuesChargeRow,
  | 'duesId'
  | 'groupId'
  | 'payerUserId'
  | 'payeeUserId'
  | 'periodStart'
  | 'periodEnd'
  | 'currency'
  | 'region'
  | 'amountMinor'
  | 'feeMinor'
  | 'totalMinor'
  | 'feeScheduleId'
  | 'feeExempt'
>;

export type ChargePatch = Partial<
  Pick<
    DuesChargeRow,
    | 'attempts'
    | 'lastAttemptAt'
    | 'nextRetryAt'
    | 'transactionId'
    | 'paidTransactionId'
    | 'refundedMinor'
    | 'refundTransactionId'
    | 'paidAt'
    | 'waivedBy'
    | 'waiveNote'
    | 'payoutStatus'
    | 'payoutDueAt'
    | 'payoutTransactionId'
    | 'paidOutAt'
    | 'payoutFailureReason'
  >
>;

/** One group's money, summed in SQL. */
export interface GroupDuesTotals {
  readonly currency: string | null;
  readonly collectedMinor: number;
  readonly feeMinor: number;
  readonly refundedMinor: number;
  readonly unpaidMinor: number;
  readonly paidOutMinor: number;
  readonly awaitingPayoutMinor: number;
}

@Injectable()
export class DuesStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* ------------------------------------------------------------------ plans */

  async findPlan(groupId: string, manager?: EntityManager): Promise<GroupDuesPlanRow | null> {
    return this.manager(manager).getRepository(GroupDuesPlanRow).findOne({ where: { groupId } });
  }

  /** Insert or replace the group's one plan. */
  async upsertPlan(manager: EntityManager, plan: PlanWrite): Promise<GroupDuesPlanRow> {
    const repository = manager.getRepository(GroupDuesPlanRow);
    const existing = await repository.findOne({ where: { groupId: plan.groupId } });
    if (existing === null) return repository.save(repository.create(plan));
    await repository.update({ id: existing.id }, plan);
    return (await repository.findOne({ where: { id: existing.id } })) ?? existing;
  }

  /* ----------------------------------------------------------- member dues */

  async findDues(id: string, manager?: EntityManager): Promise<MemberDuesRow | null> {
    return this.manager(manager).getRepository(MemberDuesRow).findOne({ where: { id } });
  }

  async findDuesForUpdate(manager: EntityManager, id: string): Promise<MemberDuesRow | null> {
    return manager
      .getRepository(MemberDuesRow)
      .createQueryBuilder('d')
      .setLock('pessimistic_write')
      .where('d.id = :id', { id })
      .getOne();
  }

  async findDuesFor(
    groupId: string,
    userId: string,
    manager?: EntityManager,
  ): Promise<MemberDuesRow | null> {
    return this.manager(manager)
      .getRepository(MemberDuesRow)
      .findOne({ where: { groupId, userId } });
  }

  async insertDues(manager: EntityManager, dues: NewDues): Promise<MemberDuesRow> {
    const repository = manager.getRepository(MemberDuesRow);
    return repository.save(repository.create(dues));
  }

  async patchDues(manager: EntityManager, id: string, patch: DuesPatch): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await manager.getRepository(MemberDuesRow).update({ id }, patch);
  }

  /** Move a member's dues and append its transition row, in one transaction. */
  async transitionDues(
    manager: EntityManager,
    dues: MemberDuesRow,
    to: MemberDuesStatus,
    actorType: DuesTransitionActor,
    actorId: string | null,
    reason: string,
    patch: DuesPatch = {},
  ): Promise<void> {
    await manager.getRepository(MemberDuesRow).update({ id: dues.id }, { ...patch, status: to });
    await manager.getRepository(DuesTransitionRow).insert({
      duesId: dues.id,
      chargeId: null,
      subject: 'dues',
      fromStatus: dues.status,
      toStatus: to,
      actorType,
      actorId,
      reason,
    });
  }

  /** Every running cycle in a group, for the membership reconciliation. */
  async liveDuesInGroup(groupId: string, manager?: EntityManager): Promise<MemberDuesRow[]> {
    return this.manager(manager)
      .getRepository(MemberDuesRow)
      .find({ where: { groupId, status: In([...LIVE_MEMBER_DUES_STATUSES]) } });
  }

  async duesForUser(userId: string, limit = 100): Promise<MemberDuesRow[]> {
    return this.dataSource
      .getRepository(MemberDuesRow)
      .find({ where: { userId }, order: { createdAt: 'DESC' }, take: limit });
  }

  async duesForGroup(groupId: string, limit: number): Promise<MemberDuesRow[]> {
    return this.dataSource
      .getRepository(MemberDuesRow)
      .find({ where: { groupId }, order: { createdAt: 'ASC' }, take: limit });
  }

  /** Renewals that have fallen due — `member_dues_renewal_idx`. */
  async dueRenewals(now: Date, limit: number): Promise<MemberDuesRow[]> {
    return this.dataSource
      .getRepository(MemberDuesRow)
      .createQueryBuilder('d')
      .where(`d.status IN ('trialing', 'active')`)
      .andWhere('d.next_charge_at <= :now', { now })
      .orderBy('d.next_charge_at', 'ASC')
      .limit(limit)
      .getMany();
  }

  async dueReminders(now: Date, limit: number): Promise<MemberDuesRow[]> {
    return this.dataSource
      .getRepository(MemberDuesRow)
      .createQueryBuilder('d')
      .where('d.next_reminder_at <= :now', { now })
      .orderBy('d.next_reminder_at', 'ASC')
      .limit(limit)
      .getMany();
  }

  /** First payments the member never finished, older than `before`. */
  async stalePending(before: Date, limit: number): Promise<MemberDuesRow[]> {
    return this.dataSource
      .getRepository(MemberDuesRow)
      .createQueryBuilder('d')
      .where(`d.status = 'pending'`)
      .andWhere('d.updated_at <= :before', { before })
      .orderBy('d.updated_at', 'ASC')
      .limit(limit)
      .getMany();
  }

  async countByStatus(groupId: string): Promise<Map<MemberDuesStatus, number>> {
    const rows = await this.dataSource.query<{ status: MemberDuesStatus; n: string }[]>(
      `SELECT status, count(*)::text AS n FROM member_dues WHERE group_id = $1 GROUP BY status`,
      [groupId],
    );
    return new Map(rows.map((row) => [row.status, minorUnits(row.n)]));
  }

  /* ---------------------------------------------------------------- charges */

  async findCharge(id: string, manager?: EntityManager): Promise<DuesChargeRow | null> {
    return this.manager(manager).getRepository(DuesChargeRow).findOne({ where: { id } });
  }

  async findChargeForUpdate(manager: EntityManager, id: string): Promise<DuesChargeRow | null> {
    return manager
      .getRepository(DuesChargeRow)
      .createQueryBuilder('c')
      .setLock('pessimistic_write')
      .where('c.id = :id', { id })
      .getOne();
  }

  /** The charge an attempt in flight, or the payment that paid it, belongs to. */
  async findChargeByTransaction(transactionId: string): Promise<DuesChargeRow | null> {
    return this.dataSource
      .getRepository(DuesChargeRow)
      .createQueryBuilder('c')
      .where('c.transaction_id = :id OR c.paid_transaction_id = :id', { id: transactionId })
      .getOne();
  }

  /** The member's unpaid period, if there is one. At most one is ever open. */
  async openChargeFor(duesId: string, manager?: EntityManager): Promise<DuesChargeRow | null> {
    return this.manager(manager)
      .getRepository(DuesChargeRow)
      .findOne({ where: { duesId, status: 'open' }, order: { periodStart: 'DESC' } });
  }

  async openChargesFor(duesIds: readonly string[]): Promise<DuesChargeRow[]> {
    if (duesIds.length === 0) return [];
    return this.dataSource
      .getRepository(DuesChargeRow)
      .find({ where: { duesId: In([...duesIds]), status: 'open' } });
  }

  /**
   * Open a period, or find that somebody already has.
   *
   * `ON CONFLICT (dues_id, period_start) DO NOTHING` is property 3 of the
   * migration doing its job: a renewal job and the sweep reaching one member at
   * once both get here, and the loser answers `null` rather than a second charge.
   */
  async insertCharge(manager: EntityManager, charge: NewCharge): Promise<DuesChargeRow | null> {
    const rows = await manager.query<{ id: string }[]>(
      `INSERT INTO member_dues_charges
         (dues_id, group_id, payer_user_id, payee_user_id, period_start, period_end, currency,
          region, amount_minor, fee_minor, total_minor, fee_schedule_id, fee_exempt)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (dues_id, period_start) DO NOTHING
       RETURNING id`,
      [
        charge.duesId,
        charge.groupId,
        charge.payerUserId,
        charge.payeeUserId,
        charge.periodStart,
        charge.periodEnd,
        charge.currency,
        charge.region,
        charge.amountMinor,
        charge.feeMinor,
        charge.totalMinor,
        charge.feeScheduleId,
        charge.feeExempt,
      ],
    );
    const id = rows[0]?.id;
    return id === undefined ? null : this.findCharge(id, manager);
  }

  async patchCharge(manager: EntityManager, id: string, patch: ChargePatch): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await manager.getRepository(DuesChargeRow).update({ id }, patch);
  }

  /** Move a charge and append its transition row, in one transaction. */
  async transitionCharge(
    manager: EntityManager,
    charge: DuesChargeRow,
    to: DuesChargeStatus,
    actorType: DuesTransitionActor,
    actorId: string | null,
    reason: string,
    patch: ChargePatch = {},
  ): Promise<void> {
    await manager.getRepository(DuesChargeRow).update({ id: charge.id }, { ...patch, status: to });
    await manager.getRepository(DuesTransitionRow).insert({
      duesId: charge.duesId,
      chargeId: charge.id,
      subject: 'charge',
      fromStatus: charge.status,
      toStatus: to,
      actorType,
      actorId,
      reason,
    });
  }

  async chargesForDues(duesId: string, limit = 50): Promise<DuesChargeRow[]> {
    return this.dataSource
      .getRepository(DuesChargeRow)
      .find({ where: { duesId }, order: { periodStart: 'DESC' }, take: limit });
  }

  async chargesForGroup(groupId: string, limit: number): Promise<DuesChargeRow[]> {
    return this.dataSource
      .getRepository(DuesChargeRow)
      .find({ where: { groupId }, order: { createdAt: 'DESC' }, take: limit });
  }

  /** Open periods whose retry has fallen due — `member_dues_charges_retry_idx`. */
  async dueRetries(now: Date, limit: number): Promise<DuesChargeRow[]> {
    return this.dataSource
      .getRepository(DuesChargeRow)
      .createQueryBuilder('c')
      .where(`c.status = 'open'`)
      .andWhere('c.next_retry_at <= :now', { now })
      .orderBy('c.next_retry_at', 'ASC')
      .limit(limit)
      .getMany();
  }

  /** Attempts still in flight, started before `before` — the settle half of the sweep. */
  async inFlight(before: Date, limit: number): Promise<DuesChargeRow[]> {
    return this.dataSource
      .getRepository(DuesChargeRow)
      .createQueryBuilder('c')
      .where(`c.status = 'open'`)
      .andWhere('c.transaction_id IS NOT NULL')
      .andWhere('c.last_attempt_at <= :before', { before })
      .orderBy('c.last_attempt_at', 'ASC')
      .limit(limit)
      .getMany();
  }

  /** Paid periods whose organizer is due to be paid — `member_dues_charges_payout_idx`. */
  async duePayouts(now: Date, limit: number): Promise<DuesChargeRow[]> {
    return this.dataSource
      .getRepository(DuesChargeRow)
      .createQueryBuilder('c')
      .where(`c.status = 'paid'`)
      .andWhere(`c.payout_status IN ('none', 'failed')`)
      .andWhere('c.payout_due_at <= :now', { now })
      .orderBy('c.payout_due_at', 'ASC')
      .limit(limit)
      .getMany();
  }

  /**
   * One group's money. Collected is the **dues** (the organizer's), net of
   * refunds; the fee is JEIGER's and reported apart. A refunded charge counts
   * its refund, and the fee it gave back is not counted as taken.
   */
  async totalsFor(groupId: string): Promise<GroupDuesTotals> {
    const rows = await this.dataSource.query<
      {
        currency: string | null;
        collected: string;
        fee: string;
        refunded: string;
        unpaid: string;
        paid_out: string;
        awaiting: string;
      }[]
    >(
      `SELECT max(currency) AS currency,
              COALESCE(sum(amount_minor) FILTER (WHERE status IN ('paid', 'disputed')), 0)::text AS collected,
              COALESCE(sum(fee_minor) FILTER (WHERE status IN ('paid', 'disputed')), 0)::text AS fee,
              COALESCE(sum(refunded_minor) FILTER (WHERE status = 'refunded'), 0)::text AS refunded,
              COALESCE(sum(total_minor) FILTER (WHERE status = 'open'), 0)::text AS unpaid,
              COALESCE(sum(amount_minor) FILTER (WHERE payout_status = 'paid'), 0)::text AS paid_out,
              COALESCE(sum(amount_minor) FILTER (WHERE status = 'paid' AND payout_status <> 'paid'), 0)::text AS awaiting
         FROM member_dues_charges
        WHERE group_id = $1`,
      [groupId],
    );
    const row = rows[0];
    return {
      currency: row?.currency ?? null,
      collectedMinor: minorUnits(row?.collected ?? null),
      feeMinor: minorUnits(row?.fee ?? null),
      refundedMinor: minorUnits(row?.refunded ?? null),
      unpaidMinor: minorUnits(row?.unpaid ?? null),
      paidOutMinor: minorUnits(row?.paid_out ?? null),
      awaitingPayoutMinor: minorUnits(row?.awaiting ?? null),
    };
  }

  /** §40's read-only list. */
  async adminList(filter: {
    readonly status?: DuesChargeStatus | undefined;
    readonly groupId?: string | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ items: DuesChargeRow[]; total: number }> {
    const query = this.dataSource.getRepository(DuesChargeRow).createQueryBuilder('c');
    if (filter.status !== undefined)
      query.andWhere('c.status = :status', { status: filter.status });
    if (filter.groupId !== undefined) {
      query.andWhere('c.group_id = :groupId', { groupId: filter.groupId });
    }
    const [items, total] = await query
      .orderBy('c.created_at', 'DESC')
      .addOrderBy('c.id', 'ASC')
      .take(filter.limit)
      .skip(filter.offset)
      .getManyAndCount();
    return { items, total };
  }

  async transitionsOf(duesId: string): Promise<DuesTransitionRow[]> {
    return this.dataSource
      .getRepository(DuesTransitionRow)
      .find({ where: { duesId }, order: { at: 'ASC' } });
  }

  /* ----------------------------------------------------------- data rights */

  async chargesForPayer(userId: string, limit = 200): Promise<DuesChargeRow[]> {
    return this.dataSource
      .getRepository(DuesChargeRow)
      .find({ where: { payerUserId: userId }, order: { createdAt: 'DESC' }, take: limit });
  }

  /**
   * Erasure detaches rather than deletes: dues and their charges are financial
   * records (`TicketStore.detach`'s rule). The transition log's `actor_id` is
   * the one UPDATE its append-only trigger permits. A running cycle is ended
   * first by the caller, so nothing renews against a detached row.
   */
  async detach(userId: string): Promise<{ dues: number; charges: number }> {
    return this.dataSource.transaction(async (manager) => {
      // CTE-wrapped: an `UPDATE … RETURNING` through `manager.query` comes back
      // as `[rows, affected]` (the P50 rule).
      const dues = await manager.query<{ n: string }[]>(
        `WITH detached AS (
           UPDATE member_dues SET user_id = NULL, updated_at = now()
            WHERE user_id = $1 RETURNING id
         ) SELECT count(*)::text AS n FROM detached`,
        [userId],
      );
      const charges = await manager.query<{ n: string }[]>(
        `WITH detached AS (
           UPDATE member_dues_charges
              SET payer_user_id = CASE WHEN payer_user_id = $1 THEN NULL ELSE payer_user_id END,
                  payee_user_id = CASE WHEN payee_user_id = $1 THEN NULL ELSE payee_user_id END,
                  waived_by = CASE WHEN waived_by = $1 THEN NULL ELSE waived_by END,
                  updated_at = now()
            WHERE payer_user_id = $1 OR payee_user_id = $1 OR waived_by = $1 RETURNING id
         ) SELECT count(*)::text AS n FROM detached`,
        [userId],
      );
      await manager.query(
        `UPDATE member_dues_transitions SET actor_id = NULL WHERE actor_id = $1`,
        [userId],
      );
      await manager.query(`UPDATE group_dues_plans SET updated_by = NULL WHERE updated_by = $1`, [
        userId,
      ]);
      return {
        dues: minorUnits(dues[0]?.n ?? null),
        charges: minorUnits(charges[0]?.n ?? null),
      };
    });
  }
}
