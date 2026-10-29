/**
 * Every statement that touches `event_cohosts` (TASK-171 · `EVT-14`).
 *
 * The `EventDraftStore` arrangement: the repository where the ORM has an
 * expression for it, explicit SQL where it does not, every value a bind
 * parameter, and an optional `EntityManager` per call so the service can run
 * an invitation, an answer or a hand-over inside the transaction that holds
 * the event's row lock.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In } from 'typeorm';
import { LIVE_COHOST_STATUSES, type EventCohostStatus } from '@jeiger/contracts';

import { EventRow } from '../entities/event.entity.js';
import { EventCohostRow } from './event-cohost.entity.js';

/** A pending invitation with what the invitee's list shows about its event. */
export interface PendingCohostInvitation {
  readonly eventId: string;
  readonly eventTitle: string | null;
  readonly invitedBy: string | null;
  readonly invitedAt: Date;
}

@Injectable()
export class EventCohostStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async find(
    eventId: string,
    userId: string,
    manager?: EntityManager,
  ): Promise<EventCohostRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(EventCohostRow)
        .findOne({ where: { eventId, userId } })) ?? undefined
    );
  }

  /** Pending and accepted, oldest invitation first — the list the editors see. */
  async liveFor(eventId: string, manager?: EntityManager): Promise<EventCohostRow[]> {
    return this.manager(manager)
      .getRepository(EventCohostRow)
      .find({
        where: { eventId, status: In([...LIVE_COHOST_STATUSES]) },
        order: { invitedAt: 'ASC', userId: 'ASC' },
      });
  }

  async countLive(eventId: string, manager?: EntityManager): Promise<number> {
    return this.manager(manager)
      .getRepository(EventCohostRow)
      .count({ where: { eventId, status: In([...LIVE_COHOST_STATUSES]) } });
  }

  /** `EventAccess.canEdit`'s question. */
  async isAccepted(eventId: string, userId: string, manager?: EntityManager): Promise<boolean> {
    return (
      (await this.manager(manager)
        .getRepository(EventCohostRow)
        .count({ where: { eventId, userId, status: 'accepted' } })) > 0
    );
  }

  /** `EventAccess.canView`'s question: asked and not yet out. */
  async isLive(eventId: string, userId: string, manager?: EntityManager): Promise<boolean> {
    return (
      (await this.manager(manager)
        .getRepository(EventCohostRow)
        .count({ where: { eventId, userId, status: In([...LIVE_COHOST_STATUSES]) } })) > 0
    );
  }

  /**
   * A fresh invitation: a new row, or a declined/removed one made pending
   * again. Never touches a live row — the service refuses that first, and the
   * `WHERE` keeps a race from turning an accepted co-host back into pending.
   */
  async invite(
    row: { eventId: string; userId: string; invitedBy: string; at: Date },
    manager: EntityManager,
  ): Promise<boolean> {
    const result: unknown = await manager.query(
      `INSERT INTO event_cohosts (event_id, user_id, status, invited_by, invited_at, answered_at)
       VALUES ($1, $2, 'pending', $3, $4, NULL)
       ON CONFLICT (event_id, user_id) DO UPDATE
         SET status = 'pending', invited_by = EXCLUDED.invited_by,
             invited_at = EXCLUDED.invited_at, answered_at = NULL
         WHERE event_cohosts.status IN ('declined', 'removed')
       RETURNING user_id`,
      [row.eventId, row.userId, row.invitedBy, row.at],
    );
    return Array.isArray(result) && result.length === 1;
  }

  /** Moves one row from `from` to `to`, stamping `answered_at`. False when it was not in `from`. */
  async transition(
    key: { eventId: string; userId: string },
    from: readonly EventCohostStatus[],
    to: Exclude<EventCohostStatus, 'pending'>,
    at: Date,
    manager: EntityManager,
  ): Promise<boolean> {
    const result = await manager
      .getRepository(EventCohostRow)
      .update(
        { eventId: key.eventId, userId: key.userId, status: In([...from]) },
        { status: to, answeredAt: at },
      );
    return (result.affected ?? 0) === 1;
  }

  /**
   * The hand-over's two row changes, inside the caller's transaction: the new
   * creator's co-host row goes (they are the organizer now), and the old
   * creator becomes an accepted co-host.
   */
  async swapForHandover(
    row: { eventId: string; newCreatorId: string; oldCreatorId: string; at: Date },
    manager: EntityManager,
  ): Promise<void> {
    await manager
      .getRepository(EventCohostRow)
      .delete({ eventId: row.eventId, userId: row.newCreatorId });
    await manager.query(
      `INSERT INTO event_cohosts (event_id, user_id, status, invited_by, invited_at, answered_at)
       VALUES ($1, $2, 'accepted', $3, $4, $4)
       ON CONFLICT (event_id, user_id) DO UPDATE
         SET status = 'accepted', invited_by = EXCLUDED.invited_by,
             invited_at = EXCLUDED.invited_at, answered_at = EXCLUDED.answered_at`,
      [row.eventId, row.oldCreatorId, row.newCreatorId, row.at],
    );
  }

  /** What the caller is invited to and has not answered, newest first. */
  async pendingFor(userId: string, limit: number): Promise<PendingCohostInvitation[]> {
    const rows = await this.dataSource
      .getRepository(EventCohostRow)
      .createQueryBuilder('c')
      .innerJoin(EventRow, 'e', 'e.id = c.event_id')
      .select('c.event_id', 'eventId')
      .addSelect('e.title', 'eventTitle')
      .addSelect('c.invited_by', 'invitedBy')
      .addSelect('c.invited_at', 'invitedAt')
      .where('c.user_id = :userId', { userId })
      .andWhere(`c.status = 'pending'`)
      .andWhere(`e.status IN ('draft', 'published')`)
      .orderBy('c.invited_at', 'DESC')
      .limit(limit)
      .getRawMany<PendingCohostInvitation>();
    return rows.map((row) => ({
      eventId: row.eventId,
      eventTitle: row.eventTitle,
      invitedBy: row.invitedBy,
      invitedAt: new Date(row.invitedAt),
    }));
  }

  /**
   * Erasure: the account's own rows go, and the rows it invited stop naming
   * it — the people it asked keep co-hosting.
   */
  async eraseUser(userId: string, manager?: EntityManager): Promise<number> {
    const repository = this.manager(manager).getRepository(EventCohostRow);
    const removed = await repository.delete({ userId });
    await repository.update({ invitedBy: userId }, { invitedBy: null });
    return removed.affected ?? 0;
  }

  /** Export: the account's own rows. */
  async forUser(userId: string): Promise<EventCohostRow[]> {
    return this.dataSource
      .getRepository(EventCohostRow)
      .find({ where: { userId }, order: { invitedAt: 'ASC' } });
  }
}
