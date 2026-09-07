/**
 * The in-app inbox: the fourth channel's "provider", and the API behind
 * `/me/notifications`.
 *
 * A service rather than an adapter implementing `EmailProvider`'s shape, because
 * the inbox is not a transport: there is no vendor, no failure to fail over
 * from, and the write is a row in the same PostgreSQL the rest of the request
 * uses. Pretending otherwise would mean an interface whose `isConfigured()` is
 * always true and whose `messageId` is a primary key.
 *
 * **Delivery is idempotent by construction.** `(notification_id, user_id)` is
 * unique, so a redelivered BullMQ job — ADR-003 makes every consumer
 * at-least-once — writes nothing the second time and reports the row it already
 * wrote. Without that, a worker that died after sending and before acknowledging
 * would leave a duplicate in the user's inbox, which is the one channel where
 * duplicates are permanently visible.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThan, Repository } from 'typeorm';
import type { InboxItem, NotificationCategory } from '@jeiger/contracts';

import { InboxItemRow } from './entities/inbox-item.entity.js';

/** What the delivery pipeline hands the inbox. */
export interface InboxDelivery {
  readonly notificationId: string;
  readonly userId: string;
  readonly templateKey: string;
  readonly category: NotificationCategory;
  readonly title: string;
  readonly body: string;
  readonly linkWeb: string | null;
  readonly linkApp: string | null;
}

export interface InboxPage {
  readonly items: readonly InboxItem[];
  /** Total unread, so a client can render the badge without a second call. */
  readonly unread: number;
  /** `createdAt` of the last item, for the next page's `before`. */
  readonly nextCursor: string | null;
}

@Injectable()
export class InboxService {
  constructor(@InjectRepository(InboxItemRow) private readonly items: Repository<InboxItemRow>) {}

  /** Write one item, or do nothing if this notification already produced one. */
  async deliver(delivery: InboxDelivery): Promise<void> {
    await this.items
      .createQueryBuilder()
      .insert()
      .into(InboxItemRow)
      .values({
        notificationId: delivery.notificationId,
        userId: delivery.userId,
        templateKey: delivery.templateKey,
        category: delivery.category,
        title: delivery.title,
        body: delivery.body,
        linkWeb: delivery.linkWeb,
        linkApp: delivery.linkApp,
      })
      // The unique constraint is the idempotency; `orIgnore` turns a redelivery
      // into a no-op rather than a 23505 the processor would have to catch and
      // classify.
      .orIgnore()
      .execute();
  }

  /**
   * One page of a user's inbox, newest first.
   *
   * Keyset pagination on `created_at` rather than an offset: the inbox grows at
   * the top while a user is reading it, and `OFFSET 20` on a list that has
   * gained three rows shows three items twice.
   */
  async list(userId: string, limit: number, before?: Date): Promise<InboxPage> {
    const query = this.items
      .createQueryBuilder('item')
      .where('item.user_id = :userId', { userId })
      .orderBy('item.created_at', 'DESC')
      .addOrderBy('item.id', 'DESC')
      .take(limit);

    if (before !== undefined) {
      query.andWhere('item.created_at < :before', { before });
    }

    const [rows, unread] = await Promise.all([
      query.getMany(),
      // `IsNull()`, not `readAt: undefined`: TypeORM drops an `undefined`
      // condition entirely, which would count every item as unread.
      this.items.count({ where: { userId, readAt: IsNull() } }),
    ]);

    const last = rows.at(-1);
    return {
      items: rows.map((row) => toInboxItem(row)),
      unread,
      nextCursor: rows.length < limit || last === undefined ? null : last.createdAt.toISOString(),
    };
  }

  /**
   * Mark one item read.
   *
   * Scoped by `user_id` as well as by id, so a caller cannot mark another user's
   * item read by guessing a uuid. Returns false when nothing matched, which the
   * controller turns into a 404 — the same answer for "no such item" and "not
   * yours", so the endpoint is not an existence oracle.
   */
  async markRead(userId: string, id: string, at = new Date()): Promise<boolean> {
    const result = await this.items
      .createQueryBuilder()
      .update(InboxItemRow)
      .set({ readAt: at })
      .where('id = :id AND user_id = :userId AND read_at IS NULL', { id, userId })
      .execute();
    return (result.affected ?? 0) > 0;
  }

  /** Mark everything unread as read. Returns how many rows changed. */
  async markAllRead(userId: string, at = new Date()): Promise<number> {
    const result = await this.items
      .createQueryBuilder()
      .update(InboxItemRow)
      .set({ readAt: at })
      .where('user_id = :userId AND read_at IS NULL', { userId })
      .execute();
    return result.affected ?? 0;
  }

  /**
   * Delete read items older than the retention window
   * (`notification.inbox_retention_days`).
   *
   * Only *read* items: an unread notification is something the user has not seen
   * yet, and expiring it would make the product forget to tell them something.
   * Called by the sweep P89 schedules; exposed here because the table is this
   * module's.
   */
  async purgeReadBefore(cutoff: Date): Promise<number> {
    const result = await this.items.delete({ readAt: LessThan(cutoff) });
    return result.affected ?? 0;
  }
}

function toInboxItem(row: InboxItemRow): InboxItem {
  return {
    id: row.id,
    templateKey: row.templateKey,
    category: row.category,
    title: row.title,
    body: row.body,
    linkWeb: row.linkWeb,
    linkApp: row.linkApp,
    createdAt: row.createdAt.toISOString(),
    readAt: row.readAt === null ? null : row.readAt.toISOString(),
  };
}
