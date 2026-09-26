/**
 * In-memory stand-ins for what `social/forum/` reaches (P88b).
 *
 * `FakeForumStore` is **strict** about the properties the real schema holds —
 * the tombstone rule on both tables, the removal-carries-a-reason rule, the
 * recomputed `reply_count` — so a test cannot pass on a write the database
 * would refuse (`FakeQaStore`'s posture). The integration suite covers the SQL.
 */

import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { CONFIG_KEYS, type ForumSort } from '@jeiger/contracts';

import type {
  ForumReplyRow,
  ForumThreadRow,
} from '../../../../src/modules/social/entities/forum.entity.js';
import type {
  ForumBoardFilter,
  ForumPostKind,
  ForumReplyPatch,
  ForumThreadPatch,
} from '../../../../src/modules/social/forum/forum.store.js';

export const AUTHOR = '11111111-1111-4111-8111-111111111111';
export const READER = '22222222-2222-4222-8222-222222222222';
export const MODERATOR = '33333333-3333-4333-8333-333333333333';
export const BLOCKED = '44444444-4444-4444-8444-444444444444';

export const COUNTRY_ID = 'c0000000-0000-4000-8000-000000000001';
export const CITY = 'c0000000-0000-4000-8000-000000000002';
export const OTHER_CITY = 'c0000000-0000-4000-8000-000000000003';
export const STATE = 'c0000000-0000-4000-8000-000000000004';
export const CLOSED_CITY = 'c0000000-0000-4000-8000-000000000005';

export const FOOD = 'ca000000-0000-4000-8000-000000000001';
export const ITALIAN = 'ca000000-0000-4000-8000-000000000002';
export const NIGHTLIFE = 'ca000000-0000-4000-8000-000000000003';
export const RETIRED = 'ca000000-0000-4000-8000-000000000004';

const DAY_MS = 86_400_000;

function assertThreadInvariants(row: ForumThreadRow): void {
  const published = row.status === 'published';
  if (published !== (row.title !== null && row.body !== null)) {
    throw new Error('forum_threads_tombstone_check');
  }
  if (!published && (row.title !== null || row.body !== null)) {
    throw new Error('forum_threads_untitled_tombstone_check');
  }
  if ((row.status === 'removed') !== (row.removalReason !== null)) {
    throw new Error('forum_threads_removal_check');
  }
  if (row.replyCount < 0) throw new Error('forum_threads_reply_count_check');
}

function assertReplyInvariants(row: ForumReplyRow): void {
  if ((row.status === 'published') !== (row.body !== null)) {
    throw new Error('forum_replies_tombstone_check');
  }
  if ((row.status === 'removed') !== (row.removalReason !== null)) {
    throw new Error('forum_replies_removal_check');
  }
}

export class FakeForumStore {
  readonly threads = new Map<string, ForumThreadRow>();
  readonly replyRows = new Map<string, ForumReplyRow>();
  /** Every lock taken, in order — so a test can see the parent is locked first. */
  readonly locks: string[] = [];
  private tick = 0;
  /**
   * An hour before the store was made. Relative to the real clock, because
   * `ForumService` measures "the last day" from `Date.now()`: a fixed date here
   * made the daily-allowance test start failing the day after it was written
   * (found at TASK-091b).
   */
  private readonly origin = Date.now() - 3_600_000;

  /** A strictly increasing clock, so ordering by time is deterministic. */
  private now(): Date {
    this.tick += 1;
    return new Date(this.origin + this.tick * 1000);
  }

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    // All-or-nothing, like the real one: a throw restores both maps.
    const threads = new Map([...this.threads].map(([id, row]) => [id, { ...row }]));
    const replies = new Map([...this.replyRows].map(([id, row]) => [id, { ...row }]));
    try {
      return await work({} as never);
    } catch (error) {
      this.threads.clear();
      for (const [id, row] of threads) this.threads.set(id, row);
      this.replyRows.clear();
      for (const [id, row] of replies) this.replyRows.set(id, row);
      throw error;
    }
  }

  async findThread(id: string): Promise<ForumThreadRow | undefined> {
    const row = this.threads.get(id);
    return row === undefined ? undefined : { ...row };
  }

  async lockThread(id: string): Promise<ForumThreadRow | undefined> {
    this.locks.push(id);
    return this.findThread(id);
  }

  async insertThread(
    row: Pick<ForumThreadRow, 'locationId' | 'categoryId' | 'authorId' | 'title' | 'body'>,
  ): Promise<ForumThreadRow> {
    const at = this.now();
    const thread: ForumThreadRow = {
      id: randomUUID(),
      ...row,
      status: 'published',
      replyCount: 0,
      lastActivityAt: at,
      lockedAt: null,
      lockedBy: null,
      editedAt: null,
      removedBy: null,
      removalReason: null,
      createdAt: at,
      updatedAt: at,
    };
    assertThreadInvariants(thread);
    this.threads.set(thread.id, thread);
    return { ...thread };
  }

  async updateThread(id: string, patch: ForumThreadPatch): Promise<void> {
    const row = this.threads.get(id);
    if (row === undefined) return;
    const next = { ...row, ...patch };
    assertThreadInvariants(next);
    this.threads.set(id, next);
  }

  async deleteThread(id: string): Promise<void> {
    this.threads.delete(id);
    for (const [replyId, reply] of this.replyRows) {
      if (reply.threadId === id) this.replyRows.delete(replyId);
    }
  }

  async board(filter: ForumBoardFilter): Promise<{ rows: ForumThreadRow[]; total: number }> {
    const order: Record<ForumSort, (a: ForumThreadRow, b: ForumThreadRow) => number> = {
      activity: (a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime(),
      newest: (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      most_replies: (a, b) =>
        b.replyCount - a.replyCount || b.lastActivityAt.getTime() - a.lastActivityAt.getTime(),
    };
    const rows = [...this.threads.values()]
      .filter((row) => row.status === 'published' || row.replyCount > 0)
      .filter((row) => filter.cityId === undefined || row.locationId === filter.cityId)
      .filter(
        (row) => filter.categoryIds === undefined || filter.categoryIds.includes(row.categoryId),
      )
      .filter((row) => row.authorId === null || !filter.hiddenAuthors.includes(row.authorId))
      .toSorted(order[filter.sort]);
    return {
      rows: rows
        .slice(filter.offset, filter.offset + filter.limit)
        .map((row) => Object.assign({}, row)),
      total: rows.length,
    };
  }

  async recountThread(threadId: string): Promise<void> {
    const row = this.threads.get(threadId);
    if (row === undefined) return;
    const published = [...this.replyRows.values()].filter(
      (reply) => reply.threadId === threadId && reply.status === 'published',
    );
    const newest = Math.max(
      row.createdAt.getTime(),
      ...published.map((reply) => reply.createdAt.getTime()),
    );
    this.threads.set(threadId, {
      ...row,
      replyCount: published.length,
      lastActivityAt: new Date(newest),
    });
  }

  async findReply(id: string): Promise<ForumReplyRow | undefined> {
    const row = this.replyRows.get(id);
    return row === undefined ? undefined : { ...row };
  }

  async insertReply(row: Pick<ForumReplyRow, 'threadId' | 'authorId' | 'body'>) {
    if (!this.threads.has(row.threadId)) throw new Error('forum_replies_thread_id_fkey');
    const at = this.now();
    const reply: ForumReplyRow = {
      id: randomUUID(),
      ...row,
      status: 'published',
      editedAt: null,
      removedBy: null,
      removalReason: null,
      createdAt: at,
      updatedAt: at,
    };
    assertReplyInvariants(reply);
    this.replyRows.set(reply.id, reply);
    return { ...reply };
  }

  async updateReply(id: string, patch: ForumReplyPatch): Promise<void> {
    const row = this.replyRows.get(id);
    if (row === undefined) return;
    const next = { ...row, ...patch };
    assertReplyInvariants(next);
    this.replyRows.set(id, next);
  }

  async deleteReply(id: string): Promise<void> {
    this.replyRows.delete(id);
  }

  async hasReplies(threadId: string): Promise<boolean> {
    return [...this.replyRows.values()].some((reply) => reply.threadId === threadId);
  }

  async replies(
    threadId: string,
    options: { limit: number; offset: number; hiddenAuthors: readonly string[] },
  ): Promise<{ rows: ForumReplyRow[]; total: number }> {
    const rows = [...this.replyRows.values()]
      .filter((reply) => reply.threadId === threadId)
      .filter((reply) => reply.authorId === null || !options.hiddenAuthors.includes(reply.authorId))
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return {
      rows: rows
        .slice(options.offset, options.offset + options.limit)
        .map((row) => Object.assign({}, row)),
      total: rows.length,
    };
  }

  /** Counts real rows, like the SQL — set `backdate` to age them out. */
  async writtenSince(kind: ForumPostKind, authorId: string, since: Date) {
    const rows = (
      kind === 'thread' ? [...this.threads.values()] : [...this.replyRows.values()]
    ).filter((row) => row.authorId === authorId && row.createdAt > since);
    const oldest = rows.reduce<Date | null>(
      (min, row) => (min === null || row.createdAt < min ? row.createdAt : min),
      null,
    );
    return { written: rows.length, oldest };
  }

  async markRemoved(
    kind: ForumPostKind,
    id: string,
    removedBy: string | null,
    reason: string,
  ): Promise<{ threadId: string } | null> {
    if (kind === 'thread') {
      const row = this.threads.get(id);
      if (row === undefined || row.status === 'removed') return null;
      await this.updateThread(id, {
        status: 'removed',
        title: null,
        body: null,
        removedBy,
        removalReason: reason,
      });
      return { threadId: id };
    }
    const row = this.replyRows.get(id);
    if (row === undefined || row.status === 'removed') return null;
    await this.updateReply(id, {
      status: 'removed',
      body: null,
      removedBy,
      removalReason: reason,
    });
    return { threadId: row.threadId };
  }

  async taxonomyCounts() {
    const tally = (key: 'categoryId' | 'locationId') => {
      const counts = new Map<string, number>();
      for (const row of this.threads.values()) {
        counts.set(row[key], (counts.get(row[key]) ?? 0) + (row.status === 'published' ? 1 : 0));
      }
      return [...counts].map(([id, threads]) => ({ id, threads }));
    };
    return { categories: tally('categoryId'), cities: tally('locationId') };
  }

  async authoredThreads(userId: string) {
    return [...this.threads.values()].filter((row) => row.authorId === userId);
  }

  async authoredReplies(userId: string) {
    return [...this.replyRows.values()].filter((row) => row.authorId === userId);
  }

  async eraseAuthor(userId: string) {
    const touched = new Set<string>();
    let threads = 0;
    let replies = 0;
    for (const [id, reply] of this.replyRows) {
      if (reply.authorId !== userId) continue;
      replies += 1;
      touched.add(reply.threadId);
      this.replyRows.set(id, {
        ...reply,
        authorId: null,
        body: null,
        status: reply.status === 'published' ? 'deleted' : reply.status,
      });
    }
    for (const [id, thread] of this.threads) {
      if (thread.authorId !== userId) continue;
      threads += 1;
      touched.add(id);
      this.threads.set(id, {
        ...thread,
        authorId: null,
        title: null,
        body: null,
        status: thread.status === 'published' ? 'deleted' : thread.status,
      });
    }
    return { threads, replies, touched: [...touched] };
  }

  async forgetModerator(userId: string): Promise<number> {
    let changed = 0;
    for (const [id, thread] of this.threads) {
      if (thread.removedBy === userId || thread.lockedBy === userId) {
        changed += Number(thread.removedBy === userId) + Number(thread.lockedBy === userId);
        this.threads.set(id, {
          ...thread,
          removedBy: thread.removedBy === userId ? null : thread.removedBy,
          lockedBy: thread.lockedBy === userId ? null : thread.lockedBy,
        });
      }
    }
    for (const [id, reply] of this.replyRows) {
      if (reply.removedBy === userId) {
        changed += 1;
        this.replyRows.set(id, { ...reply, removedBy: null });
      }
    }
    return changed;
  }

  /** Move every post by `authorId` back by `days`, to age it out of an allowance. */
  backdate(authorId: string, days: number): void {
    for (const map of [this.threads, this.replyRows] as const) {
      for (const row of map.values()) {
        if (row.authorId === authorId)
          row.createdAt = new Date(row.createdAt.getTime() - days * DAY_MS);
      }
    }
  }
}

/* ---------------------------------------------------------- collaborators */

/** A `ConfigStore` over the catalogue defaults, with overrides, recording contexts. */
export function fakeConfig(overrides: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(
    CONFIG_KEYS.filter((definition) => definition.default !== undefined).map((definition) => [
      definition.key,
      definition.default,
    ]),
  );
  for (const [key, value] of Object.entries(overrides)) values.set(key, value);
  const contexts: { key: string; context: unknown }[] = [];
  return {
    values,
    contexts,
    get: async (key: string, context: unknown) => {
      contexts.push({ key, context });
      return values.get(key);
    },
  };
}

/** A `LocationSummary` of kind `city`. */
function city(id: string, name: string, supported = true) {
  return { id, kind: 'city', name, slug: name.toLowerCase(), code: null, supported };
}

/**
 * `LocationService.ancestors`: a country (`GB`) with a state, two supported
 * cities, and a city JEIGER does not operate in.
 */
export function fakeLocations() {
  const country = {
    id: COUNTRY_ID,
    kind: 'country',
    name: 'Britain',
    slug: 'gb',
    code: 'GB',
    supported: true,
  };
  const state = {
    id: STATE,
    kind: 'state',
    name: 'England',
    slug: 'england',
    code: null,
    supported: true,
  };
  const paths = new Map<string, unknown[]>([
    [COUNTRY_ID, [country]],
    [STATE, [country, state]],
    [CITY, [country, state, city(CITY, 'London')]],
    [OTHER_CITY, [country, state, city(OTHER_CITY, 'Leeds')]],
    [CLOSED_CITY, [country, state, city(CLOSED_CITY, 'Nowhere', false)]],
  ]);
  return {
    ancestors: vi.fn(async (id: string) => {
      const path = paths.get(id);
      if (path === undefined) throw new Error(`No location ${id}`);
      return path;
    }),
  };
}

/** `CategoryService`: Food › Italian, Nightlife, and a disabled category. */
export function fakeCategories() {
  const rows = [
    { id: FOOD, parentId: null, name: 'Food', slug: 'food', status: 'active' },
    { id: ITALIAN, parentId: FOOD, name: 'Italian', slug: 'italian', status: 'active' },
    { id: NIGHTLIFE, parentId: null, name: 'Nightlife', slug: 'nightlife', status: 'active' },
    { id: RETIRED, parentId: null, name: 'Retired', slug: 'retired', status: 'disabled' },
  ];
  return {
    rows,
    list: vi.fn(async () => rows),
    get: vi.fn(async (id: string) => {
      const row = rows.find((candidate) => candidate.id === id);
      if (row === undefined) throw new Error(`No category ${id}`);
      return row;
    }),
  };
}

/** `SOCIAL_GRAPH`: `READER` and `BLOCKED` have blocked each other. */
export function fakeGraph() {
  const pairs = new Set([`${READER}:${BLOCKED}`, `${BLOCKED}:${READER}`]);
  return {
    isBlockedEitherWay: vi.fn(async (a: string, b: string) => pairs.has(`${a}:${b}`)),
    blockedIdsFor: vi.fn(async (id: string) =>
      [...pairs]
        .filter((pair) => pair.startsWith(`${id}:`))
        .map((pair) => pair.split(':')[1] as string),
    ),
  };
}

export function fakeNames() {
  return {
    displayNamesOf: vi.fn(
      async (ids: readonly string[]) => new Map(ids.map((id) => [id, `name:${id.slice(0, 4)}`])),
    ),
  };
}

export function fakeTrust() {
  return {
    file: vi.fn(async (_reporterId: string, _input: unknown, _context: unknown) => ({
      reportId: randomUUID(),
      caseId: 'case-1',
    })),
  };
}
