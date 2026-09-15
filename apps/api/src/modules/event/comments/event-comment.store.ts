/**
 * Every read and write of `event_comments`, `event_comment_likes`,
 * `event_comment_reports` and `event_chats`. Nothing outside this module calls
 * it, and the only other table it reads is this module's own `events` (for
 * retention's "ended before").
 *
 * **Counts are recomputed, never incremented** (`recountReplies`,
 * `recountLikes`) in the transaction that moved them — the content module's
 * aggregate rule, for its reason: an increment is wrong the first time a
 * transaction retries or a moderator removes a reply, and wrong silently.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Not, type EntityManager } from 'typeorm';
import type { CommunityReportStatus, EventCommentSort } from '@jeiger/contracts';

import {
  EventChatRow,
  EventCommentLikeRow,
  EventCommentReportRow,
  EventCommentRow,
} from '../entities/event-comment.entity.js';

export type NewEventComment = Pick<
  EventCommentRow,
  'eventId' | 'parentId' | 'rootId' | 'depth' | 'authorId' | 'body'
>;

export type EventCommentPatch = Partial<
  Pick<EventCommentRow, 'body' | 'status' | 'editedAt' | 'removedBy' | 'removalReason'>
>;

export interface CommentPage {
  readonly rows: EventCommentRow[];
  readonly total: number;
}

@Injectable()
export class EventCommentStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* ---------------------------------------------------------------- comments */

  async findById(id: string, manager?: EntityManager): Promise<EventCommentRow | undefined> {
    return (
      (await this.manager(manager).getRepository(EventCommentRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  /** The row locked for the rest of the transaction. */
  async findForUpdate(id: string, manager: EntityManager): Promise<EventCommentRow | undefined> {
    return (
      (await manager
        .getRepository(EventCommentRow)
        .createQueryBuilder('comment')
        .setLock('pessimistic_write')
        .where('comment.id = :id', { id })
        .getOne()) ?? undefined
    );
  }

  async insert(row: NewEventComment, manager: EntityManager): Promise<EventCommentRow> {
    const repository = manager.getRepository(EventCommentRow);
    return repository.save(repository.create({ ...row, status: 'published' }));
  }

  async update(id: string, patch: EventCommentPatch, manager: EntityManager): Promise<void> {
    await manager.getRepository(EventCommentRow).update({ id }, patch);
  }

  async delete(id: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(EventCommentRow).delete({ id });
  }

  /** Whether any reply, tombstone or not, hangs off this comment. */
  async hasReplies(id: string, manager: EntityManager): Promise<boolean> {
    return (await manager.getRepository(EventCommentRow).count({ where: { parentId: id } })) > 0;
  }

  /** A page of an event's top-level comments, leaving out these authors. */
  async topLevel(
    eventId: string,
    options: {
      readonly sort: EventCommentSort;
      readonly limit: number;
      readonly offset: number;
      readonly hiddenAuthors: readonly string[];
    },
  ): Promise<CommentPage> {
    const query = this.manager()
      .getRepository(EventCommentRow)
      .createQueryBuilder('comment')
      .where('comment.event_id = :eventId', { eventId })
      .andWhere('comment.parent_id IS NULL');
    if (options.hiddenAuthors.length > 0) {
      query.andWhere('(comment.author_id IS NULL OR comment.author_id NOT IN (:...hidden))', {
        hidden: options.hiddenAuthors,
      });
    }
    const [rows, total] = await query
      .orderBy('comment.created_at', options.sort === 'newest' ? 'DESC' : 'ASC')
      .addOrderBy('comment.id', 'ASC')
      .skip(options.offset)
      .take(options.limit)
      .getManyAndCount();
    return { rows, total };
  }

  /** A page of one comment's direct replies, oldest first. */
  async replies(
    parentId: string,
    options: {
      readonly limit: number;
      readonly offset: number;
      readonly hiddenAuthors: readonly string[];
    },
  ): Promise<CommentPage> {
    const query = this.manager()
      .getRepository(EventCommentRow)
      .createQueryBuilder('comment')
      .where('comment.parent_id = :parentId', { parentId });
    if (options.hiddenAuthors.length > 0) {
      query.andWhere('(comment.author_id IS NULL OR comment.author_id NOT IN (:...hidden))', {
        hidden: options.hiddenAuthors,
      });
    }
    const [rows, total] = await query
      .orderBy('comment.created_at', 'ASC')
      .addOrderBy('comment.id', 'ASC')
      .skip(options.offset)
      .take(options.limit)
      .getManyAndCount();
    return { rows, total };
  }

  /** `reply_count` = the parent's published direct replies. */
  async recountReplies(commentId: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE event_comments
          SET reply_count = (
            SELECT count(*)::int FROM event_comments child
             WHERE child.parent_id = $1 AND child.status = 'published'
          )
        WHERE id = $1`,
      [commentId],
    );
  }

  /* ------------------------------------------------------------------- likes */

  /** @returns whether a like was added (false when it already existed). */
  async like(commentId: string, userId: string, manager: EntityManager): Promise<boolean> {
    const result = await manager
      .getRepository(EventCommentLikeRow)
      .createQueryBuilder()
      .insert()
      .into(EventCommentLikeRow)
      .values({ commentId, userId })
      .orIgnore()
      .execute();
    return (result.raw as unknown[]).length > 0;
  }

  async unlike(commentId: string, userId: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(EventCommentLikeRow).delete({ commentId, userId });
  }

  /**
   * `like_count` recomputed, and returned. The `UPDATE … RETURNING` is wrapped in
   * a CTE so TypeORM hands back rows rather than `[rows, count]` (the
   * `BusinessStore` note).
   */
  async recountLikes(commentId: string, manager: EntityManager): Promise<number> {
    const rows: { like_count: number }[] = await manager.query(
      `WITH updated AS (
         UPDATE event_comments
            SET like_count = (SELECT count(*)::int FROM event_comment_likes WHERE comment_id = $1)
          WHERE id = $1
          RETURNING like_count
       )
       SELECT like_count FROM updated`,
      [commentId],
    );
    return rows[0]?.like_count ?? 0;
  }

  /** Of these comments, the ones this person liked. */
  async likedAmong(userId: string, commentIds: readonly string[]): Promise<Set<string>> {
    if (commentIds.length === 0) return new Set();
    const rows = await this.manager()
      .getRepository(EventCommentLikeRow)
      .find({ where: { userId, commentId: In([...commentIds]) } });
    return new Set(rows.map((row) => row.commentId));
  }

  /* ----------------------------------------------------------------- reports */

  /** @returns false when this person already has an open report on the comment. */
  async insertReport(
    report: Pick<
      EventCommentReportRow,
      'commentId' | 'eventId' | 'reporterId' | 'reason' | 'note' | 'caseId'
    >,
  ): Promise<boolean> {
    const result = await this.manager()
      .getRepository(EventCommentReportRow)
      .createQueryBuilder()
      .insert()
      .into(EventCommentReportRow)
      .values({ ...report, status: 'open' })
      .orIgnore()
      .execute();
    return (result.raw as unknown[]).length > 0;
  }

  async openReports(eventId: string, limit: number): Promise<EventCommentReportRow[]> {
    return this.manager()
      .getRepository(EventCommentReportRow)
      .find({ where: { eventId, status: 'open' }, order: { createdAt: 'ASC' }, take: limit });
  }

  async findReport(id: string): Promise<EventCommentReportRow | undefined> {
    return (
      (await this.manager().getRepository(EventCommentReportRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  /** Decide open reports: one by id, or every open one on a comment. */
  async decideReports(
    where: { readonly id: string } | { readonly commentId: string },
    decision: {
      readonly status: Exclude<CommunityReportStatus, 'open'>;
      readonly decidedBy: string | null;
      readonly reason: string;
    },
    manager: EntityManager,
  ): Promise<number> {
    const result = await manager.getRepository(EventCommentReportRow).update(
      { ...where, status: 'open' },
      {
        status: decision.status,
        decidedBy: decision.decidedBy,
        decidedAt: new Date(),
        decisionReason: decision.reason,
      },
    );
    return result.affected ?? 0;
  }

  /* ------------------------------------------------------------------- chats */

  async chatFor(eventId: string): Promise<EventChatRow | undefined> {
    return (
      (await this.manager().getRepository(EventChatRow).findOne({ where: { eventId } })) ??
      undefined
    );
  }

  async recordChat(eventId: string, conversationId: string): Promise<void> {
    await this.manager()
      .getRepository(EventChatRow)
      .createQueryBuilder()
      .insert()
      .into(EventChatRow)
      .values({ eventId, conversationId })
      .orIgnore()
      .execute();
  }

  async forgetChat(eventId: string): Promise<void> {
    await this.manager().getRepository(EventChatRow).delete({ eventId });
  }

  /* --------------------------------------------------------------- retention */

  /**
   * Events that ended at or before `cutoff` and still have comments (or, with
   * `table: 'event_chats'`, a chat). An event with no start never ended.
   */
  async endedWith(
    table: 'event_comments' | 'event_chats',
    cutoff: Date,
    limit: number,
  ): Promise<string[]> {
    const rows: { event_id: string }[] = await this.manager().query(
      `SELECT DISTINCT t.event_id
         FROM ${table === 'event_chats' ? 'event_chats' : 'event_comments'} t
         JOIN events e ON e.id = t.event_id
        WHERE e.starts_at IS NOT NULL
          AND e.starts_at + make_interval(mins => COALESCE(e.duration_min, 0)) <= $1
        ORDER BY t.event_id
        LIMIT $2`,
      [cutoff, limit],
    );
    return rows.map((row) => row.event_id);
  }

  /** Every comment on an event; replies go with their parents. */
  async deleteAllFor(eventId: string): Promise<number> {
    const result = await this.manager().getRepository(EventCommentRow).delete({ eventId });
    return result.affected ?? 0;
  }

  /* ------------------------------------------------------------ data rights */

  async authoredBy(userId: string): Promise<EventCommentRow[]> {
    return this.manager()
      .getRepository(EventCommentRow)
      .find({ where: { authorId: userId }, order: { createdAt: 'ASC' } });
  }

  async likesBy(userId: string, manager?: EntityManager): Promise<EventCommentLikeRow[]> {
    return this.manager(manager).getRepository(EventCommentLikeRow).find({ where: { userId } });
  }

  async reportsBy(userId: string): Promise<EventCommentReportRow[]> {
    return this.manager()
      .getRepository(EventCommentReportRow)
      .find({ where: { reporterId: userId }, order: { createdAt: 'ASC' } });
  }

  /**
   * `AUTH-6`: the person's words go, the thread's shape stays. Published
   * comments become `deleted` tombstones; removed ones keep their status and
   * reason (a moderator's record) but lose their author. Returns the rows
   * changed and the parents whose reply counts moved.
   */
  async anonymiseAuthor(
    userId: string,
    manager: EntityManager,
  ): Promise<{ readonly changed: number; readonly parents: string[] }> {
    const repository = manager.getRepository(EventCommentRow);
    const affected = await repository.find({
      select: { id: true, parentId: true },
      where: { authorId: userId },
    });
    await manager.query(
      `UPDATE event_comments
          SET author_id = NULL,
              body = NULL,
              status = CASE WHEN status = 'published' THEN 'deleted' ELSE status END
        WHERE author_id = $1`,
      [userId],
    );
    const parents = [
      ...new Set(affected.map((row) => row.parentId).filter((id): id is string => id !== null)),
    ];
    return { changed: affected.length, parents };
  }

  async deleteLikesBy(userId: string, manager: EntityManager): Promise<string[]> {
    const likes = await this.likesBy(userId, manager);
    await manager.getRepository(EventCommentLikeRow).delete({ userId });
    return likes.map((like) => like.commentId);
  }

  async deleteReportsBy(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager
      .getRepository(EventCommentReportRow)
      .delete({ reporterId: userId });
    return result.affected ?? 0;
  }

  /** Decisions a person made, kept without their id. */
  async forgetDecider(userId: string, manager: EntityManager): Promise<number> {
    const reports = await manager
      .getRepository(EventCommentReportRow)
      .update({ decidedBy: userId }, { decidedBy: null });
    const removals = await manager
      .getRepository(EventCommentRow)
      .update({ removedBy: userId, removalReason: Not(IsNull()) }, { removedBy: null });
    return (reports.affected ?? 0) + (removals.affected ?? 0);
  }
}
