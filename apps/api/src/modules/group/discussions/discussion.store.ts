/**
 * Every read and write of `group_discussions`, `group_discussion_replies`, the
 * two like tables, `group_discussion_follows` and `group_discussion_reports`.
 * Nothing outside this module calls it, and it reads no other module's table.
 *
 * Counts are **recomputed, never incremented**, in the transaction that moved
 * them — the reason `EventCommentStore` gives.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Not, type EntityManager } from 'typeorm';
import type { CommunityReportStatus, DiscussionSort } from '@jeiger/contracts';

import {
  GroupDiscussionFollowRow,
  GroupDiscussionLikeRow,
  GroupDiscussionReplyLikeRow,
  GroupDiscussionReplyRow,
  GroupDiscussionReportRow,
  GroupDiscussionRow,
} from '../entities/group-discussion.entity.js';

export type PostPatch = Partial<
  Pick<
    GroupDiscussionRow,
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

export type ReplyPatch = Partial<
  Pick<GroupDiscussionReplyRow, 'body' | 'status' | 'editedAt' | 'removedBy' | 'removalReason'>
>;

const ORDER: Record<DiscussionSort, [string, 'ASC' | 'DESC'][]> = {
  activity: [['discussion.last_activity_at', 'DESC']],
  newest: [['discussion.created_at', 'DESC']],
  top: [
    ['discussion.like_count', 'DESC'],
    ['discussion.last_activity_at', 'DESC'],
  ],
  most_replies: [
    ['discussion.reply_count', 'DESC'],
    ['discussion.last_activity_at', 'DESC'],
  ],
};

@Injectable()
export class DiscussionStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* ------------------------------------------------------------- discussions */

  async findDiscussion(
    id: string,
    manager?: EntityManager,
  ): Promise<GroupDiscussionRow | undefined> {
    return (
      (await this.manager(manager).getRepository(GroupDiscussionRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async lockDiscussion(
    id: string,
    manager: EntityManager,
  ): Promise<GroupDiscussionRow | undefined> {
    return (
      (await manager
        .getRepository(GroupDiscussionRow)
        .createQueryBuilder('discussion')
        .setLock('pessimistic_write')
        .where('discussion.id = :id', { id })
        .getOne()) ?? undefined
    );
  }

  async insertDiscussion(
    row: Pick<GroupDiscussionRow, 'groupId' | 'authorId' | 'title' | 'body'>,
    manager: EntityManager,
  ): Promise<GroupDiscussionRow> {
    const repository = manager.getRepository(GroupDiscussionRow);
    return repository.save(
      repository.create({ ...row, status: 'published', lastActivityAt: new Date() }),
    );
  }

  async updateDiscussion(id: string, patch: PostPatch, manager: EntityManager): Promise<void> {
    await manager.getRepository(GroupDiscussionRow).update({ id }, patch);
  }

  async deleteDiscussion(id: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(GroupDiscussionRow).delete({ id });
  }

  async board(
    groupId: string,
    options: {
      readonly sort: DiscussionSort;
      readonly limit: number;
      readonly offset: number;
      readonly hiddenAuthors: readonly string[];
    },
  ): Promise<{ rows: GroupDiscussionRow[]; total: number }> {
    const query = this.manager()
      .getRepository(GroupDiscussionRow)
      .createQueryBuilder('discussion')
      .where('discussion.group_id = :groupId', { groupId });
    if (options.hiddenAuthors.length > 0) {
      query.andWhere('(discussion.author_id IS NULL OR discussion.author_id NOT IN (:...hidden))', {
        hidden: options.hiddenAuthors,
      });
    }
    for (const [index, [column, direction]] of ORDER[options.sort].entries()) {
      if (index === 0) query.orderBy(column, direction);
      else query.addOrderBy(column, direction);
    }
    const [rows, total] = await query
      .addOrderBy('discussion.id', 'ASC')
      .skip(options.offset)
      .take(options.limit)
      .getManyAndCount();
    return { rows, total };
  }

  /** `reply_count` = published replies; `last_activity_at` = the newest reply, or the post. */
  async recountDiscussion(discussionId: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE group_discussions d
          SET reply_count = (
                SELECT count(*)::int FROM group_discussion_replies r
                 WHERE r.discussion_id = d.id AND r.status = 'published'),
              last_activity_at = GREATEST(
                d.created_at,
                COALESCE((SELECT max(r.created_at) FROM group_discussion_replies r
                           WHERE r.discussion_id = d.id AND r.status = 'published'), d.created_at))
        WHERE d.id = $1`,
      [discussionId],
    );
  }

  /* ----------------------------------------------------------------- replies */

  async findReply(
    id: string,
    manager?: EntityManager,
  ): Promise<GroupDiscussionReplyRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(GroupDiscussionReplyRow)
        .findOne({ where: { id } })) ?? undefined
    );
  }

  async insertReply(
    row: Pick<
      GroupDiscussionReplyRow,
      'discussionId' | 'groupId' | 'parentReplyId' | 'authorId' | 'body'
    >,
    manager: EntityManager,
  ): Promise<GroupDiscussionReplyRow> {
    const repository = manager.getRepository(GroupDiscussionReplyRow);
    return repository.save(repository.create({ ...row, status: 'published' }));
  }

  async updateReply(id: string, patch: ReplyPatch, manager: EntityManager): Promise<void> {
    await manager.getRepository(GroupDiscussionReplyRow).update({ id }, patch);
  }

  async deleteReply(id: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(GroupDiscussionReplyRow).delete({ id });
  }

  async hasChildReplies(replyId: string, manager: EntityManager): Promise<boolean> {
    return (
      (await manager
        .getRepository(GroupDiscussionReplyRow)
        .count({ where: { parentReplyId: replyId } })) > 0
    );
  }

  async hasReplies(discussionId: string, manager: EntityManager): Promise<boolean> {
    return (
      (await manager.getRepository(GroupDiscussionReplyRow).count({ where: { discussionId } })) > 0
    );
  }

  async replies(
    discussionId: string,
    options: {
      readonly limit: number;
      readonly offset: number;
      readonly hiddenAuthors: readonly string[];
    },
  ): Promise<{ rows: GroupDiscussionReplyRow[]; total: number }> {
    const query = this.manager()
      .getRepository(GroupDiscussionReplyRow)
      .createQueryBuilder('reply')
      .where('reply.discussion_id = :discussionId', { discussionId });
    if (options.hiddenAuthors.length > 0) {
      query.andWhere('(reply.author_id IS NULL OR reply.author_id NOT IN (:...hidden))', {
        hidden: options.hiddenAuthors,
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

  /* ------------------------------------------------------------ likes, follows */

  async likeDiscussion(
    discussionId: string,
    userId: string,
    manager: EntityManager,
  ): Promise<boolean> {
    const result = await manager
      .getRepository(GroupDiscussionLikeRow)
      .createQueryBuilder()
      .insert()
      .into(GroupDiscussionLikeRow)
      .values({ discussionId, userId })
      .orIgnore()
      .execute();
    return (result.raw as unknown[]).length > 0;
  }

  async unlikeDiscussion(
    discussionId: string,
    userId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.getRepository(GroupDiscussionLikeRow).delete({ discussionId, userId });
  }

  async likeReply(replyId: string, userId: string, manager: EntityManager): Promise<boolean> {
    const result = await manager
      .getRepository(GroupDiscussionReplyLikeRow)
      .createQueryBuilder()
      .insert()
      .into(GroupDiscussionReplyLikeRow)
      .values({ replyId, userId })
      .orIgnore()
      .execute();
    return (result.raw as unknown[]).length > 0;
  }

  async unlikeReply(replyId: string, userId: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(GroupDiscussionReplyLikeRow).delete({ replyId, userId });
  }

  async recountDiscussionLikes(discussionId: string, manager: EntityManager): Promise<number> {
    const rows: { like_count: number }[] = await manager.query(
      `WITH updated AS (
         UPDATE group_discussions
            SET like_count = (SELECT count(*)::int FROM group_discussion_likes WHERE discussion_id = $1)
          WHERE id = $1
          RETURNING like_count
       )
       SELECT like_count FROM updated`,
      [discussionId],
    );
    return rows[0]?.like_count ?? 0;
  }

  async recountReplyLikes(replyId: string, manager: EntityManager): Promise<number> {
    const rows: { like_count: number }[] = await manager.query(
      `WITH updated AS (
         UPDATE group_discussion_replies
            SET like_count = (SELECT count(*)::int FROM group_discussion_reply_likes WHERE reply_id = $1)
          WHERE id = $1
          RETURNING like_count
       )
       SELECT like_count FROM updated`,
      [replyId],
    );
    return rows[0]?.like_count ?? 0;
  }

  async likedDiscussions(userId: string, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.manager()
      .getRepository(GroupDiscussionLikeRow)
      .find({ where: { userId, discussionId: In([...ids]) } });
    return new Set(rows.map((row) => row.discussionId));
  }

  async likedReplies(userId: string, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.manager()
      .getRepository(GroupDiscussionReplyLikeRow)
      .find({ where: { userId, replyId: In([...ids]) } });
    return new Set(rows.map((row) => row.replyId));
  }

  async follow(discussionId: string, userId: string, manager?: EntityManager): Promise<void> {
    await this.manager(manager)
      .getRepository(GroupDiscussionFollowRow)
      .createQueryBuilder()
      .insert()
      .into(GroupDiscussionFollowRow)
      .values({ discussionId, userId })
      .orIgnore()
      .execute();
  }

  async unfollow(discussionId: string, userId: string): Promise<void> {
    await this.manager().getRepository(GroupDiscussionFollowRow).delete({ discussionId, userId });
  }

  async followedAmong(userId: string, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.manager()
      .getRepository(GroupDiscussionFollowRow)
      .find({ where: { userId, discussionId: In([...ids]) } });
    return new Set(rows.map((row) => row.discussionId));
  }

  async followerIds(discussionId: string): Promise<string[]> {
    const rows = await this.manager()
      .getRepository(GroupDiscussionFollowRow)
      .find({ where: { discussionId }, order: { createdAt: 'ASC' } });
    return rows.map((row) => row.userId);
  }

  /* ----------------------------------------------------------------- reports */

  async insertReport(
    report: Pick<
      GroupDiscussionReportRow,
      'groupId' | 'discussionId' | 'replyId' | 'reporterId' | 'reason' | 'note' | 'caseId'
    >,
  ): Promise<boolean> {
    const result = await this.manager()
      .getRepository(GroupDiscussionReportRow)
      .createQueryBuilder()
      .insert()
      .into(GroupDiscussionReportRow)
      .values({ ...report, status: 'open' })
      .orIgnore()
      .execute();
    return (result.raw as unknown[]).length > 0;
  }

  async openReports(groupId: string, limit: number): Promise<GroupDiscussionReportRow[]> {
    return this.manager()
      .getRepository(GroupDiscussionReportRow)
      .find({ where: { groupId, status: 'open' }, order: { createdAt: 'ASC' }, take: limit });
  }

  async findReport(id: string): Promise<GroupDiscussionReportRow | undefined> {
    return (
      (await this.manager().getRepository(GroupDiscussionReportRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  /** Decide open reports: one by id, or every open one on a post. */
  async decideReports(
    where:
      { readonly id: string } | { readonly discussionId: string; readonly replyId: string | null },
    decision: {
      readonly status: Exclude<CommunityReportStatus, 'open'>;
      readonly decidedBy: string | null;
      readonly reason: string;
    },
    manager: EntityManager,
  ): Promise<number> {
    const criteria =
      'id' in where
        ? { id: where.id, status: 'open' as const }
        : {
            discussionId: where.discussionId,
            replyId: where.replyId === null ? IsNull() : where.replyId,
            status: 'open' as const,
          };
    const result = await manager.getRepository(GroupDiscussionReportRow).update(criteria, {
      status: decision.status,
      decidedBy: decision.decidedBy,
      decidedAt: new Date(),
      decisionReason: decision.reason,
    });
    return result.affected ?? 0;
  }

  /* -------------------------------------------------------------- statistics */

  async countsFor(groupId: string): Promise<{ discussions: number; replies: number }> {
    const rows: { discussions: number; replies: number }[] = await this.manager().query(
      `SELECT
         (SELECT count(*)::int FROM group_discussions
           WHERE group_id = $1 AND status = 'published') AS discussions,
         (SELECT count(*)::int FROM group_discussion_replies
           WHERE group_id = $1 AND status = 'published') AS replies`,
      [groupId],
    );
    return rows[0] ?? { discussions: 0, replies: 0 };
  }

  /* ------------------------------------------------------------ data rights */

  async authoredDiscussions(userId: string): Promise<GroupDiscussionRow[]> {
    return this.manager()
      .getRepository(GroupDiscussionRow)
      .find({ where: { authorId: userId }, order: { createdAt: 'ASC' } });
  }

  async authoredReplies(userId: string): Promise<GroupDiscussionReplyRow[]> {
    return this.manager()
      .getRepository(GroupDiscussionReplyRow)
      .find({ where: { authorId: userId }, order: { createdAt: 'ASC' } });
  }

  async followsBy(userId: string): Promise<GroupDiscussionFollowRow[]> {
    return this.manager().getRepository(GroupDiscussionFollowRow).find({ where: { userId } });
  }

  async reportsBy(userId: string): Promise<GroupDiscussionReportRow[]> {
    return this.manager()
      .getRepository(GroupDiscussionReportRow)
      .find({ where: { reporterId: userId }, order: { createdAt: 'ASC' } });
  }

  /**
   * `AUTH-6`: the words and the author go, the thread stays. Returns the
   * discussions whose counts must be recomputed.
   */
  async eraseAuthor(
    userId: string,
    manager: EntityManager,
  ): Promise<{
    readonly discussions: number;
    readonly replies: number;
    readonly touched: string[];
  }> {
    const replies = await manager
      .getRepository(GroupDiscussionReplyRow)
      .find({ select: { discussionId: true }, where: { authorId: userId } });
    const discussions = await manager
      .getRepository(GroupDiscussionRow)
      .find({ select: { id: true }, where: { authorId: userId } });
    await manager.query(
      `UPDATE group_discussion_replies
          SET author_id = NULL, body = NULL,
              status = CASE WHEN status = 'published' THEN 'deleted' ELSE status END
        WHERE author_id = $1`,
      [userId],
    );
    await manager.query(
      `UPDATE group_discussions
          SET author_id = NULL, body = NULL, title = NULL,
              status = CASE WHEN status = 'published' THEN 'deleted' ELSE status END
        WHERE author_id = $1`,
      [userId],
    );
    const touched = [
      ...new Set([...replies.map((row) => row.discussionId), ...discussions.map((row) => row.id)]),
    ];
    return { discussions: discussions.length, replies: replies.length, touched };
  }

  async eraseEngagement(
    userId: string,
    manager: EntityManager,
  ): Promise<{
    readonly likes: number;
    readonly follows: number;
    readonly reports: number;
    readonly likedDiscussions: string[];
    readonly likedReplies: string[];
  }> {
    const likedDiscussions = (
      await manager.getRepository(GroupDiscussionLikeRow).find({ where: { userId } })
    ).map((row) => row.discussionId);
    const likedReplies = (
      await manager.getRepository(GroupDiscussionReplyLikeRow).find({ where: { userId } })
    ).map((row) => row.replyId);
    await manager.getRepository(GroupDiscussionLikeRow).delete({ userId });
    await manager.getRepository(GroupDiscussionReplyLikeRow).delete({ userId });
    const follows = await manager.getRepository(GroupDiscussionFollowRow).delete({ userId });
    const reports = await manager
      .getRepository(GroupDiscussionReportRow)
      .delete({ reporterId: userId });
    return {
      likes: likedDiscussions.length + likedReplies.length,
      follows: follows.affected ?? 0,
      reports: reports.affected ?? 0,
      likedDiscussions,
      likedReplies,
    };
  }

  /** Moderation decisions a person made, kept without their id. */
  async forgetModerator(userId: string, manager: EntityManager): Promise<number> {
    // One after another: a transaction's manager is one connection.
    const reports = await manager
      .getRepository(GroupDiscussionReportRow)
      .update({ decidedBy: userId }, { decidedBy: null });
    const discussions = await manager
      .getRepository(GroupDiscussionRow)
      .update({ removedBy: userId, removalReason: Not(IsNull()) }, { removedBy: null });
    const replies = await manager
      .getRepository(GroupDiscussionReplyRow)
      .update({ removedBy: userId, removalReason: Not(IsNull()) }, { removedBy: null });
    const locks = await manager
      .getRepository(GroupDiscussionRow)
      .update({ lockedBy: userId }, { lockedBy: null });
    return [reports, discussions, replies, locks].reduce(
      (sum, result) => sum + (result.affected ?? 0),
      0,
    );
  }
}
