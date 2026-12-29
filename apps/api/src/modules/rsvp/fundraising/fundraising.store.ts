/**
 * Every read and write of the four `RSVP-5` fundraising tables. Nothing outside
 * `modules/rsvp` calls it, and it reads no other module's table.
 *
 * **One lock order: the campaign, then the donation or pledge.** Every write
 * that can move a campaign and one of its rows takes `findCampaignForUpdate`
 * first, so a payout claim, a refund and a settling payment reaching one
 * campaign at once queue rather than deadlock.
 *
 * **A status change and its transition row commit together** — `DuesStore`'s
 * arrangement; the caller asks the contracts table first.
 *
 * **`totalsFor` is `fundraisingTotals` in SQL.** The integration suite writes
 * random rows and holds the two to the same answer (TASK-103b's acceptance), so
 * every `FILTER` below names exactly the statuses the contracts function does.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  DonationStatus,
  FundraisingCampaignStatus,
  FundraisingMoneyTotals,
  FundraisingTransitionActor,
  PledgeStatus,
} from '@jeiger/contracts';

import { minorUnits } from '../tickets/ticket.store.js';
import {
  DonationRow,
  FundraisingCampaignRow,
  FundraisingTransitionRow,
  PledgeRow,
} from './fundraising.entity.js';

export type NewCampaign = Pick<
  FundraisingCampaignRow,
  'eventId' | 'goalMinor' | 'currency' | 'deadline' | 'updatedBy'
>;

export type CampaignPatch = Partial<
  Pick<
    FundraisingCampaignRow,
    | 'goalMinor'
    | 'currency'
    | 'deadline'
    | 'closedAt'
    | 'cancelledAt'
    | 'payoutStatus'
    | 'payoutDueAt'
    | 'payoutTransactionId'
    | 'payoutAmountMinor'
    | 'paidOutAt'
    | 'payoutFailureReason'
    | 'updatedBy'
  >
>;

export type NewDonation = Pick<
  DonationRow,
  | 'campaignId'
  | 'eventId'
  | 'donorUserId'
  | 'payeeUserId'
  | 'anonymous'
  | 'currency'
  | 'region'
  | 'amountMinor'
  | 'feeMinor'
  | 'totalMinor'
  | 'feeScheduleId'
  | 'feeExempt'
  | 'pledgeId'
>;

export type DonationPatch = Partial<
  Pick<
    DonationRow,
    | 'transactionId'
    | 'refundedMinor'
    | 'refundTransactionId'
    | 'refundRequestedAt'
    | 'paidAt'
    | 'pledgeId'
  >
>;

export type NewPledge = Pick<
  PledgeRow,
  'campaignId' | 'eventId' | 'pledgerUserId' | 'anonymous' | 'currency' | 'amountMinor' | 'remindAt'
>;

export type PledgePatch = Partial<
  Pick<PledgeRow, 'remindAt' | 'remindedAt' | 'fulfilledDonationId'>
>;

/** What a payout claim must know about a campaign's donations, in one read. */
export interface PayoutFacts {
  /** Gifts on `paid` donations: what the organizer is owed. */
  readonly proceedsMinor: number;
  readonly disputed: number;
  readonly pending: number;
  readonly refundsInFlight: number;
}

@Injectable()
export class FundraisingStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* -------------------------------------------------------------- campaigns */

  async findCampaign(id: string, manager?: EntityManager): Promise<FundraisingCampaignRow | null> {
    return this.manager(manager).getRepository(FundraisingCampaignRow).findOne({ where: { id } });
  }

  async findCampaignByEvent(
    eventId: string,
    manager?: EntityManager,
  ): Promise<FundraisingCampaignRow | null> {
    return this.manager(manager)
      .getRepository(FundraisingCampaignRow)
      .findOne({ where: { eventId } });
  }

  async findCampaignForUpdate(
    manager: EntityManager,
    id: string,
  ): Promise<FundraisingCampaignRow | null> {
    return manager
      .getRepository(FundraisingCampaignRow)
      .createQueryBuilder('c')
      .setLock('pessimistic_write')
      .where('c.id = :id', { id })
      .getOne();
  }

  async insertCampaign(
    manager: EntityManager,
    campaign: NewCampaign,
  ): Promise<FundraisingCampaignRow> {
    const repository = manager.getRepository(FundraisingCampaignRow);
    return repository.save(repository.create(campaign));
  }

  async patchCampaign(manager: EntityManager, id: string, patch: CampaignPatch): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await manager.getRepository(FundraisingCampaignRow).update({ id }, patch);
  }

  async transitionCampaign(
    manager: EntityManager,
    campaign: FundraisingCampaignRow,
    to: FundraisingCampaignStatus,
    actorType: FundraisingTransitionActor,
    actorId: string | null,
    reason: string,
    patch: CampaignPatch = {},
  ): Promise<void> {
    await manager
      .getRepository(FundraisingCampaignRow)
      .update({ id: campaign.id }, { ...patch, status: to });
    await manager.getRepository(FundraisingTransitionRow).insert({
      campaignId: campaign.id,
      donationId: null,
      pledgeId: null,
      subject: 'campaign',
      fromStatus: campaign.status,
      toStatus: to,
      actorType,
      actorId,
      reason,
    });
  }

  /** Active campaigns whose deadline has passed — `event_fundraising_campaigns_deadline_idx`. */
  async dueClosures(now: Date, limit: number): Promise<FundraisingCampaignRow[]> {
    return this.dataSource
      .getRepository(FundraisingCampaignRow)
      .createQueryBuilder('c')
      .where(`c.status = 'active'`)
      .andWhere('c.deadline <= :now', { now })
      .orderBy('c.deadline', 'ASC')
      .limit(limit)
      .getMany();
  }

  /** Closed campaigns whose organizer is due to be paid — `…_payout_idx`. */
  async duePayouts(now: Date, limit: number): Promise<FundraisingCampaignRow[]> {
    return this.dataSource
      .getRepository(FundraisingCampaignRow)
      .createQueryBuilder('c')
      .where(`c.status = 'closed'`)
      .andWhere(`c.payout_status IN ('none', 'failed')`)
      .andWhere('c.payout_due_at <= :now', { now })
      .orderBy('c.payout_due_at', 'ASC')
      .limit(limit)
      .getMany();
  }

  /* -------------------------------------------------------------- donations */

  async findDonation(id: string, manager?: EntityManager): Promise<DonationRow | null> {
    return this.manager(manager).getRepository(DonationRow).findOne({ where: { id } });
  }

  async findDonationForUpdate(manager: EntityManager, id: string): Promise<DonationRow | null> {
    return manager
      .getRepository(DonationRow)
      .createQueryBuilder('d')
      .setLock('pessimistic_write')
      .where('d.id = :id', { id })
      .getOne();
  }

  async findDonationByTransaction(transactionId: string): Promise<DonationRow | null> {
    return this.dataSource.getRepository(DonationRow).findOne({ where: { transactionId } });
  }

  async insertDonation(manager: EntityManager, donation: NewDonation): Promise<DonationRow> {
    const repository = manager.getRepository(DonationRow);
    return repository.save(repository.create(donation));
  }

  async patchDonation(manager: EntityManager, id: string, patch: DonationPatch): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await manager.getRepository(DonationRow).update({ id }, patch);
  }

  async transitionDonation(
    manager: EntityManager,
    donation: DonationRow,
    to: DonationStatus,
    actorType: FundraisingTransitionActor,
    actorId: string | null,
    reason: string,
    patch: DonationPatch = {},
  ): Promise<void> {
    await manager.getRepository(DonationRow).update({ id: donation.id }, { ...patch, status: to });
    await manager.getRepository(FundraisingTransitionRow).insert({
      campaignId: donation.campaignId,
      donationId: donation.id,
      pledgeId: null,
      subject: 'donation',
      fromStatus: donation.status,
      toStatus: to,
      actorType,
      actorId,
      reason,
    });
  }

  async donationsForCampaign(campaignId: string, limit: number): Promise<DonationRow[]> {
    return this.dataSource
      .getRepository(DonationRow)
      .find({ where: { campaignId }, order: { createdAt: 'DESC' }, take: limit });
  }

  async donationsOf(campaignId: string, userId: string, limit = 50): Promise<DonationRow[]> {
    return this.dataSource.getRepository(DonationRow).find({
      where: { campaignId, donorUserId: userId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  async donationsForUser(userId: string, limit = 200): Promise<DonationRow[]> {
    return this.dataSource
      .getRepository(DonationRow)
      .find({ where: { donorUserId: userId }, order: { createdAt: 'DESC' }, take: limit });
  }

  /** Payments still open, opened before `before` — the settle half of the sweep. */
  async stalePending(before: Date, limit: number): Promise<DonationRow[]> {
    return this.dataSource
      .getRepository(DonationRow)
      .createQueryBuilder('d')
      .where(`d.status = 'pending'`)
      .andWhere('d.created_at <= :before', { before })
      .orderBy('d.created_at', 'ASC')
      .limit(limit)
      .getMany();
  }

  /** Refunds asked of Stripe before `before` and never finished — a crash between the two. */
  async stuckRefunds(before: Date, limit: number): Promise<DonationRow[]> {
    return this.dataSource
      .getRepository(DonationRow)
      .createQueryBuilder('d')
      .where('d.refund_requested_at IS NOT NULL')
      .andWhere('d.refund_requested_at <= :before', { before })
      .orderBy('d.refund_requested_at', 'ASC')
      .limit(limit)
      .getMany();
  }

  /** Paid donations on cancelled campaigns — what the cancellation still owes donors. */
  async owedOnCancelled(limit: number): Promise<DonationRow[]> {
    return this.dataSource
      .getRepository(DonationRow)
      .createQueryBuilder('d')
      .innerJoin(FundraisingCampaignRow, 'c', 'c.id = d.campaign_id')
      .where(`c.status = 'cancelled'`)
      .andWhere(`c.payout_status IN ('none', 'failed')`)
      .andWhere(`d.status = 'paid'`)
      .andWhere('d.refund_requested_at IS NULL')
      .orderBy('d.created_at', 'ASC')
      .limit(limit)
      .getMany();
  }

  async paidDonationsOf(campaignId: string, limit: number): Promise<DonationRow[]> {
    return this.dataSource
      .getRepository(DonationRow)
      .find({ where: { campaignId, status: 'paid' }, order: { createdAt: 'ASC' }, take: limit });
  }

  /** The public donor list: collected gifts, newest first. */
  async donorList(
    campaignId: string,
    limit: number,
    offset: number,
  ): Promise<{ items: DonationRow[]; total: number }> {
    const [items, total] = await this.dataSource
      .getRepository(DonationRow)
      .createQueryBuilder('d')
      .where('d.campaign_id = :campaignId', { campaignId })
      .andWhere(`d.status IN ('paid', 'disputed')`)
      .orderBy('d.paid_at', 'DESC')
      .addOrderBy('d.id', 'ASC')
      .take(limit)
      .skip(offset)
      .getManyAndCount();
    return { items, total };
  }

  /** One read for a payout claim, inside the claim's transaction. */
  async payoutFacts(manager: EntityManager, campaignId: string): Promise<PayoutFacts> {
    const rows = await manager.query<
      { proceeds: string; disputed: string; pending: string; refunding: string }[]
    >(
      `SELECT COALESCE(sum(amount_minor) FILTER (WHERE status = 'paid'), 0)::text AS proceeds,
              count(*) FILTER (WHERE status = 'disputed')::text AS disputed,
              count(*) FILTER (WHERE status = 'pending')::text AS pending,
              count(*) FILTER (WHERE refund_requested_at IS NOT NULL)::text AS refunding
         FROM event_donations
        WHERE campaign_id = $1`,
      [campaignId],
    );
    const row = rows[0];
    return {
      proceedsMinor: minorUnits(row?.proceeds ?? null),
      disputed: minorUnits(row?.disputed ?? null),
      pending: minorUnits(row?.pending ?? null),
      refundsInFlight: minorUnits(row?.refunding ?? null),
    };
  }

  /**
   * TASK-340 · `payoutFacts`' proceeds, donation by donation: the charge each
   * `paid` gift came by and the gift itself (never the fee).
   */
  async paidLinesFor(
    campaignId: string,
  ): Promise<{ readonly chargeTransactionId: string; readonly paidMinor: number }[]> {
    const rows = await this.dataSource.manager.query<{ charge: string; paid: string }[]>(
      `SELECT transaction_id AS charge, amount_minor AS paid
         FROM event_donations
        WHERE campaign_id = $1 AND status = 'paid'
          AND transaction_id IS NOT NULL AND amount_minor > 0
        ORDER BY id`,
      [campaignId],
    );
    return rows.map((row) => ({
      chargeTransactionId: row.charge,
      paidMinor: minorUnits(row.paid),
    }));
  }

  /* ---------------------------------------------------------------- pledges */

  async findPledge(id: string, manager?: EntityManager): Promise<PledgeRow | null> {
    return this.manager(manager).getRepository(PledgeRow).findOne({ where: { id } });
  }

  async findPledgeForUpdate(manager: EntityManager, id: string): Promise<PledgeRow | null> {
    return manager
      .getRepository(PledgeRow)
      .createQueryBuilder('p')
      .setLock('pessimistic_write')
      .where('p.id = :id', { id })
      .getOne();
  }

  async openPledgeOf(
    campaignId: string,
    userId: string,
    manager?: EntityManager,
  ): Promise<PledgeRow | null> {
    return this.manager(manager)
      .getRepository(PledgeRow)
      .findOne({ where: { campaignId, pledgerUserId: userId, status: 'open' } });
  }

  /**
   * A new open pledge, or `null` when the person already has one — the partial
   * `UNIQUE` index (property 6) answering a race the read before it lost.
   */
  async insertPledge(manager: EntityManager, pledge: NewPledge): Promise<PledgeRow | null> {
    const rows = await manager.query<{ id: string }[]>(
      `INSERT INTO event_pledges
         (campaign_id, event_id, pledger_user_id, anonymous, currency, amount_minor, remind_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (campaign_id, pledger_user_id) WHERE status = 'open' DO NOTHING
       RETURNING id`,
      [
        pledge.campaignId,
        pledge.eventId,
        pledge.pledgerUserId,
        pledge.anonymous,
        pledge.currency,
        pledge.amountMinor,
        pledge.remindAt,
      ],
    );
    const id = rows[0]?.id;
    return id === undefined ? null : this.findPledge(id, manager);
  }

  async patchPledge(manager: EntityManager, id: string, patch: PledgePatch): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await manager.getRepository(PledgeRow).update({ id }, patch);
  }

  async transitionPledge(
    manager: EntityManager,
    pledge: PledgeRow,
    to: PledgeStatus,
    actorType: FundraisingTransitionActor,
    actorId: string | null,
    reason: string,
    patch: PledgePatch = {},
  ): Promise<void> {
    await manager.getRepository(PledgeRow).update({ id: pledge.id }, { ...patch, status: to });
    await manager.getRepository(FundraisingTransitionRow).insert({
      campaignId: pledge.campaignId,
      donationId: null,
      pledgeId: pledge.id,
      subject: 'pledge',
      fromStatus: pledge.status,
      toStatus: to,
      actorType,
      actorId,
      reason,
    });
  }

  async pledgesForCampaign(
    campaignId: string,
    limit: number,
    manager?: EntityManager,
  ): Promise<PledgeRow[]> {
    return this.manager(manager)
      .getRepository(PledgeRow)
      .find({ where: { campaignId }, order: { createdAt: 'DESC' }, take: limit });
  }

  async openPledgesOf(campaignId: string, manager: EntityManager): Promise<PledgeRow[]> {
    return manager.getRepository(PledgeRow).find({ where: { campaignId, status: 'open' } });
  }

  async pledgesForUser(userId: string, limit = 200): Promise<PledgeRow[]> {
    return this.dataSource
      .getRepository(PledgeRow)
      .find({ where: { pledgerUserId: userId }, order: { createdAt: 'DESC' }, take: limit });
  }

  /** Open pledges whose reminder is due — `event_pledges_reminder_idx`. */
  async dueReminders(now: Date, limit: number): Promise<PledgeRow[]> {
    return this.dataSource
      .getRepository(PledgeRow)
      .createQueryBuilder('p')
      .where(`p.status = 'open'`)
      .andWhere('p.remind_at <= :now', { now })
      .andWhere('p.reminded_at IS NULL')
      .orderBy('p.remind_at', 'ASC')
      .limit(limit)
      .getMany();
  }

  /** A deadline moved: every open, unreminded pledge's reminder moves with it. */
  async rescheduleReminders(
    manager: EntityManager,
    campaignId: string,
    remindAt: Date | null,
  ): Promise<void> {
    await manager.query(
      `UPDATE event_pledges SET remind_at = $2, updated_at = now()
        WHERE campaign_id = $1 AND status = 'open' AND reminded_at IS NULL`,
      [campaignId, remindAt],
    );
  }

  /* ----------------------------------------------------------------- totals */

  /**
   * `fundraisingTotals` in SQL (header). Raised is gifts on `paid` and
   * `disputed` rows; a refunded row counts only its refund; a charged-back row
   * counts its whole charge as gone; pledged is open pledges only; a donor is a
   * distinct account, or the donation itself once its donor was erased.
   */
  async totalsFor(campaignId: string, goalMinor: number): Promise<FundraisingMoneyTotals> {
    const rows = await this.dataSource.query<
      {
        raised: string;
        fee: string;
        refunded: string;
        charged_back: string;
        pending: string;
        donations: string;
        donors: string;
        pledged: string;
        pledges: string;
      }[]
    >(
      `SELECT COALESCE(sum(d.amount_minor) FILTER (WHERE d.status IN ('paid', 'disputed')), 0)::text AS raised,
              COALESCE(sum(d.fee_minor) FILTER (WHERE d.status IN ('paid', 'disputed')), 0)::text AS fee,
              COALESCE(sum(d.refunded_minor) FILTER (WHERE d.status = 'refunded'), 0)::text AS refunded,
              COALESCE(sum(d.total_minor) FILTER (WHERE d.status = 'charged_back'), 0)::text AS charged_back,
              COALESCE(sum(d.amount_minor) FILTER (WHERE d.status = 'pending'), 0)::text AS pending,
              count(*) FILTER (WHERE d.status IN ('paid', 'disputed'))::text AS donations,
              count(DISTINCT COALESCE(d.donor_user_id::text, 'donation:' || d.id::text))
                FILTER (WHERE d.status IN ('paid', 'disputed'))::text AS donors,
              (SELECT COALESCE(sum(p.amount_minor), 0) FROM event_pledges p
                WHERE p.campaign_id = $1 AND p.status = 'open')::text AS pledged,
              (SELECT count(*) FROM event_pledges p
                WHERE p.campaign_id = $1 AND p.status = 'open')::text AS pledges
         FROM event_donations d
        WHERE d.campaign_id = $1`,
      [campaignId],
    );
    const row = rows[0];
    const raisedMinor = minorUnits(row?.raised ?? null);
    return {
      goalMinor,
      raisedMinor,
      remainingMinor: Math.max(0, goalMinor - raisedMinor),
      percent: goalMinor > 0 ? Math.floor((raisedMinor * 100) / goalMinor) : 0,
      goalReached: goalMinor > 0 && raisedMinor >= goalMinor,
      donorCount: minorUnits(row?.donors ?? null),
      donationCount: minorUnits(row?.donations ?? null),
      pledgedMinor: minorUnits(row?.pledged ?? null),
      pledgeCount: minorUnits(row?.pledges ?? null),
      feeMinor: minorUnits(row?.fee ?? null),
      refundedMinor: minorUnits(row?.refunded ?? null),
      chargedBackMinor: minorUnits(row?.charged_back ?? null),
      pendingMinor: minorUnits(row?.pending ?? null),
    };
  }

  /* ------------------------------------------------------------------ admin */

  async adminList(filter: {
    readonly status?: DonationStatus | undefined;
    readonly eventId?: string | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ items: DonationRow[]; total: number }> {
    const query = this.dataSource.getRepository(DonationRow).createQueryBuilder('d');
    if (filter.status !== undefined) {
      query.andWhere('d.status = :status', { status: filter.status });
    }
    if (filter.eventId !== undefined) {
      query.andWhere('d.event_id = :eventId', { eventId: filter.eventId });
    }
    const [items, total] = await query
      .orderBy('d.created_at', 'DESC')
      .addOrderBy('d.id', 'ASC')
      .take(filter.limit)
      .skip(filter.offset)
      .getManyAndCount();
    return { items, total };
  }

  async transitionsOf(campaignId: string): Promise<FundraisingTransitionRow[]> {
    return this.dataSource
      .getRepository(FundraisingTransitionRow)
      .find({ where: { campaignId }, order: { at: 'ASC' } });
  }

  /* ------------------------------------------------------------ data rights */

  /**
   * Erasure detaches rather than deletes: a donation is a financial record
   * (`DuesStore.detach`'s rule), and a pledge is part of a campaign's history.
   * The caller cancels the person's open pledges first.
   */
  async detach(userId: string): Promise<{ donations: number; pledges: number }> {
    return this.dataSource.transaction(async (manager) => {
      // CTE-wrapped: an `UPDATE … RETURNING` through `manager.query` comes back
      // as `[rows, affected]` (the P50 rule).
      const donations = await manager.query<{ n: string }[]>(
        `WITH detached AS (
           UPDATE event_donations
              SET donor_user_id = CASE WHEN donor_user_id = $1 THEN NULL ELSE donor_user_id END,
                  payee_user_id = CASE WHEN payee_user_id = $1 THEN NULL ELSE payee_user_id END,
                  updated_at = now()
            WHERE donor_user_id = $1 OR payee_user_id = $1 RETURNING id
         ) SELECT count(*)::text AS n FROM detached`,
        [userId],
      );
      const pledges = await manager.query<{ n: string }[]>(
        `WITH detached AS (
           UPDATE event_pledges SET pledger_user_id = NULL, updated_at = now()
            WHERE pledger_user_id = $1 RETURNING id
         ) SELECT count(*)::text AS n FROM detached`,
        [userId],
      );
      await manager.query(
        `UPDATE event_fundraising_transitions SET actor_id = NULL WHERE actor_id = $1`,
        [userId],
      );
      await manager.query(
        `UPDATE event_fundraising_campaigns SET updated_by = NULL WHERE updated_by = $1`,
        [userId],
      );
      return {
        donations: minorUnits(donations[0]?.n ?? null),
        pledges: minorUnits(pledges[0]?.n ?? null),
      };
    });
  }
}
