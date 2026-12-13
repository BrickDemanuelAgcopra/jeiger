/**
 * The gift rows, read and written (P76 · `HOME-5`; ADR-084).
 *
 * **Every status change is one method, `transition`**, which writes the new
 * status and its columns and appends the `gift_transitions` row in the
 * caller's transaction. The caller has locked the row first
 * (`findForUpdate`/`findByCodeHashForUpdate`), and it is the caller that asks
 * `canTransitionGift` — the store writes what it is told, the rule lives with
 * the decision.
 *
 * Money columns are narrowed updates, never a whole-entity `save()`: the
 * sealed contact columns are `select: false`, and a save of a loaded row would
 * write them back as `NULL`.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  CurrencyCode,
  GiftPayoutStatus,
  GiftRecipientKind,
  GiftStatus,
  GiftTransitionActor,
} from '@jeiger/contracts';

import { GiftRow, GiftTransitionRow } from './gift.entity.js';

export interface NewGift {
  readonly productId: string;
  readonly businessId: string;
  readonly productName: string;
  readonly businessName: string;
  readonly senderId: string;
  readonly recipientKind: GiftRecipientKind;
  readonly recipientUserId: string | null;
  readonly recipientEmail: { readonly envelope: Buffer; readonly index: string } | null;
  readonly recipientPhone: { readonly envelope: Buffer; readonly index: string } | null;
  readonly collectionId: string | null;
  readonly collectionItemId: string | null;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  readonly price: number;
  readonly giftFee: number;
  readonly commission: number;
  readonly commissionFeeScheduleId: string | null;
  /**
   * TASK-294: the combination sold and its label, written by name
   * (`gifts.variant_id`, `variant_label`) because `GiftRow` does not map them —
   * suites that hand-list the gift migrations keep loading it unchanged.
   */
  readonly variantId?: string;
  readonly variantLabel?: string;
}

/** The columns a transition may set beside `status`. */
export interface GiftPatch {
  readonly redeemCodeHash?: string | null;
  readonly codeIssuedAt?: Date | null;
  readonly expiresAt?: Date | null;
  readonly activatedAt?: Date;
  readonly redeemedAt?: Date;
  readonly redeemedBy?: string | null;
  readonly closedAt?: Date;
  readonly breakageAmount?: number;
  readonly payoutStatus?: GiftPayoutStatus;
  readonly payoutTransactionId?: string;
  readonly refundTransactionId?: string;
  readonly transactionId?: string;
}

export interface GiftActor {
  readonly type: GiftTransitionActor;
  readonly id: string | null;
}

export interface GiftListFilter {
  readonly status?: GiftStatus | undefined;
  readonly businessId?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

export interface GiftTotalsRow {
  readonly currency: CurrencyCode;
  readonly gmv: number;
  readonly breakage: number;
  readonly count: number;
}

const ADVISORY = `SELECT pg_advisory_xact_lock(hashtextextended('gift-sender:' || $1::text, 0))`;

@Injectable()
export class GiftStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /**
   * Serialise a sender's purchases, so the limits count what they claim to
   * (P44's rule: a rule that sums across rows locks before it counts).
   */
  async lockSender(manager: EntityManager, senderId: string): Promise<void> {
    await manager.query(ADVISORY, [senderId]);
  }

  async countSentSince(manager: EntityManager, senderId: string, since: Date): Promise<number> {
    const rows = await manager.query<{ n: string }[]>(
      `SELECT count(*)::text AS n FROM gifts
        WHERE sender_id = $1 AND created_at >= $2 AND status <> 'cancelled'`,
      [senderId, since],
    );
    return Number(rows[0]?.n ?? 0);
  }

  /**
   * Paid gifts still open. A `pending` one is left out: a checkout abandoned
   * before the card was confirmed never becomes a gift, and counting it would
   * let fifty abandoned sheets lock a sender out for good. The daily count
   * still includes it, which is the half that bounds abuse.
   */
  async countOpen(manager: EntityManager, senderId: string): Promise<number> {
    const rows = await manager.query<{ n: string }[]>(
      `SELECT count(*)::text AS n FROM gifts
        WHERE sender_id = $1 AND status IN ('active', 'disputed')`,
      [senderId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async insert(manager: EntityManager, gift: NewGift): Promise<GiftRow> {
    const repository = manager.getRepository(GiftRow);
    const inserted = await repository.insert({
      productId: gift.productId,
      businessId: gift.businessId,
      productName: gift.productName,
      businessName: gift.businessName,
      senderId: gift.senderId,
      recipientKind: gift.recipientKind,
      recipientUserId: gift.recipientUserId,
      recipientEmailEncrypted: gift.recipientEmail?.envelope ?? null,
      recipientEmailIndex: gift.recipientEmail?.index ?? null,
      recipientPhoneEncrypted: gift.recipientPhone?.envelope ?? null,
      recipientPhoneIndex: gift.recipientPhone?.index ?? null,
      collectionId: gift.collectionId,
      collectionItemId: gift.collectionItemId,
      currency: gift.currency,
      region: gift.region,
      priceAmount: String(gift.price),
      giftFeeAmount: String(gift.giftFee),
      commissionAmount: String(gift.commission),
      commissionFeeScheduleId: gift.commissionFeeScheduleId,
      status: 'pending',
    });
    const id = (inserted.identifiers[0] as { id: string }).id;
    if (gift.variantId !== undefined) {
      await manager.query(`UPDATE gifts SET variant_id = $2, variant_label = $3 WHERE id = $1`, [
        id,
        gift.variantId,
        gift.variantLabel ?? '',
      ]);
    }
    await this.appendTransition(
      manager,
      id,
      null,
      'pending',
      { type: 'user', id: gift.senderId },
      'purchase',
    );
    return repository.findOneByOrFail({ id });
  }

  /**
   * TASK-294 · the combination each gift was bought as ("Navy / M"), by gift
   * id; a gift of a product without variants is absent. By column name, like
   * the write: `GiftRow` maps neither column.
   */
  async variantLabels(
    giftIds: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, string>> {
    if (giftIds.length === 0) return new Map();
    const rows = (await (manager ?? this.dataSource.manager).query(
      `SELECT id, variant_label FROM gifts WHERE id = ANY($1::uuid[]) AND variant_label IS NOT NULL`,
      [giftIds],
    )) as { id: string; variant_label: string }[];
    return new Map(rows.map((row) => [row.id, row.variant_label]));
  }

  async findById(id: string, manager?: EntityManager): Promise<GiftRow | null> {
    return (manager ?? this.dataSource.manager).getRepository(GiftRow).findOneBy({ id });
  }

  async findForUpdate(manager: EntityManager, id: string): Promise<GiftRow | null> {
    return manager
      .getRepository(GiftRow)
      .createQueryBuilder('gift')
      .setLock('pessimistic_write')
      .where('gift.id = :id', { id })
      .getOne();
  }

  async findByTransactionForUpdate(
    manager: EntityManager,
    transactionId: string,
  ): Promise<GiftRow | null> {
    return manager
      .getRepository(GiftRow)
      .createQueryBuilder('gift')
      .setLock('pessimistic_write')
      .where('gift.transaction_id = :transactionId', { transactionId })
      .getOne();
  }

  async findByCodeHashForUpdate(manager: EntityManager, hash: string): Promise<GiftRow | null> {
    return manager
      .getRepository(GiftRow)
      .createQueryBuilder('gift')
      .setLock('pessimistic_write')
      .where('gift.redeem_code_hash = :hash', { hash })
      .getOne();
  }

  /** Cite the ledger row on a gift that has none yet (before any status move). */
  async attachTransaction(id: string, transactionId: string): Promise<void> {
    await this.dataSource
      .getRepository(GiftRow)
      .createQueryBuilder()
      .update()
      .set({ transactionId })
      .where('id = :id AND transaction_id IS NULL', { id })
      .execute();
  }

  /** Write a status and its columns, and append the log row. */
  async transition(
    manager: EntityManager,
    gift: GiftRow,
    to: GiftStatus,
    actor: GiftActor,
    reason: string,
    patch: GiftPatch = {},
  ): Promise<void> {
    await this.patch(manager, gift.id, { ...patch, status: to });
    await this.appendTransition(manager, gift.id, gift.status, to, actor, reason);
  }

  /** Columns that are not a status change (a rotated code, a payout outcome). */
  async patch(
    manager: EntityManager,
    id: string,
    patch: GiftPatch & { readonly status?: GiftStatus },
  ): Promise<void> {
    const set: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      set[key] = key === 'breakageAmount' ? String(value) : value;
    }
    if (Object.keys(set).length === 0) return;
    await manager
      .getRepository(GiftRow)
      .createQueryBuilder()
      .update()
      .set(set)
      .where('id = :id', { id })
      .execute();
  }

  async appendTransition(
    manager: EntityManager,
    giftId: string,
    from: GiftStatus | null,
    to: GiftStatus,
    actor: GiftActor,
    reason: string,
  ): Promise<void> {
    await manager.getRepository(GiftTransitionRow).insert({
      giftId,
      fromStatus: from,
      toStatus: to,
      actorType: actor.type,
      actorId: actor.id,
      reason,
    });
  }

  async transitionsOf(giftId: string): Promise<GiftTransitionRow[]> {
    return this.dataSource
      .getRepository(GiftTransitionRow)
      .find({ where: { giftId }, order: { at: 'ASC' } });
  }

  /** The sealed recipient columns, for the one notification that needs them. */
  async contactOf(
    id: string,
    manager?: EntityManager,
  ): Promise<{ readonly email: Buffer | null; readonly phone: Buffer | null }> {
    const rows = await (manager ?? this.dataSource.manager).query<
      { email: Buffer | null; phone: Buffer | null }[]
    >(
      `SELECT recipient_email_encrypted AS email, recipient_phone_encrypted AS phone
         FROM gifts WHERE id = $1`,
      [id],
    );
    return { email: rows[0]?.email ?? null, phone: rows[0]?.phone ?? null };
  }

  async listSent(senderId: string, limit: number): Promise<GiftRow[]> {
    return this.dataSource.getRepository(GiftRow).find({
      where: { senderId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  /** Received gifts; a pending or cancelled one was never sent, so it is not listed. */
  async listReceived(userId: string, limit: number): Promise<GiftRow[]> {
    return this.dataSource
      .getRepository(GiftRow)
      .createQueryBuilder('gift')
      .where('gift.recipient_user_id = :userId', { userId })
      .andWhere(`gift.status NOT IN ('pending', 'cancelled')`)
      .orderBy('gift.created_at', 'DESC')
      .take(limit)
      .getMany();
  }

  /** A business's gifts — every paid one; a pending purchase is not the business's yet. */
  async listForBusiness(filter: GiftListFilter & { readonly businessId: string }): Promise<{
    readonly items: GiftRow[];
    readonly total: number;
  }> {
    const query = this.dataSource
      .getRepository(GiftRow)
      .createQueryBuilder('gift')
      .where('gift.business_id = :businessId', { businessId: filter.businessId })
      .andWhere(`gift.status NOT IN ('pending', 'cancelled')`);
    if (filter.status !== undefined)
      query.andWhere('gift.status = :status', { status: filter.status });
    const [items, total] = await query
      .orderBy('gift.created_at', 'DESC')
      .skip(filter.offset)
      .take(filter.limit)
      .getManyAndCount();
    return { items, total };
  }

  async listAll(filter: GiftListFilter): Promise<{
    readonly items: GiftRow[];
    readonly total: number;
    readonly totals: GiftTotalsRow[];
  }> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.status !== undefined) {
      params.push(filter.status);
      where.push(`status = $${params.length}`);
    }
    if (filter.businessId !== undefined) {
      params.push(filter.businessId);
      where.push(`business_id = $${params.length}`);
    }
    const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`;

    const query = this.dataSource.getRepository(GiftRow).createQueryBuilder('gift');
    if (filter.status !== undefined)
      query.andWhere('gift.status = :status', { status: filter.status });
    if (filter.businessId !== undefined) {
      query.andWhere('gift.business_id = :businessId', { businessId: filter.businessId });
    }
    const [items, total] = await query
      .orderBy('gift.created_at', 'DESC')
      .skip(filter.offset)
      .take(filter.limit)
      .getManyAndCount();

    // GMV is what buyers paid for gifts that were paid for; breakage is what expiry kept.
    const totals = await this.dataSource.query<
      { currency: CurrencyCode; gmv: string; breakage: string; count: string }[]
    >(
      `SELECT currency,
              coalesce(sum(price_amount + gift_fee_amount)
                FILTER (WHERE status NOT IN ('pending', 'cancelled')), 0)::text AS gmv,
              coalesce(sum(breakage_amount), 0)::text AS breakage,
              count(*)::text AS count
         FROM gifts ${clause}
        GROUP BY currency
        ORDER BY currency`,
      params,
    );
    return {
      items,
      total,
      totals: totals.map((row) => ({
        currency: row.currency,
        gmv: Number(row.gmv),
        breakage: Number(row.breakage),
        count: Number(row.count),
      })),
    };
  }

  /** Active gifts past their expiry, for the sweep. */
  async dueForExpiry(now: Date, limit: number): Promise<string[]> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `SELECT id FROM gifts WHERE status = 'active' AND expires_at <= $1
        ORDER BY expires_at LIMIT $2`,
      [now, limit],
    );
    return rows.map((row) => row.id);
  }

  /**
   * `AUTH-6`: a gift is part of a financial record, so erasure unlinks rather
   * than deletes — the person's id from both ends, their sealed contact, and
   * the actor on the log.
   */
  async detach(userId: string): Promise<{ readonly sent: number; readonly received: number }> {
    return this.dataSource.transaction(async (manager) => {
      const sent = await manager.query<{ n: string }[]>(
        `WITH changed AS (
           UPDATE gifts SET sender_id = NULL, updated_at = now() WHERE sender_id = $1 RETURNING 1
         ) SELECT count(*)::text AS n FROM changed`,
        [userId],
      );
      const received = await manager.query<{ n: string }[]>(
        `WITH changed AS (
           UPDATE gifts SET recipient_user_id = NULL, updated_at = now()
            WHERE recipient_user_id = $1 RETURNING 1
         ) SELECT count(*)::text AS n FROM changed`,
        [userId],
      );
      await manager.query(`UPDATE gift_transitions SET actor_id = NULL WHERE actor_id = $1`, [
        userId,
      ]);
      return { sent: Number(sent[0]?.n ?? 0), received: Number(received[0]?.n ?? 0) };
    });
  }

  /** The export half: every gift the person sent or received. */
  async involving(userId: string): Promise<GiftRow[]> {
    return this.dataSource
      .getRepository(GiftRow)
      .createQueryBuilder('gift')
      .where('gift.sender_id = :userId OR gift.recipient_user_id = :userId', { userId })
      .orderBy('gift.created_at', 'DESC')
      .getMany();
  }
}
