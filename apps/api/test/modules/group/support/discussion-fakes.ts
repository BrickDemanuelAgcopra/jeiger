/**
 * An in-memory `DiscussionStore` for P50's discussion tests, with the database
 * semantics the service relies on: replies cascade with their discussion, one
 * like and one follow per person, one open report per reporter per post. The
 * SQL is pinned against PostgreSQL in `community-content.integration.test.ts`.
 */

import type { CommunityReportStatus, DiscussionSort } from '@jeiger/contracts';

import type {
  GroupDiscussionReplyRow,
  GroupDiscussionReportRow,
  GroupDiscussionRow,
} from '../../../../src/modules/group/entities/group-discussion.entity.js';
import type {
  PostPatch,
  ReplyPatch,
} from '../../../../src/modules/group/discussions/discussion.store.js';

let sequence = 0;
const nextId = (prefix: string): string =>
  `${prefix}-0000-4000-8000-${String((sequence += 1)).padStart(12, '0')}`;

export class FakeDiscussionStore {
  readonly discussions = new Map<string, GroupDiscussionRow>();
  readonly replyRows = new Map<string, GroupDiscussionReplyRow>();
  readonly discussionLikes = new Set<string>();
  readonly replyLikes = new Set<string>();
  readonly follows = new Set<string>();
  readonly reports: GroupDiscussionReportRow[] = [];
  private clock = Date.parse('2026-09-10T10:00:00Z');

  private tick(): Date {
    this.clock += 60_000;
    return new Date(this.clock);
  }

  async transaction<T>(work: (manager: unknown) => Promise<T>): Promise<T> {
    return work({});
  }

  async findDiscussion(id: string) {
    return this.discussions.get(id);
  }

  async lockDiscussion(id: string) {
    return this.discussions.get(id);
  }

  async insertDiscussion(row: Pick<GroupDiscussionRow, 'groupId' | 'authorId' | 'title' | 'body'>) {
    const at = this.tick();
    const created: GroupDiscussionRow = {
      id: nextId('d1d1d1d1'),
      ...row,
      status: 'published',
      likeCount: 0,
      replyCount: 0,
      lockedAt: null,
      lockedBy: null,
      lastActivityAt: at,
      editedAt: null,
      removedBy: null,
      removalReason: null,
      createdAt: at,
      updatedAt: at,
    };
    this.discussions.set(created.id, created);
    return created;
  }

  async updateDiscussion(id: string, patch: PostPatch) {
    const row = this.discussions.get(id);
    if (row !== undefined) Object.assign(row, patch);
  }

  async deleteDiscussion(id: string) {
    this.discussions.delete(id);
    for (const reply of [...this.replyRows.values()].filter((row) => row.discussionId === id)) {
      this.replyRows.delete(reply.id);
    }
  }

  async board(
    groupId: string,
    options: {
      sort: DiscussionSort;
      limit: number;
      offset: number;
      hiddenAuthors: readonly string[];
    },
  ) {
    const key: Record<DiscussionSort, (row: GroupDiscussionRow) => number> = {
      activity: (row) => row.lastActivityAt.getTime(),
      newest: (row) => row.createdAt.getTime(),
      top: (row) => row.likeCount,
      most_replies: (row) => row.replyCount,
    };
    const rows = [...this.discussions.values()]
      .filter((row) => row.groupId === groupId)
      .filter((row) => row.authorId === null || !options.hiddenAuthors.includes(row.authorId))
      .toSorted(
        (a, b) =>
          key[options.sort](b) - key[options.sort](a) ||
          b.lastActivityAt.getTime() - a.lastActivityAt.getTime(),
      );
    return { rows: rows.slice(options.offset, options.offset + options.limit), total: rows.length };
  }

  async recountDiscussion(discussionId: string) {
    const row = this.discussions.get(discussionId);
    if (row === undefined) return;
    const published = [...this.replyRows.values()].filter(
      (reply) => reply.discussionId === discussionId && reply.status === 'published',
    );
    row.replyCount = published.length;
    const newest = Math.max(
      row.createdAt.getTime(),
      ...published.map((reply) => reply.createdAt.getTime()),
    );
    row.lastActivityAt = new Date(newest);
  }

  async findReply(id: string) {
    return this.replyRows.get(id);
  }

  async insertReply(
    row: Pick<
      GroupDiscussionReplyRow,
      'discussionId' | 'groupId' | 'parentReplyId' | 'authorId' | 'body'
    >,
  ) {
    const at = this.tick();
    const created: GroupDiscussionReplyRow = {
      id: nextId('e1e1e1e1'),
      ...row,
      status: 'published',
      likeCount: 0,
      editedAt: null,
      removedBy: null,
      removalReason: null,
      createdAt: at,
      updatedAt: at,
    };
    this.replyRows.set(created.id, created);
    return created;
  }

  async updateReply(id: string, patch: ReplyPatch) {
    const row = this.replyRows.get(id);
    if (row !== undefined) Object.assign(row, patch);
  }

  async deleteReply(id: string) {
    this.replyRows.delete(id);
    for (const child of [...this.replyRows.values()].filter((row) => row.parentReplyId === id)) {
      this.replyRows.delete(child.id);
    }
  }

  async hasChildReplies(replyId: string) {
    return [...this.replyRows.values()].some((row) => row.parentReplyId === replyId);
  }

  async hasReplies(discussionId: string) {
    return [...this.replyRows.values()].some((row) => row.discussionId === discussionId);
  }

  async replies(
    discussionId: string,
    options: { limit: number; offset: number; hiddenAuthors: readonly string[] },
  ) {
    const rows = [...this.replyRows.values()]
      .filter((row) => row.discussionId === discussionId)
      .filter((row) => row.authorId === null || !options.hiddenAuthors.includes(row.authorId))
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return { rows: rows.slice(options.offset, options.offset + options.limit), total: rows.length };
  }

  async likeDiscussion(id: string, userId: string) {
    const key = `${id}:${userId}`;
    if (this.discussionLikes.has(key)) return false;
    this.discussionLikes.add(key);
    return true;
  }

  async unlikeDiscussion(id: string, userId: string) {
    this.discussionLikes.delete(`${id}:${userId}`);
  }

  async likeReply(id: string, userId: string) {
    const key = `${id}:${userId}`;
    if (this.replyLikes.has(key)) return false;
    this.replyLikes.add(key);
    return true;
  }

  async unlikeReply(id: string, userId: string) {
    this.replyLikes.delete(`${id}:${userId}`);
  }

  async recountDiscussionLikes(id: string) {
    const count = [...this.discussionLikes].filter((key) => key.startsWith(`${id}:`)).length;
    const row = this.discussions.get(id);
    if (row !== undefined) row.likeCount = count;
    return count;
  }

  async recountReplyLikes(id: string) {
    const count = [...this.replyLikes].filter((key) => key.startsWith(`${id}:`)).length;
    const row = this.replyRows.get(id);
    if (row !== undefined) row.likeCount = count;
    return count;
  }

  async likedDiscussions(userId: string, ids: readonly string[]) {
    return new Set(ids.filter((id) => this.discussionLikes.has(`${id}:${userId}`)));
  }

  async likedReplies(userId: string, ids: readonly string[]) {
    return new Set(ids.filter((id) => this.replyLikes.has(`${id}:${userId}`)));
  }

  async follow(id: string, userId: string) {
    this.follows.add(`${id}:${userId}`);
  }

  async unfollow(id: string, userId: string) {
    this.follows.delete(`${id}:${userId}`);
  }

  async followedAmong(userId: string, ids: readonly string[]) {
    return new Set(ids.filter((id) => this.follows.has(`${id}:${userId}`)));
  }

  async followerIds(id: string) {
    return [...this.follows]
      .filter((key) => key.startsWith(`${id}:`))
      .map((key) => key.split(':')[1] as string);
  }

  async insertReport(
    report: Pick<
      GroupDiscussionReportRow,
      'groupId' | 'discussionId' | 'replyId' | 'reporterId' | 'reason' | 'note' | 'caseId'
    >,
  ) {
    const open = this.reports.some(
      (row) =>
        row.discussionId === report.discussionId &&
        row.replyId === report.replyId &&
        row.reporterId === report.reporterId &&
        row.status === 'open',
    );
    if (open) return false;
    this.reports.push({
      id: nextId('f1f1f1f1'),
      ...report,
      status: 'open',
      decidedBy: null,
      decidedAt: null,
      decisionReason: null,
      createdAt: this.tick(),
    });
    return true;
  }

  async openReports(groupId: string) {
    return this.reports.filter((row) => row.groupId === groupId && row.status === 'open');
  }

  async findReport(id: string) {
    return this.reports.find((row) => row.id === id);
  }

  async decideReports(
    where: { id: string } | { discussionId: string; replyId: string | null },
    decision: {
      status: Exclude<CommunityReportStatus, 'open'>;
      decidedBy: string | null;
      reason: string;
    },
  ) {
    let changed = 0;
    for (const row of this.reports) {
      const matches =
        'id' in where
          ? row.id === where.id
          : row.discussionId === where.discussionId && row.replyId === where.replyId;
      if (!matches || row.status !== 'open') continue;
      Object.assign(row, {
        status: decision.status,
        decidedBy: decision.decidedBy,
        decidedAt: new Date(),
        decisionReason: decision.reason,
      });
      changed += 1;
    }
    return changed;
  }

  async countsFor(groupId: string) {
    return {
      discussions: [...this.discussions.values()].filter(
        (row) => row.groupId === groupId && row.status === 'published',
      ).length,
      replies: [...this.replyRows.values()].filter(
        (row) => row.groupId === groupId && row.status === 'published',
      ).length,
    };
  }
}
