/**
 * Every read and write of `forum_threads` and `forum_replies` (P88b · `SOC-4`).
 * Nothing outside `forum/` calls it, and it reads no other module's table —
 * a thread's city and category are ids the service resolves through
 * `modules/geo` and `modules/taxonomy`.
 *
 * Counts are **recomputed, never incremented**, in the transaction that moved
 * them (P50), and every `UPDATE … RETURNING` goes through a CTE, because
 * `manager.query` hands back `[rows, affected]` for a bare one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull, Not, type EntityManager } from 'typeorm';
import type { CommunityPostStatus, ForumSort } from '@jeiger/contracts';

import { ForumReplyRow, ForumThreadRow } from '../entities/forum.entity.js';

export type ForumThreadPatch = Partial<
  Pick<
    ForumThreadRow,
    | 'title'
    | 'body'
    | 'status'
    | 'editedAt'
    | 'removedBy'
    | 'removalReason'
    | 'lockedAt'
    | 'lockedBy'
  >
>;

export type ForumReplyPatch = Partial<
  Pick<ForumReplyRow, 'body' | 'status' | 'editedAt' | 'removedBy' | 'removalReason'>
>;

export type ForumPostKind = 'thread' | 'reply';

export interface ForumBoardFilter {
  readonly cityId?: string | undefined;
  /** The category and its descendants (`forumCategoryScope`); absent means every category. */
  readonly categoryIds?: readonly string[] | undefined;
  readonly sort: ForumSort;
  readonly limit: number;
  readonly offset: number;
  readonly hiddenAuthors: readonly string[];
}

export interface ForumModerationFilter {
  readonly cityId?: string | undefined;
  readonly categoryId?: string | undefined;
  readonly statuses?: readonly CommunityPostStatus[] | undefined;
  readonly limit: number;
  readonly offset: number;
}

const ORDER: Record<ForumSort, [string, 'ASC' | 'DESC'][]> = {
  activity: [['thread.last_activity_at', 'DESC']],
  newest: [['thread.created_at', 'DESC']],
  most_replies: [
    ['thread.reply_count', 'DESC'],
    ['thread.last_activity_at', 'DESC'],
  ],
};

@Injectable()
export class ForumStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* ----------------------------------------------------------------- threads */

  async findThread(id: string, manager?: EntityManager): Promise<ForumThreadRow | undefined> {
    return (
      (await this.manager(manager).getRepository(ForumThreadRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async lockThread(id: string, manager: EntityManager): Promise<ForumThreadRow | undefined> {
    return (
      (await manager
        .getRepository(ForumThreadRow)
        .createQueryBuilder('thread')
        .setLock('pessimistic_write')
        .where('thread.id = :id', { id })
        .getOne()) ?? undefined
    );
  }

  async insertThread(
    row: Pick<ForumThreadRow, 'locationId' | 'categoryId' | 'authorId' | 'title' | 'body'>,
    manager: EntityManager,
  ): Promise<ForumThreadRow> {
    const repository = manager.getRepository(ForumThreadRow);
    return repository.save(
      repository.create({ ...row, status: 'published', lastActivityAt: new Date() }),
    );
  }

  async updateThread(id: string, patch: ForumThreadPatch, manager: EntityManager): Promise<void> {
    await manager.getRepository(ForumThreadRow).update({ id }, patch);
  }

  async deleteThread(id: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(ForumThreadRow).delete({ id });
  }

  /**
   * A board: published threads, and tombstones that still carry published
   * replies (`forumThreadListed`, restated as SQL).
   */
  async board(filter: ForumBoardFilter): Promise<{ rows: ForumThreadRow[]; total: number }> {
    const query = this.manager()
      .getRepository(ForumThreadRow)
      .createQueryBuilder('thread')
      .where("(thread.status = 'published' OR thread.reply_count > 0)");
    if (filter.cityId !== undefined) {
      query.andWhere('thread.location_id = :cityId', { cityId: filter.cityId });
    }
    if (filter.categoryIds !== undefined) {
      query.andWhere('thread.category_id IN (:...categoryIds)', {
        categoryIds: [...filter.categoryIds],
      });
    }
    if (filter.hiddenAuthors.length > 0) {
      query.andWhere('(thread.author_id IS NULL OR thread.author_id NOT IN (:...hidden))', {
        hidden: [...filter.hiddenAuthors],
      });
    }
    for (const [index, [column, direction]] of ORDER[filter.sort].entries()) {
      if (index === 0) query.orderBy(column, direction);
      else query.addOrderBy(column, direction);
    }
    const [rows, total] = await query
      .addOrderBy('thread.id', 'ASC')
      .skip(filter.offset)
      .take(filter.limit)
      .getManyAndCount();
    return { rows, total };
  }

  /** `reply_count` = published replies; `last_activity_at` = the newest of them, or the thread. */
  async recountThread(threadId: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE forum_threads t
          SET reply_count = (
                SELECT count(*)::int FROM forum_replies r
                 WHERE r.thread_id = t.id AND r.status = 'published'),
              last_activity_at = GREATEST(
                t.created_at,
                COALESCE((SELECT max(r.created_at) FROM forum_replies r
                           WHERE r.thread_id = t.id AND r.status = 'published'), t.created_at))
        WHERE t.id = $1`,
      [threadId],
    );
  }

  /* ----------------------------------------------------------------- replies */

  async findReply(id: string, manager?: EntityManager): Promise<ForumReplyRow | undefined> {
    return (
      (await this.manager(manager).getRepository(ForumReplyRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async insertReply(
    row: Pick<ForumReplyRow, 'threadId' | 'authorId' | 'body'>,
    manager: EntityManager,
  ): Promise<ForumReplyRow> {
    const repository = manager.getRepository(ForumReplyRow);
    return repository.save(repository.create({ ...row, status: 'published' }));
  }

  async updateReply(id: string, patch: ForumReplyPatch, manager: EntityManager): Promise<void> {
    await manager.getRepository(ForumReplyRow).update({ id }, patch);
  }

  async deleteReply(id: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(ForumReplyRow).delete({ id });
  }

  async hasReplies(threadId: string, manager: EntityManager): Promise<boolean> {
    return (await manager.getRepository(ForumReplyRow).count({ where: { threadId } })) > 0;
  }

  /** A thread's replies, oldest first. Tombstones stay in place so a conversation keeps its shape. */
  async replies(
    threadId: string,
    options: {
      readonly limit: number;
      readonly offset: number;
      readonly hiddenAuthors: readonly string[];
    },
  ): Promise<{ rows: ForumReplyRow[]; total: number }> {
    const query = this.manager()
      .getRepository(ForumReplyRow)
      .createQueryBuilder('reply')
      .where('reply.thread_id = :threadId', { threadId });
    if (options.hiddenAuthors.length > 0) {
      query.andWhere('(reply.author_id IS NULL OR reply.author_id NOT IN (:...hidden))', {
        hidden: [...options.hiddenAuthors],
      });
    }
    const [rows, total] = await query
      .orderBy('reply.created_at', 'ASC')
      .addOrderBy('reply.id', 'ASC')
      .skip(options.offset)
      .take(options.limit)
      .getManyAndCount();
    return { rows, total };
  }

  /* --------------------------------------------------------------- allowance */

  /**
   * Posts of one kind this account wrote since `since` — whatever became of
   * them — and the oldest of those, which is when the allowance next frees.
   */
  async writtenSince(
    kind: ForumPostKind,
    authorId: string,
    since: Date,
  ): Promise<{ readonly written: number; readonly oldest: Date | null }> {
    // Two literal statements rather than an interpolated table name.
    const rows: { written: number; oldest: Date | null }[] = await this.manager().query(
      kind === 'thread'
        ? `SELECT count(*)::int AS written, min(created_at) AS oldest
             FROM forum_threads WHERE author_id = $1 AND created_at > $2`
        : `SELECT count(*)::int AS written, min(created_at) AS oldest
             FROM forum_replies WHERE author_id = $1 AND created_at > $2`,
      [authorId, since],
    );
    const row = rows[0];
    return { written: row?.written ?? 0, oldest: row?.oldest ?? null };
  }

  /* -------------------------------------------------------------- moderation */

  /**
   * Take a post down: a bodiless tombstone with its reason. `null` when it was
   * already removed or does not exist, so a redelivered decision writes nothing.
   */
  async markRemoved(
    kind: ForumPostKind,
    id: string,
    removedBy: string | null,
    reason: string,
    manager: EntityManager,
  ): Promise<{ readonly threadId: string } | null> {
    const rows: { thread_id: string }[] =
      kind === 'thread'
        ? await manager.query(
            `WITH updated AS (
               UPDATE forum_threads
                  SET status = 'removed', title = NULL, body = NULL,
                      removed_by = $2, removal_reason = $3, updated_at = now()
                WHERE id = $1 AND status <> 'removed'
                RETURNING id AS thread_id
             )
             SELECT thread_id FROM updated`,
            [id, removedBy, reason],
          )
        : await manager.query(
            `WITH updated AS (
               UPDATE forum_replies
                  SET status = 'removed', body = NULL,
                      removed_by = $2, removal_reason = $3, updated_at = now()
                WHERE id = $1 AND status <> 'removed'
                RETURNING thread_id
             )
             SELECT thread_id FROM updated`,
            [id, removedBy, reason],
          );
    const row = rows[0];
    return row === undefined ? null : { threadId: row.thread_id };
  }

  async listForModeration(filter: ForumModerationFilter): Promise<ForumThreadRow[]> {
    return this.moderationQuery(filter)
      .orderBy('thread.last_activity_at', 'DESC')
      .addOrderBy('thread.id', 'ASC')
      .skip(filter.offset)
      .take(filter.limit)
      .getMany();
  }

  async countForModeration(filter: ForumModerationFilter): Promise<number> {
    return this.moderationQuery(filter).getCount();
  }

  private moderationQuery(filter: ForumModerationFilter) {
    const query = this.manager().getRepository(ForumThreadRow).createQueryBuilder('thread');
    if (filter.cityId !== undefined) {
      query.andWhere('thread.location_id = :cityId', { cityId: filter.cityId });
    }
    if (filter.categoryId !== undefined) {
      query.andWhere('thread.category_id = :categoryId', { categoryId: filter.categoryId });
    }
    if (filter.statuses !== undefined && filter.statuses.length > 0) {
      query.andWhere('thread.status IN (:...statuses)', { statuses: [...filter.statuses] });
    }
    return query;
  }

  /** Every reply to a thread, every status, for the moderation console. */
  async repliesForModeration(
    threadId: string,
    page: { readonly limit: number; readonly offset: number },
  ): Promise<{ rows: ForumReplyRow[]; total: number }> {
    const [rows, total] = await this.manager()
      .getRepository(ForumReplyRow)
      .findAndCount({
        where: { threadId },
        order: { createdAt: 'ASC', id: 'ASC' },
        skip: page.offset,
        take: page.limit,
      });
    return { rows, total };
  }

  /**
   * §19's "taxonomy" read: published threads per category and per city. Every
   * id a thread names, including one the taxonomy or geo no longer resolves —
   * that is the row a console most needs to show.
   */
  async taxonomyCounts(): Promise<{
    readonly categories: { readonly id: string; readonly threads: number }[];
    readonly cities: { readonly id: string; readonly threads: number }[];
  }> {
    const [categories, cities]: [
      { id: string; threads: number }[],
      { id: string; threads: number }[],
    ] = await Promise.all([
      this.manager().query(
        `SELECT category_id AS id, count(*) FILTER (WHERE status = 'published')::int AS threads
             FROM forum_threads GROUP BY category_id ORDER BY threads DESC, category_id`,
      ),
      this.manager().query(
        `SELECT location_id AS id, count(*) FILTER (WHERE status = 'published')::int AS threads
             FROM forum_threads GROUP BY location_id ORDER BY threads DESC, location_id`,
      ),
    ]);
    return { categories, cities };
  }

  /* ------------------------------------------------------------- data rights */

  async authoredThreads(userId: string): Promise<ForumThreadRow[]> {
    return this.manager()
      .getRepository(ForumThreadRow)
      .find({ where: { authorId: userId }, order: { createdAt: 'ASC' } });
  }

  async authoredReplies(userId: string): Promise<ForumReplyRow[]> {
    return this.manager()
      .getRepository(ForumReplyRow)
      .find({ where: { authorId: userId }, order: { createdAt: 'ASC' } });
  }

  /**
   * `AUTH-6`: the words and the author go, the threads stay — other people's
   * replies hang off them. Returns the threads whose counts must be recomputed.
   */
  async eraseAuthor(
    userId: string,
    manager: EntityManager,
  ): Promise<{ readonly threads: number; readonly replies: number; readonly touched: string[] }> {
    const replies = await manager
      .getRepository(ForumReplyRow)
      .find({ select: { threadId: true }, where: { authorId: userId } });
    const threads = await manager
      .getRepository(ForumThreadRow)
      .find({ select: { id: true }, where: { authorId: userId } });
    await manager.query(
      `UPDATE forum_replies
          SET author_id = NULL, body = NULL,
              status = CASE WHEN status = 'published' THEN 'deleted' ELSE status END
        WHERE author_id = $1`,
      [userId],
    );
    await manager.query(
      `UPDATE forum_threads
          SET author_id = NULL, body = NULL, title = NULL,
              status = CASE WHEN status = 'published' THEN 'deleted' ELSE status END
        WHERE author_id = $1`,
      [userId],
    );
    const touched = [
      ...new Set([...replies.map((row) => row.threadId), ...threads.map((row) => row.id)]),
    ];
    return { threads: threads.length, replies: replies.length, touched };
  }

  /** Moderation decisions a person made, kept without their id. */
  async forgetModerator(userId: string, manager: EntityManager): Promise<number> {
    // One after another: a transaction's manager is one connection.
    const threads = await manager
      .getRepository(ForumThreadRow)
      .update({ removedBy: userId, removalReason: Not(IsNull()) }, { removedBy: null });
    const replies = await manager
      .getRepository(ForumReplyRow)
      .update({ removedBy: userId, removalReason: Not(IsNull()) }, { removedBy: null });
    const locks = await manager
      .getRepository(ForumThreadRow)
      .update({ lockedBy: userId }, { lockedBy: null });
    return [threads, replies, locks].reduce((sum, result) => sum + (result.affected ?? 0), 0);
  }
}
