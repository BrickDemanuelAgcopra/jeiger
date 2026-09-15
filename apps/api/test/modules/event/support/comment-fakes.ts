/**
 * In-memory stand-ins for P50's event content tests: a comment store with the
 * database's own semantics where the service relies on them (replies cascade
 * with their parent, one like per person, one open report per reporter), a
 * config store serving the catalogue's defaults, and a fixed-window Redis.
 *
 * The SQL itself is pinned against PostgreSQL in
 * `test/integration/community-content.integration.test.ts`.
 */

import { configKey, type CommunityReportStatus, type EventCommentSort } from '@jeiger/contracts';
import { vi } from 'vitest';

import type {
  EventChatRow,
  EventCommentLikeRow,
  EventCommentReportRow,
  EventCommentRow,
} from '../../../../src/modules/event/entities/event-comment.entity.js';
import type { EventRow } from '../../../../src/modules/event/entities/event.entity.js';
import type {
  EventCommentPatch,
  NewEventComment,
} from '../../../../src/modules/event/comments/event-comment.store.js';

let sequence = 0;
export const nextId = (prefix = 'c0c0c0c0'): string =>
  `${prefix}-0000-4000-8000-${String((sequence += 1)).padStart(12, '0')}`;

/** A `ConfigStore` serving these values, then the catalogue default; an undefaulted key throws. */
export function catalogueConfig(values: Record<string, unknown> = {}) {
  return {
    get: vi.fn(async (key: string) => {
      if (key in values) return values[key];
      const definition = configKey(key);
      if (definition?.default === undefined) throw new Error(`${key} has no value`);
      return definition.default;
    }),
  };
}

/** A Redis counter; `broken` makes every call throw. */
export function fakeRedis(options: { broken?: boolean } = {}) {
  const counts = new Map<string, number>();
  return {
    counts,
    incr: vi.fn(async (key: string) => {
      if (options.broken === true) throw new Error('redis down');
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return next;
    }),
    expire: vi.fn(async () => 1),
    pttl: vi.fn(async () => -1),
  };
}

export class FakeCommentStore {
  readonly comments = new Map<string, EventCommentRow>();
  readonly likes: EventCommentLikeRow[] = [];
  readonly reports: EventCommentReportRow[] = [];
  readonly chats = new Map<string, EventChatRow>();
  /** The events `endedWith` joins against. */
  events = new Map<string, EventRow>();
  private clock = Date.parse('2026-09-10T10:00:00Z');

  async transaction<T>(work: (manager: unknown) => Promise<T>): Promise<T> {
    return work({});
  }

  async findById(id: string): Promise<EventCommentRow | undefined> {
    const row = this.comments.get(id);
    return row === undefined ? undefined : { ...row };
  }

  async findForUpdate(id: string): Promise<EventCommentRow | undefined> {
    return this.findById(id);
  }

  async insert(row: NewEventComment): Promise<EventCommentRow> {
    this.clock += 1_000;
    const created: EventCommentRow = {
      id: nextId(),
      ...row,
      status: 'published',
      replyCount: 0,
      likeCount: 0,
      editedAt: null,
      removedBy: null,
      removalReason: null,
      createdAt: new Date(this.clock),
      updatedAt: new Date(this.clock),
    };
    this.comments.set(created.id, created);
    return { ...created };
  }

  async update(id: string, patch: EventCommentPatch): Promise<void> {
    const row = this.comments.get(id);
    if (row !== undefined) this.comments.set(id, { ...row, ...patch });
  }

  /** `ON DELETE CASCADE` on `parent_id`. */
  async delete(id: string): Promise<void> {
    const doomed = [id];
    for (let index = 0; index < doomed.length; index += 1) {
      const current = doomed[index];
      for (const row of this.comments.values()) {
        if (row.parentId === current) doomed.push(row.id);
      }
    }
    for (const doomedId of doomed) this.comments.delete(doomedId);
  }

  async hasReplies(id: string): Promise<boolean> {
    return [...this.comments.values()].some((row) => row.parentId === id);
  }

  async topLevel(
    eventId: string,
    options: {
      sort: EventCommentSort;
      limit: number;
      offset: number;
      hiddenAuthors: readonly string[];
    },
  ) {
    const rows = [...this.comments.values()]
      .filter((row) => row.eventId === eventId && row.parentId === null)
      .filter((row) => row.authorId === null || !options.hiddenAuthors.includes(row.authorId))
      .toSorted((a, b) =>
        options.sort === 'newest'
          ? b.createdAt.getTime() - a.createdAt.getTime()
          : a.createdAt.getTime() - b.createdAt.getTime(),
      );
    return { rows: rows.slice(options.offset, options.offset + options.limit), total: rows.length };
  }

  async replies(
    parentId: string,
    options: { limit: number; offset: number; hiddenAuthors: readonly string[] },
  ) {
    const rows = [...this.comments.values()]
      .filter((row) => row.parentId === parentId)
      .filter((row) => row.authorId === null || !options.hiddenAuthors.includes(row.authorId))
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return { rows: rows.slice(options.offset, options.offset + options.limit), total: rows.length };
  }

  async recountReplies(commentId: string): Promise<void> {
    const row = this.comments.get(commentId);
    if (row === undefined) return;
    row.replyCount = [...this.comments.values()].filter(
      (child) => child.parentId === commentId && child.status === 'published',
    ).length;
  }

  async like(commentId: string, userId: string): Promise<boolean> {
    if (this.likes.some((like) => like.commentId === commentId && like.userId === userId)) {
      return false;
    }
    this.likes.push({ commentId, userId, createdAt: new Date() });
    return true;
  }

  async unlike(commentId: string, userId: string): Promise<void> {
    const index = this.likes.findIndex(
      (like) => like.commentId === commentId && like.userId === userId,
    );
    if (index !== -1) this.likes.splice(index, 1);
  }

  async recountLikes(commentId: string): Promise<number> {
    const count = this.likes.filter((like) => like.commentId === commentId).length;
    const row = this.comments.get(commentId);
    if (row !== undefined) row.likeCount = count;
    return count;
  }

  async likedAmong(userId: string, ids: readonly string[]): Promise<Set<string>> {
    return new Set(
      this.likes
        .filter((like) => like.userId === userId && ids.includes(like.commentId))
        .map((like) => like.commentId),
    );
  }

  async insertReport(
    report: Pick<
      EventCommentReportRow,
      'commentId' | 'eventId' | 'reporterId' | 'reason' | 'note' | 'caseId'
    >,
  ): Promise<boolean> {
    const open = this.reports.some(
      (row) =>
        row.commentId === report.commentId &&
        row.reporterId === report.reporterId &&
        row.status === 'open',
    );
    if (open) return false;
    this.reports.push({
      id: nextId('a0a0a0a0'),
      ...report,
      status: 'open',
      decidedBy: null,
      decidedAt: null,
      decisionReason: null,
      createdAt: new Date(),
    });
    return true;
  }

  async openReports(eventId: string): Promise<EventCommentReportRow[]> {
    return this.reports.filter((row) => row.eventId === eventId && row.status === 'open');
  }

  async findReport(id: string): Promise<EventCommentReportRow | undefined> {
    return this.reports.find((row) => row.id === id);
  }

  async decideReports(
    where: { id: string } | { commentId: string },
    decision: {
      status: Exclude<CommunityReportStatus, 'open'>;
      decidedBy: string | null;
      reason: string;
    },
  ): Promise<number> {
    let changed = 0;
    for (const row of this.reports) {
      const matches = 'id' in where ? row.id === where.id : row.commentId === where.commentId;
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

  async chatFor(eventId: string): Promise<EventChatRow | undefined> {
    return this.chats.get(eventId);
  }

  async recordChat(eventId: string, conversationId: string): Promise<void> {
    if (!this.chats.has(eventId))
      this.chats.set(eventId, { eventId, conversationId, createdAt: new Date() });
  }

  async forgetChat(eventId: string): Promise<void> {
    this.chats.delete(eventId);
  }

  async endedWith(
    table: 'event_comments' | 'event_chats',
    cutoff: Date,
    limit: number,
  ): Promise<string[]> {
    const eventIds =
      table === 'event_chats'
        ? [...this.chats.keys()]
        : [...new Set([...this.comments.values()].map((row) => row.eventId))];
    return eventIds
      .filter((id) => {
        const event = this.events.get(id);
        if (event?.startsAt == null) return false;
        const ends = event.startsAt.getTime() + (event.durationMin ?? 0) * 60_000;
        return ends <= cutoff.getTime();
      })
      .toSorted()
      .slice(0, limit);
  }

  async deleteAllFor(eventId: string): Promise<number> {
    const doomed = [...this.comments.values()].filter((row) => row.eventId === eventId);
    for (const row of doomed) this.comments.delete(row.id);
    return doomed.length;
  }

  async authoredBy(userId: string): Promise<EventCommentRow[]> {
    return [...this.comments.values()].filter((row) => row.authorId === userId);
  }

  async likesBy(userId: string): Promise<EventCommentLikeRow[]> {
    return this.likes.filter((like) => like.userId === userId);
  }

  async reportsBy(userId: string): Promise<EventCommentReportRow[]> {
    return this.reports.filter((row) => row.reporterId === userId);
  }

  async anonymiseAuthor(userId: string) {
    const affected = [...this.comments.values()].filter((row) => row.authorId === userId);
    for (const row of affected) {
      row.authorId = null;
      row.body = null;
      if (row.status === 'published') row.status = 'deleted';
    }
    const parents = [
      ...new Set(affected.map((row) => row.parentId).filter((id): id is string => id !== null)),
    ];
    return { changed: affected.length, parents };
  }

  async deleteLikesBy(userId: string): Promise<string[]> {
    const mine = this.likes.filter((like) => like.userId === userId);
    for (const like of mine) this.likes.splice(this.likes.indexOf(like), 1);
    return mine.map((like) => like.commentId);
  }

  async deleteReportsBy(userId: string): Promise<number> {
    const mine = this.reports.filter((row) => row.reporterId === userId);
    for (const row of mine) this.reports.splice(this.reports.indexOf(row), 1);
    return mine.length;
  }

  async forgetDecider(userId: string): Promise<number> {
    let changed = 0;
    for (const row of this.reports) {
      if (row.decidedBy === userId) {
        row.decidedBy = null;
        changed += 1;
      }
    }
    for (const row of this.comments.values()) {
      if (row.removedBy === userId) {
        row.removedBy = null;
        changed += 1;
      }
    }
    return changed;
  }
}
