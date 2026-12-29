/**
 * Every read and write of the six `RSVP-4` tables. Nothing outside
 * `modules/rsvp` calls it, and it reads no other module's table.
 *
 * **What is scarce is counted under a lock somebody else already holds.** A
 * tier's remaining tickets and an event's remaining places are both sums across
 * rows, which no CHECK can hold, so every write that can move either takes
 * `RsvpStore.lockEvent` first — the *same* advisory lock RSVPs and the waitlist
 * take, because they are three books over one room (the P81a rule) and two
 * different locks would protect nothing.
 *
 * **A status change and its transition row commit together.** `transitionOrder`
 * writes both in one `manager`; the caller asks `canTransitionTicketOrder`
 * before calling, which is `SettlementStore`'s arrangement: the store writes
 * what it is told and the contracts table decides what may be told.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import {
  COLLECTED_TICKET_ORDER_STATUSES,
  type TicketOrderStatus,
  type TicketOrderTransitionActor,
  type TicketPayoutStatus,
} from '@jeiger/contracts';

import {
  TicketOrderLineRow,
  TicketOrderRow,
  TicketOrderTransitionRow,
  TicketPayoutRow,
  TicketPromoRow,
  TicketTierRow,
} from './ticket.entity.js';

/**
 * A `bigint` column arrives from the driver as a string. One helper here rather
 * than an import from `modules/commerce`, whose own copy is behind its
 * boundary.
 */
export function minorUnits(value: string | number | null): number {
  if (value === null) return 0;
  const parsed = typeof value === 'number' ? value : Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

export type NewTier = Pick<
  TicketTierRow,
  | 'eventId'
  | 'name'
  | 'description'
  | 'currency'
  | 'priceMinor'
  | 'earlyBirdPriceMinor'
  | 'earlyBirdUntil'
  | 'quantity'
  | 'maxPerOrder'
  | 'salesStartAt'
  | 'salesEndAt'
  | 'position'
  | 'status'
  | 'createdBy'
>;

export type TierPatch = Partial<Omit<NewTier, 'eventId' | 'createdBy'>>;

export type NewPromo = Pick<
  TicketPromoRow,
  | 'eventId'
  | 'code'
  | 'kind'
  | 'value'
  | 'maxRedemptions'
  | 'maxPerUser'
  | 'startsAt'
  | 'expiresAt'
  | 'tierIds'
  | 'active'
  | 'createdBy'
>;

export type PromoPatch = Partial<Omit<NewPromo, 'eventId' | 'code' | 'createdBy'>>;

export type NewOrder = Pick<
  TicketOrderRow,
  | 'eventId'
  | 'buyerUserId'
  | 'currency'
  | 'region'
  | 'quantity'
  | 'subtotalMinor'
  | 'discountMinor'
  | 'serviceFeeMinor'
  | 'totalMinor'
  | 'feeExempt'
  | 'feeScheduleId'
  | 'promoCodeId'
  | 'promoCode'
  | 'holdExpiresAt'
>;

export type NewOrderLine = Pick<
  TicketOrderLineRow,
  'tierId' | 'tierName' | 'quantity' | 'unitPriceMinor' | 'earlyBird' | 'lineMinor'
>;

export type OrderPatch = Partial<
  Pick<
    TicketOrderRow,
    | 'transactionId'
    | 'refundTransactionId'
    | 'refundedMinor'
    | 'holdExpiresAt'
    | 'paidAt'
    | 'buyerUserId'
  >
>;

/** How many of a tier are spoken for, per tier id. */
export type TierSold = ReadonlyMap<string, number>;

@Injectable()
export class TicketStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* ------------------------------------------------------------------ tiers */

  async listTiers(eventId: string, manager?: EntityManager): Promise<TicketTierRow[]> {
    return this.manager(manager)
      .getRepository(TicketTierRow)
      .find({ where: { eventId }, order: { position: 'ASC', name: 'ASC' } });
  }

  async findTier(id: string, manager?: EntityManager): Promise<TicketTierRow | null> {
    return this.manager(manager).getRepository(TicketTierRow).findOne({ where: { id } });
  }

  async countTiers(eventId: string): Promise<number> {
    return this.dataSource.getRepository(TicketTierRow).count({ where: { eventId } });
  }

  async insertTier(tier: NewTier): Promise<TicketTierRow> {
    const repo = this.dataSource.getRepository(TicketTierRow);
    return repo.save(repo.create(tier));
  }

  async patchTier(id: string, patch: TierPatch): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await this.dataSource.getRepository(TicketTierRow).update({ id }, patch);
  }

  async deleteTier(id: string): Promise<void> {
    await this.dataSource.getRepository(TicketTierRow).delete({ id });
  }

  /**
   * How many of each tier are spoken for: every ticket on a settled order, plus
   * every ticket on a pending order whose hold is still ahead of `now`.
   *
   * The second term is what stops two buyers being sold the last ticket while
   * one of them is on the card screen. It lapses by being read, so a hold that
   * has passed stops counting whether or not the sweep has settled the row.
   */
  async tierSold(eventId: string, now: Date, manager?: EntityManager): Promise<TierSold> {
    const rows = await this.manager(manager).query<{ tier_id: string; sold: string }[]>(
      `SELECT l.tier_id, COALESCE(SUM(l.quantity), 0)::bigint AS sold
         FROM event_ticket_order_lines l
         JOIN event_ticket_orders o ON o.id = l.order_id
        WHERE o.event_id = $1
          AND ( o.status = ANY($2::text[])
                OR (o.status = 'pending' AND o.hold_expires_at > $3) )
        GROUP BY l.tier_id`,
      [eventId, [...COLLECTED_TICKET_ORDER_STATUSES], now],
    );
    return new Map(rows.map((row) => [row.tier_id, minorUnits(row.sold)]));
  }

  /* ------------------------------------------------------------ promo codes */

  async listPromos(eventId: string): Promise<TicketPromoRow[]> {
    return this.dataSource
      .getRepository(TicketPromoRow)
      .find({ where: { eventId }, order: { createdAt: 'ASC' } });
  }

  async findPromo(id: string, manager?: EntityManager): Promise<TicketPromoRow | null> {
    return this.manager(manager).getRepository(TicketPromoRow).findOne({ where: { id } });
  }

  async findPromoByCode(
    eventId: string,
    code: string,
    manager?: EntityManager,
  ): Promise<TicketPromoRow | null> {
    return this.manager(manager)
      .getRepository(TicketPromoRow)
      .findOne({ where: { eventId, code: code.toUpperCase() } });
  }

  async countPromos(eventId: string): Promise<number> {
    return this.dataSource.getRepository(TicketPromoRow).count({ where: { eventId } });
  }

  async insertPromo(promo: NewPromo): Promise<TicketPromoRow> {
    const repo = this.dataSource.getRepository(TicketPromoRow);
    return repo.save(repo.create({ ...promo, code: promo.code.toUpperCase() }));
  }

  async patchPromo(id: string, patch: PromoPatch): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await this.dataSource.getRepository(TicketPromoRow).update({ id }, patch);
  }

  async deletePromo(id: string): Promise<void> {
    await this.dataSource.getRepository(TicketPromoRow).delete({ id });
  }

  /**
   * How many times this code has been redeemed, and by this account.
   *
   * Counted from the orders rather than read off `redeemed_count`, because the
   * column is a read model and this is the decision (the P64 rule: a figure
   * derived from rows is recomputed, never incremented). Both terms include a
   * live hold, so two browsers cannot take the last redemption of a code.
   */
  async promoUses(
    promoId: string,
    userId: string | null,
    now: Date,
    manager?: EntityManager,
  ): Promise<{ readonly total: number; readonly byUser: number }> {
    const rows = await this.manager(manager).query<{ total: string; by_user: string }[]>(
      `SELECT count(*)::bigint AS total,
              count(*) FILTER (WHERE $2::uuid IS NOT NULL AND buyer_user_id = $2::uuid)::bigint
                AS by_user
         FROM event_ticket_orders
        WHERE promo_code_id = $1
          AND ( status = ANY($3::text[])
                OR (status = 'pending' AND hold_expires_at > $4) )`,
      [promoId, userId, [...COLLECTED_TICKET_ORDER_STATUSES], now],
    );
    const row = rows[0];
    return { total: minorUnits(row?.total ?? null), byUser: minorUnits(row?.by_user ?? null) };
  }

  /** Bring `redeemed_count` back in line with the orders. Settled ones only. */
  async recountPromo(promoId: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE event_ticket_promo_codes
          SET redeemed_count = (
                SELECT count(*)::int FROM event_ticket_orders
                 WHERE promo_code_id = $1 AND status = ANY($2::text[])
              ),
              updated_at = now()
        WHERE id = $1`,
      [promoId, [...COLLECTED_TICKET_ORDER_STATUSES]],
    );
  }

  /* ----------------------------------------------------------------- orders */

  async insertOrder(
    manager: EntityManager,
    order: NewOrder,
    lines: readonly NewOrderLine[],
  ): Promise<TicketOrderRow> {
    const repo = manager.getRepository(TicketOrderRow);
    const saved = await repo.save(repo.create(order));
    const lineRepo = manager.getRepository(TicketOrderLineRow);
    await lineRepo.save(lines.map((line) => lineRepo.create({ ...line, orderId: saved.id })));
    return saved;
  }

  async findOrder(id: string, manager?: EntityManager): Promise<TicketOrderRow | null> {
    return this.manager(manager).getRepository(TicketOrderRow).findOne({ where: { id } });
  }

  async findOrderForUpdate(manager: EntityManager, id: string): Promise<TicketOrderRow | null> {
    return manager
      .getRepository(TicketOrderRow)
      .createQueryBuilder('o')
      .setLock('pessimistic_write')
      .where('o.id = :id', { id })
      .getOne();
  }

  async findOrderByTransaction(
    transactionId: string,
    manager?: EntityManager,
  ): Promise<TicketOrderRow | null> {
    return this.manager(manager)
      .getRepository(TicketOrderRow)
      .findOne({ where: { transactionId } });
  }

  async linesOf(orderId: string, manager?: EntityManager): Promise<TicketOrderLineRow[]> {
    return this.manager(manager)
      .getRepository(TicketOrderLineRow)
      .find({ where: { orderId }, order: { tierName: 'ASC' } });
  }

  async linesOfMany(orderIds: readonly string[]): Promise<TicketOrderLineRow[]> {
    if (orderIds.length === 0) return [];
    return this.dataSource
      .getRepository(TicketOrderLineRow)
      .find({ where: { orderId: In([...orderIds]) }, order: { tierName: 'ASC' } });
  }

  async patchOrder(manager: EntityManager, id: string, patch: OrderPatch): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await manager.getRepository(TicketOrderRow).update({ id }, patch);
  }

  /**
   * Move an order and append its transition row, in one transaction.
   *
   * The caller asks `canTransitionTicketOrder` first; this writes what it is
   * told. `reason` is a short machine phrase (`payment_succeeded`,
   * `hold_lapsed`, `organizer_refund`), not copy.
   */
  async transitionOrder(
    manager: EntityManager,
    order: TicketOrderRow,
    to: TicketOrderStatus,
    actorType: TicketOrderTransitionActor,
    actorId: string | null,
    reason: string,
    patch: OrderPatch = {},
  ): Promise<void> {
    await manager.getRepository(TicketOrderRow).update({ id: order.id }, { ...patch, status: to });
    const repo = manager.getRepository(TicketOrderTransitionRow);
    await repo.save(
      repo.create({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: to,
        actorType,
        actorId,
        reason,
      }),
    );
  }

  async transitionsOf(orderId: string): Promise<TicketOrderTransitionRow[]> {
    return this.dataSource
      .getRepository(TicketOrderTransitionRow)
      .find({ where: { orderId }, order: { at: 'ASC' } });
  }

  /** Every order on the event, newest first — the organizer's sales page. */
  async ordersFor(eventId: string, limit = 200): Promise<TicketOrderRow[]> {
    return this.dataSource.getRepository(TicketOrderRow).find({
      where: { eventId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  /** This account's orders, newest first — the ticket wallet. */
  async ordersForBuyer(userId: string, limit = 100): Promise<TicketOrderRow[]> {
    return this.dataSource.getRepository(TicketOrderRow).find({
      where: { buyerUserId: userId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  /** This account's settled orders on one event — what their RSVP's party is. */
  async settledTicketsFor(
    eventId: string,
    userId: string,
    manager?: EntityManager,
  ): Promise<number> {
    const rows = await this.manager(manager).query<{ total: string }[]>(
      `SELECT COALESCE(SUM(quantity), 0)::bigint AS total
         FROM event_ticket_orders
        WHERE event_id = $1 AND buyer_user_id = $2 AND status = ANY($3::text[])`,
      [eventId, userId, [...COLLECTED_TICKET_ORDER_STATUSES]],
    );
    return minorUnits(rows[0]?.total ?? null);
  }

  /**
   * TASK-264 (q1486): the orders a refund can still reach — paid, with a
   * charge behind them — on one event, for one buyer or for everybody.
   */
  async paidOrdersFor(eventId: string, buyerUserId?: string): Promise<TicketOrderRow[]> {
    return this.dataSource.getRepository(TicketOrderRow).find({
      where: {
        eventId,
        status: 'paid',
        ...(buyerUserId === undefined ? {} : { buyerUserId }),
      },
      order: { createdAt: 'ASC' },
    });
  }

  /** Pending orders whose hold has passed. The sweep's batch. */
  async lapsedHolds(now: Date, limit: number): Promise<TicketOrderRow[]> {
    return this.dataSource
      .getRepository(TicketOrderRow)
      .createQueryBuilder('o')
      .where('o.status = :status', { status: 'pending' })
      .andWhere('o.hold_expires_at <= :now', { now })
      .orderBy('o.hold_expires_at', 'ASC')
      .take(limit)
      .getMany();
  }

  /** §40's RSVPs & Attendance ▸ Tickets. */
  async adminList(filter: {
    readonly eventId?: string;
    readonly buyerUserId?: string;
    readonly statuses?: readonly TicketOrderStatus[];
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ items: TicketOrderRow[]; total: number }> {
    const builder = this.dataSource
      .getRepository(TicketOrderRow)
      .createQueryBuilder('o')
      .orderBy('o.created_at', 'DESC')
      .addOrderBy('o.id', 'DESC')
      .skip(filter.offset)
      .take(filter.limit);

    if (filter.eventId !== undefined) {
      builder.andWhere('o.event_id = :eventId', { eventId: filter.eventId });
    }
    if (filter.buyerUserId !== undefined) {
      builder.andWhere('o.buyer_user_id = :buyerUserId', { buyerUserId: filter.buyerUserId });
    }
    if (filter.statuses !== undefined && filter.statuses.length > 0) {
      builder.andWhere('o.status IN (:...statuses)', { statuses: [...filter.statuses] });
    }

    const [items, total] = await builder.getManyAndCount();
    return { items, total };
  }

  /* ---------------------------------------------------------------- payouts */

  async findPayout(eventId: string, manager?: EntityManager): Promise<TicketPayoutRow | null> {
    return this.manager(manager).getRepository(TicketPayoutRow).findOne({ where: { eventId } });
  }

  async findPayoutForUpdate(
    manager: EntityManager,
    eventId: string,
  ): Promise<TicketPayoutRow | null> {
    return manager
      .getRepository(TicketPayoutRow)
      .createQueryBuilder('p')
      .setLock('pessimistic_write')
      .where('p.event_id = :eventId', { eventId })
      .getOne();
  }

  /**
   * Open the payout row, or leave the one that is there alone.
   *
   * `ON CONFLICT DO NOTHING` rather than an upsert: the row's `payout_due_at`
   * is recomputed by `eventRescheduled`, and a first sale arriving after a
   * reschedule must not quietly move it back.
   */
  async openPayout(
    manager: EntityManager,
    row: Pick<TicketPayoutRow, 'eventId' | 'organizerUserId' | 'currency' | 'payoutDueAt'>,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO event_ticket_payouts (event_id, organizer_user_id, currency, payout_due_at)
            VALUES ($1, $2, $3, $4)
       ON CONFLICT (event_id) DO NOTHING`,
      [row.eventId, row.organizerUserId, row.currency, row.payoutDueAt],
    );
  }

  async patchPayout(
    manager: EntityManager,
    eventId: string,
    patch: Partial<
      Pick<
        TicketPayoutRow,
        | 'status'
        | 'amountMinor'
        | 'transactionId'
        | 'paidOutAt'
        | 'failureReason'
        | 'payoutDueAt'
        | 'organizerUserId'
      >
    >,
  ): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await manager.getRepository(TicketPayoutRow).update({ eventId }, patch);
  }

  /** Payouts whose hour has come and which nothing has paid. The sweep's batch. */
  async duePayouts(now: Date, limit: number): Promise<TicketPayoutRow[]> {
    return this.dataSource
      .getRepository(TicketPayoutRow)
      .createQueryBuilder('p')
      .where('p.status IN (:...statuses)', { statuses: ['none', 'failed'] as TicketPayoutStatus[] })
      .andWhere('p.payout_due_at <= :now', { now })
      .orderBy('p.payout_due_at', 'ASC')
      .take(limit)
      .getMany();
  }

  /**
   * What an event's settled orders are worth to its organizer: face value after
   * discounts and refunds, and never the service fee, which is JEIGER's.
   */
  async proceedsFor(
    eventId: string,
    manager?: EntityManager,
  ): Promise<{ readonly proceeds: number; readonly currency: string | null }> {
    const rows = await this.manager(manager).query<{ proceeds: string; currency: string | null }[]>(
      `SELECT COALESCE(SUM(subtotal_minor - discount_minor - refunded_minor), 0)::bigint
               AS proceeds,
             min(currency) AS currency
         FROM event_ticket_orders
        WHERE event_id = $1 AND status = ANY($2::text[])`,
      [eventId, [...COLLECTED_TICKET_ORDER_STATUSES]],
    );
    const row = rows[0];
    return {
      proceeds: Math.max(0, minorUnits(row?.proceeds ?? null)),
      currency: row?.currency ?? null,
    };
  }

  /**
   * TASK-340 · `proceedsFor`, order by order: the charge each collected order
   * was paid with and what it is worth to the organizer. An order worth nothing,
   * or with no charge, has no line.
   */
  async proceedsLinesFor(
    eventId: string,
  ): Promise<{ readonly chargeTransactionId: string; readonly paidMinor: number }[]> {
    const rows = await this.manager().query<{ charge: string; paid: string }[]>(
      `SELECT transaction_id AS charge,
              (subtotal_minor - discount_minor - refunded_minor)::bigint AS paid
         FROM event_ticket_orders
        WHERE event_id = $1 AND status = ANY($2::text[])
          AND transaction_id IS NOT NULL
          AND subtotal_minor - discount_minor - refunded_minor > 0
        ORDER BY id`,
      [eventId, [...COLLECTED_TICKET_ORDER_STATUSES]],
    );
    return rows.map((row) => ({
      chargeTransactionId: row.charge,
      paidMinor: minorUnits(row.paid),
    }));
  }

  /* ---------------------------------------------------------------- AUTH-6 */

  /**
   * Erasure detaches rather than deletes: a ticket order is a financial record,
   * and `settlement_charges.payer_user_id` is the precedent. The transition
   * log's `actor_id` is the one UPDATE its append-only trigger permits.
   */
  async detach(userId: string): Promise<{ orders: number; payouts: number }> {
    return this.dataSource.transaction(async (manager) => {
      /*
       * **Wrapped in a CTE.** An `UPDATE … RETURNING` through `manager.query`
       * comes back as `[rows, affected]`, so `.length` on it is 2 whatever
       * happened (the P50 rule, and the P58 one). A `SELECT` over the CTE is a
       * plain result set, and the count is the count.
       */
      const orders = await manager.query<{ n: string }[]>(
        `WITH detached AS (
           UPDATE event_ticket_orders SET buyer_user_id = NULL, updated_at = now()
            WHERE buyer_user_id = $1 RETURNING id
         ) SELECT count(*)::text AS n FROM detached`,
        [userId],
      );
      const payouts = await manager.query<{ n: string }[]>(
        `WITH detached AS (
           UPDATE event_ticket_payouts SET organizer_user_id = NULL, updated_at = now()
            WHERE organizer_user_id = $1 RETURNING event_id
         ) SELECT count(*)::text AS n FROM detached`,
        [userId],
      );
      await manager.query(
        `UPDATE event_ticket_order_transitions SET actor_id = NULL WHERE actor_id = $1`,
        [userId],
      );
      await manager.query(`UPDATE event_ticket_tiers SET created_by = NULL WHERE created_by = $1`, [
        userId,
      ]);
      await manager.query(
        `UPDATE event_ticket_promo_codes SET created_by = NULL WHERE created_by = $1`,
        [userId],
      );
      return {
        orders: minorUnits(orders[0]?.n ?? null),
        payouts: minorUnits(payouts[0]?.n ?? null),
      };
    });
  }
}
