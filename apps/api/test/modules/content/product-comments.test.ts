/* oxlint-disable no-await-in-loop -- each step is a write the next assertion reads, in order. */
/**
 * Product comments (TASK-132 · `HOME-9`) over the real `ProductComments`, the
 * real enforcement listener and the real data-rights contributor, with an
 * in-memory store, a fake subject registry and the config catalogue's defaults.
 *
 * | criterion | where |
 * |---|---|
 * | the flag | "the product_comments flag" — off reads empty, off refuses writes, withdrawals still work |
 * | visibility | "seeing" — an invisible product is a 404 for reads and writes |
 * | threads | depth, root, the configured maximum, tombstone vs hard delete, counts |
 * | permissions | `presentProductComment`'s matrix; author-only edit/delete; owner-only remove |
 * | limits | length, rate, report-own |
 */

import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import {
  AdminProductCommentSchema,
  ProductCommentPageSchema,
  ProductCommentSchema,
} from '@jeiger/contracts';

import { AdminProductCommentsController } from '../../../src/modules/content/product-comments/admin-product-comments.controller.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import type {
  ProductCommentLikeRow,
  ProductCommentRow,
} from '../../../src/modules/content/product-comments/entities/product-comment.entity.js';
import { ProductCommentDataRightsContributor } from '../../../src/modules/content/product-comments/product-comment-data-rights.contributor.js';
import { ProductCommentEnforcementListener } from '../../../src/modules/content/product-comments/product-comment-enforcement.listener.js';
import type {
  NewProductComment,
  ProductCommentPatch,
} from '../../../src/modules/content/product-comments/product-comment.store.js';
import {
  presentProductComment,
  ProductCommentRefusedError,
  ProductComments,
} from '../../../src/modules/content/product-comments/product-comments.service.js';
import { TrustReportRefusedError } from '../../../src/modules/trust/reports/trust-reports.port.js';
import { catalogueConfig, fakeRedis } from '../event/support/comment-fakes.js';

const PRODUCT = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const HIDDEN_PRODUCT = 'aaaaaaaa-0000-4000-8000-0000000000a2';
const ALICE = 'bbbbbbbb-0000-4000-8000-0000000000b1';
const BOB = 'bbbbbbbb-0000-4000-8000-0000000000b2';
const OWNER = 'bbbbbbbb-0000-4000-8000-0000000000b3';

const as = (id: string): Principal => ({ id, userType: 'consumer' }) as Principal;

/** The store's contract, in memory. */
class FakeProductCommentStore {
  readonly comments = new Map<string, ProductCommentRow>();
  readonly likes: ProductCommentLikeRow[] = [];
  private clock = Date.parse('2026-10-21T10:00:00Z');

  async transaction<T>(work: (manager: unknown) => Promise<T>): Promise<T> {
    return work({});
  }
  async findById(id: string) {
    return this.comments.get(id);
  }
  async findForUpdate(id: string) {
    return this.comments.get(id);
  }
  async insert(row: NewProductComment): Promise<ProductCommentRow> {
    this.clock += 1000;
    const created: ProductCommentRow = {
      ...row,
      id: randomUUID(),
      status: 'published',
      likeCount: 0,
      replyCount: 0,
      editedAt: null,
      removedBy: null,
      removalReason: null,
      createdAt: new Date(this.clock),
      updatedAt: new Date(this.clock),
    };
    this.comments.set(created.id, created);
    return created;
  }
  async update(id: string, patch: ProductCommentPatch) {
    const row = this.comments.get(id);
    if (row !== undefined) this.comments.set(id, { ...row, ...patch });
  }
  async delete(id: string) {
    this.comments.delete(id);
  }
  async hasReplies(id: string) {
    return [...this.comments.values()].some((row) => row.parentId === id);
  }
  async topLevel(
    productId: string,
    options: { sort: string; limit: number; offset: number; hiddenAuthors: readonly string[] },
  ) {
    const rows = [...this.comments.values()]
      .filter((row) => row.productId === productId && row.parentId === null)
      .filter((row) => row.authorId === null || !options.hiddenAuthors.includes(row.authorId))
      .toSorted((a, b) =>
        options.sort === 'newest'
          ? b.createdAt.getTime() - a.createdAt.getTime()
          : a.createdAt.getTime() - b.createdAt.getTime(),
      );
    return { rows: rows.slice(options.offset, options.offset + options.limit), total: rows.length };
  }
  async replies(parentId: string, options: { limit: number; offset: number }) {
    const rows = [...this.comments.values()].filter((row) => row.parentId === parentId);
    return { rows: rows.slice(options.offset, options.offset + options.limit), total: rows.length };
  }
  async recountReplies(id: string) {
    const row = this.comments.get(id);
    if (row === undefined) return;
    row.replyCount = [...this.comments.values()].filter(
      (child) => child.parentId === id && child.status === 'published',
    ).length;
  }
  async like(commentId: string, userId: string) {
    if (this.likes.some((like) => like.commentId === commentId && like.userId === userId)) {
      return false;
    }
    this.likes.push({ commentId, userId, createdAt: new Date(this.clock) });
    return true;
  }
  async unlike(commentId: string, userId: string) {
    const index = this.likes.findIndex((l) => l.commentId === commentId && l.userId === userId);
    if (index >= 0) this.likes.splice(index, 1);
  }
  async recountLikes(commentId: string) {
    const count = this.likes.filter((like) => like.commentId === commentId).length;
    const row = this.comments.get(commentId);
    if (row !== undefined) row.likeCount = count;
    return count;
  }
  async likedAmong(userId: string, ids: readonly string[]) {
    return new Set(
      this.likes
        .filter((l) => l.userId === userId && ids.includes(l.commentId))
        .map((l) => l.commentId),
    );
  }
  async authoredBy(userId: string) {
    return [...this.comments.values()].filter((row) => row.authorId === userId);
  }
  async likesBy(userId: string) {
    return this.likes.filter((like) => like.userId === userId);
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
  async deleteLikesBy(userId: string) {
    const mine = this.likes.filter((like) => like.userId === userId);
    for (const like of mine) this.likes.splice(this.likes.indexOf(like), 1);
    return mine.map((like) => like.commentId);
  }
  async forgetRemover(userId: string) {
    let count = 0;
    for (const row of this.comments.values()) {
      if (row.removedBy === userId) {
        row.removedBy = null;
        count += 1;
      }
    }
    return count;
  }
}

interface BuildOptions {
  readonly flag?: boolean;
  readonly config?: Record<string, unknown>;
  readonly blocked?: readonly (readonly [string, string])[];
  readonly trust?: { file: ReturnType<typeof vi.fn> } | null;
}

function build(options: BuildOptions = {}) {
  const store = new FakeProductCommentStore();
  const subjects = {
    isVisible: vi.fn(async (_type: string, id: string) => id === PRODUCT),
    canActAsOwner: vi.fn(
      async (_type: string, _id: string, principal: Principal) => principal.id === OWNER,
    ),
    displayName: vi.fn(async () => 'Pistachio cup'),
  };
  const flags = { isOn: vi.fn(async () => options.flag ?? true) };
  const config = catalogueConfig(options.config);
  const notifications = { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) };
  const names = {
    displayNamesOf: vi.fn(
      async (ids: readonly string[]) => new Map(ids.map((id) => [id, `Name ${id.slice(-2)}`])),
    ),
  };
  const pairs = options.blocked ?? [];
  const graph = {
    isBlockedEitherWay: vi.fn(async (a: string, b: string) =>
      pairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a)),
    ),
    blockedIdsFor: vi.fn(async (userId: string) =>
      pairs.flatMap(([x, y]) => (x === userId ? [y] : y === userId ? [x] : [])),
    ),
    areFriends: vi.fn(async () => false),
  };
  const trust =
    options.trust === null
      ? undefined
      : (options.trust ?? { file: vi.fn(async () => ({ reportId: 'r', caseId: 'c' })) });
  const comments = new ProductComments(
    store as never,
    subjects as never,
    config as never,
    flags as never,
    notifications as never,
    fakeRedis() as never,
    names,
    graph,
    trust as never,
  );
  return { comments, store, subjects, flags, notifications, trust };
}

async function refusal(promise: Promise<unknown>): Promise<ProductCommentRefusedError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ProductCommentRefusedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('the product_comments flag', () => {
  it('off: a read is an empty page that says it is closed, and parses', async () => {
    const { comments, store } = build({ flag: false });
    await store.insert({
      productId: PRODUCT,
      parentId: null,
      rootId: null,
      depth: 0,
      authorId: ALICE,
      byOwner: false,
      body: 'kept',
    });
    const page = await comments.list(as(ALICE), PRODUCT, {});
    expect(page).toEqual({ items: [], total: 0, open: false, canComment: false, maxLength: 2000 });
    expect(ProductCommentPageSchema.safeParse(page).success).toBe(true);
  });

  it('off: comment, edit and like are refused with reason flag', async () => {
    const on = build();
    const posted = await on.comments.create(as(ALICE), PRODUCT, { body: 'hi' }, {});
    on.flags.isOn.mockResolvedValue(false);
    expect((await refusal(on.comments.create(as(BOB), PRODUCT, { body: 'x' }, {}))).reason).toBe(
      'flag',
    );
    expect((await refusal(on.comments.update(as(ALICE), posted.id, 'y', {}))).reason).toBe('flag');
    expect((await refusal(on.comments.like(as(BOB), posted.id, {}))).reason).toBe('flag');
  });

  it('off: the author may still withdraw, and a like may still be taken back', async () => {
    const { comments, store, flags } = build();
    const posted = await comments.create(as(ALICE), PRODUCT, { body: 'hi' }, {});
    await comments.like(as(BOB), posted.id, {});
    flags.isOn.mockResolvedValue(false);
    expect(await comments.unlike(as(BOB), posted.id)).toBe(0);
    await comments.delete(as(ALICE), posted.id);
    expect(store.comments.has(posted.id)).toBe(false);
  });

  it('asks the flag with the viewer and the request country', async () => {
    const { comments, flags } = build();
    await comments.list(as(ALICE), PRODUCT, { region: 'CA' });
    expect(flags.isOn).toHaveBeenCalledWith('product_comments', { userId: ALICE, country: 'CA' });
  });
});

describe('seeing', () => {
  it('an invisible product is a 404 to read and to write', async () => {
    const { comments } = build();
    expect((await refusal(comments.list(null, HIDDEN_PRODUCT, {}))).reason).toBe('not_found');
    expect(
      (await refusal(comments.create(as(ALICE), HIDDEN_PRODUCT, { body: 'x' }, {}))).reason,
    ).toBe('not_found');
  });

  it('a signed-out read is open but cannot comment, and every item parses', async () => {
    const { comments } = build();
    await comments.create(as(ALICE), PRODUCT, { body: 'Is it vegan?' }, {});
    const page = await comments.list(null, PRODUCT, {});
    expect([page.open, page.canComment, page.total]).toEqual([true, false, 1]);
    expect(ProductCommentPageSchema.parse(page).items[0]?.body).toBe('Is it vegan?');
  });

  it('hides a blocked author both ways, and a reply to them is a 404', async () => {
    const { comments } = build({ blocked: [[ALICE, BOB]] });
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'mine' }, {});
    expect((await comments.list(as(BOB), PRODUCT, {})).items).toEqual([]);
    expect(
      (await refusal(comments.create(as(BOB), PRODUCT, { body: 'r', parentId: top.id }, {})))
        .reason,
    ).toBe('not_found');
  });
});

describe('threads', () => {
  it('nests replies with depth and root and recounts the parent', async () => {
    const { comments, store } = build();
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'a' }, {});
    const reply = await comments.create(as(BOB), PRODUCT, { body: 'b', parentId: top.id }, {});
    const nested = await comments.create(as(ALICE), PRODUCT, { body: 'c', parentId: reply.id }, {});
    expect([reply.depth, reply.rootId, nested.depth, nested.rootId]).toEqual([
      1,
      top.id,
      2,
      top.id,
    ]);
    expect(store.comments.get(top.id)?.replyCount).toBe(1);
    // The catalogue's default depth is 2, so a third level is refused.
    expect(
      (await refusal(comments.create(as(BOB), PRODUCT, { body: 'd', parentId: nested.id }, {})))
        .reason,
    ).toBe('invalid');
  });

  it('depth 0 allows no replies at all', async () => {
    const { comments } = build({ config: { 'product.comment_thread_max_depth': 0 } });
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'a' }, {});
    const error = await refusal(
      comments.create(as(BOB), PRODUCT, { body: 'b', parentId: top.id }, {}),
    );
    expect(error.message).toBe('Replies to comments are switched off here.');
  });

  it('a parent from another product is a 404', async () => {
    const { comments, store } = build();
    const foreign = await store.insert({
      productId: HIDDEN_PRODUCT,
      parentId: null,
      rootId: null,
      depth: 0,
      authorId: ALICE,
      byOwner: false,
      body: 'x',
    });
    expect(
      (await refusal(comments.create(as(BOB), PRODUCT, { body: 'b', parentId: foreign.id }, {})))
        .reason,
    ).toBe('not_found');
  });

  it('deleting a comment with replies leaves a tombstone; without, removes it', async () => {
    const { comments, store } = build();
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'a' }, {});
    const reply = await comments.create(as(BOB), PRODUCT, { body: 'b', parentId: top.id }, {});
    await comments.delete(as(ALICE), top.id);
    expect(store.comments.get(top.id)).toMatchObject({ status: 'deleted', body: null });
    await comments.delete(as(BOB), reply.id);
    expect(store.comments.has(reply.id)).toBe(false);
    expect(store.comments.get(top.id)?.replyCount).toBe(0);
  });

  it('a tombstone cannot be replied to or liked', async () => {
    const { comments } = build();
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'a' }, {});
    await comments.create(as(BOB), PRODUCT, { body: 'b', parentId: top.id }, {});
    await comments.delete(as(ALICE), top.id);
    expect(
      (await refusal(comments.create(as(BOB), PRODUCT, { body: 'c', parentId: top.id }, {})))
        .reason,
    ).toBe('gone');
    expect((await refusal(comments.like(as(BOB), top.id, {}))).reason).toBe('gone');
  });

  it('notifies the parent author of a reply, never yourself', async () => {
    const { comments, notifications } = build();
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'a' }, {});
    await comments.create(as(ALICE), PRODUCT, { body: 'self', parentId: top.id }, {});
    expect(notifications.trigger).not.toHaveBeenCalled();
    const reply = await comments.create(as(BOB), PRODUCT, { body: 'b', parentId: top.id }, {});
    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'reviews_content.comment',
        recipients: [{ userId: ALICE }],
        variables: expect.objectContaining({
          subjectTitle: 'Pistachio cup',
          commentUrl: `/products/${PRODUCT}#comment-${reply.id}`,
        }),
      }),
    );
  });
});

describe('who may do what', () => {
  it('only the author edits or deletes', async () => {
    const { comments } = build();
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'a' }, {});
    expect((await refusal(comments.update(as(BOB), top.id, 'b', {}))).reason).toBe('not_permitted');
    expect((await refusal(comments.delete(as(BOB), top.id))).reason).toBe('not_permitted');
    const edited = await comments.update(as(ALICE), top.id, '  edited  ', {});
    expect([edited.body, edited.editedAt === null]).toEqual(['edited', false]);
  });

  it('only the product owner removes, as a tombstone with the reason', async () => {
    const { comments, store } = build();
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'spam' }, {});
    expect((await refusal(comments.remove(as(BOB), top.id, 'nope'))).reason).toBe('not_permitted');
    await comments.remove(as(OWNER), top.id, 'Off topic');
    expect(store.comments.get(top.id)).toMatchObject({
      status: 'removed',
      body: null,
      removedBy: OWNER,
      removalReason: 'Off topic',
    });
  });

  it('marks a comment the owner wrote, and only while it is published', async () => {
    const { comments } = build();
    const reply = await comments.create(as(OWNER), PRODUCT, { body: 'Yes, vegan.' }, {});
    expect(reply.byOwner).toBe(true);
    expect((await comments.create(as(ALICE), PRODUCT, { body: 'x' }, {})).byOwner).toBe(false);
  });

  it('a like counts once per person', async () => {
    const { comments } = build();
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'a' }, {});
    expect(await comments.like(as(BOB), top.id, {})).toBe(1);
    expect(await comments.like(as(BOB), top.id, {})).toBe(1);
    expect(await comments.like(as(OWNER), top.id, {})).toBe(2);
    const page = await comments.list(as(BOB), PRODUCT, {});
    expect(page.items[0]?.likedByViewer).toBe(true);
  });

  describe('presentProductComment', () => {
    const row = (overrides: Partial<ProductCommentRow> = {}): ProductCommentRow => ({
      id: 'cccccccc-0000-4000-8000-000000000001',
      productId: PRODUCT,
      parentId: null,
      rootId: null,
      depth: 0,
      replyCount: 0,
      authorId: ALICE,
      byOwner: true,
      body: 'text',
      status: 'published',
      likeCount: 0,
      editedAt: null,
      removedBy: null,
      removalReason: null,
      createdAt: new Date('2026-10-21T10:00:00Z'),
      updatedAt: new Date('2026-10-21T10:00:00Z'),
      ...overrides,
    });
    const facts = {
      viewerId: ALICE as string | null,
      displayName: 'Alice',
      liked: false,
      viewerIsOwner: false,
      open: true,
      maxDepth: 2,
    };

    it.each([
      [
        'author, published',
        row(),
        facts,
        { canEdit: true, canDelete: true, canReport: false, canReply: true, canModerate: false },
      ],
      [
        'someone else',
        row(),
        { ...facts, viewerId: BOB },
        { canEdit: false, canDelete: false, canReport: true, canReply: true, canModerate: false },
      ],
      [
        'signed out',
        row(),
        { ...facts, viewerId: null },
        { canEdit: false, canDelete: false, canReport: false, canReply: false, canModerate: false },
      ],
      [
        'owner viewing',
        row(),
        { ...facts, viewerId: OWNER, viewerIsOwner: true },
        { canEdit: false, canDelete: false, canReport: true, canReply: true, canModerate: true },
      ],
      [
        'closed',
        row(),
        { ...facts, viewerId: BOB, open: false },
        { canEdit: false, canDelete: false, canReport: true, canReply: false, canModerate: false },
      ],
      [
        'at max depth',
        row({ depth: 2, parentId: PRODUCT, rootId: PRODUCT }),
        { ...facts, viewerId: BOB },
        { canEdit: false, canDelete: false, canReport: true, canReply: false, canModerate: false },
      ],
      [
        'removed, owner viewing',
        row({ status: 'removed', body: null, removalReason: 'r' }),
        { ...facts, viewerId: OWNER, viewerIsOwner: true },
        { canEdit: false, canDelete: false, canReport: false, canReply: false, canModerate: false },
      ],
      [
        'deleted, author',
        row({ status: 'deleted', body: null }),
        facts,
        { canEdit: false, canDelete: false, canReport: false, canReply: false, canModerate: false },
      ],
    ] as const)('%s', (_label, input, inputFacts, expected) => {
      const view = presentProductComment(input, inputFacts);
      expect(view).toMatchObject(expected);
      expect(ProductCommentSchema.safeParse(view).success).toBe(true);
    });

    it('a tombstone shows no author, no words and no owner mark', () => {
      const view = presentProductComment(row({ status: 'deleted', body: null }), facts);
      expect([view.author, view.body, view.byOwner]).toEqual([null, null, false]);
    });
  });
});

describe('limits', () => {
  it('refuses an empty or too-long comment', async () => {
    const { comments } = build({ config: { 'product.comment_max_length': 50 } });
    expect((await refusal(comments.create(as(ALICE), PRODUCT, { body: '   ' }, {}))).reason).toBe(
      'invalid',
    );
    const error = await refusal(comments.create(as(ALICE), PRODUCT, { body: 'x'.repeat(51) }, {}));
    expect(error.message).toBe('A comment may be at most 50 characters.');
  });

  it('refuses past product.comment_rate_per_hour with retryAfter', async () => {
    const { comments } = build({ config: { 'product.comment_rate_per_hour': 2 } });
    await comments.create(as(ALICE), PRODUCT, { body: '1' }, {});
    await comments.create(as(ALICE), PRODUCT, { body: '2' }, {});
    const error = await refusal(comments.create(as(ALICE), PRODUCT, { body: '3' }, {}));
    expect(error.reason).toBe('throttled');
    expect(error.details).toHaveProperty('retryAfter');
  });
});

describe('reports', () => {
  it('files with Trust & Safety as a comment, and refuses your own', async () => {
    const { comments, trust } = build();
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'a' }, {});
    expect((await refusal(comments.report(as(ALICE), top.id, { reason: 'spam' }, {}))).reason).toBe(
      'invalid',
    );
    await comments.report(as(BOB), top.id, { reason: 'spam', note: 'ads' }, { region: 'CA' });
    expect(trust?.file).toHaveBeenCalledWith(
      BOB,
      { entityType: 'comment', entityId: top.id, reason: 'spam', note: 'ads' },
      { region: 'CA' },
    );
  });

  it('maps trust rate limiting to throttled', async () => {
    const file = vi.fn(async () => {
      throw new TrustReportRefusedError('rate_limited', 'Too many reports');
    });
    const { comments } = build({ trust: { file } });
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'a' }, {});
    expect((await refusal(comments.report(as(BOB), top.id, { reason: 'spam' }, {}))).reason).toBe(
      'throttled',
    );
  });

  it('refuses a tombstone with gone and files nothing (TASK-132c, the server half of canReport)', async () => {
    const { comments, trust } = build();
    const removed = await comments.create(as(ALICE), PRODUCT, { body: 'a' }, {});
    await comments.applyRemoval(removed.id, null, 'TS');
    const parent = await comments.create(as(ALICE), PRODUCT, { body: 'b' }, {});
    await comments.create(as(OWNER), PRODUCT, { body: 'c', parentId: parent.id }, {});
    await comments.delete(as(ALICE), parent.id); // a reply hangs off it: a `deleted` tombstone

    for (const id of [removed.id, parent.id]) {
      expect((await refusal(comments.report(as(BOB), id, { reason: 'spam' }, {}))).reason).toBe(
        'gone',
      );
    }
    expect(trust?.file).not.toHaveBeenCalled();
  });

  it('refuses rather than pretending, when trust is absent', async () => {
    const { comments } = build({ trust: null });
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'a' }, {});
    expect((await refusal(comments.report(as(BOB), top.id, { reason: 'spam' }, {}))).reason).toBe(
      'invalid',
    );
  });
});

/** A `trust.action` envelope removing one comment. */
function removal(targetId: string): never {
  return {
    payload: { action: 'remove_content', targetType: 'comment', targetId, reason: 'TS' },
  } as never;
}

describe('trust.action and erasure', () => {
  it('remove_content on a comment removes it once, and ignores an id it does not hold', async () => {
    const { comments, store } = build();
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'a' }, {});
    const listener = new ProductCommentEnforcementListener(comments);
    await listener.handle(removal(top.id));
    await listener.handle(removal(top.id));
    await listener.handle(removal(randomUUID()));
    expect(store.comments.get(top.id)).toMatchObject({ status: 'removed', removalReason: 'TS' });
  });

  it('erasure anonymises authored comments, deletes likes and recounts', async () => {
    const { comments, store } = build();
    const top = await comments.create(as(BOB), PRODUCT, { body: 'a' }, {});
    await comments.create(as(ALICE), PRODUCT, { body: 'b', parentId: top.id }, {});
    await comments.like(as(ALICE), top.id, {});

    let registered:
      | { erase: (id: string) => Promise<unknown>; exportFor: (id: string) => Promise<unknown> }
      | undefined;
    const registry = { register: vi.fn((entry) => (registered = entry)) };
    new ProductCommentDataRightsContributor(registry as never, store as never).onModuleInit();

    const exported = (await registered?.exportFor(ALICE)) as {
      comments: unknown[];
      likes: unknown[];
    };
    expect([exported.comments.length, exported.likes.length]).toEqual([1, 1]);

    const outcome = await registered?.erase(ALICE);
    expect(outcome).toEqual({
      removed: { product_comment_likes: 1 },
      retained: { product_comments_anonymised: 1, product_comment_removals_anonymised: 0 },
    });
    expect(store.comments.get(top.id)).toMatchObject({ likeCount: 0, replyCount: 0 });
    expect([...store.comments.values()].filter((row) => row.authorId === ALICE)).toEqual([]);
  });
});

describe('the admin read for a Trust & Safety comment case (TASK-132c)', () => {
  it('answers the row as stored, words while published, a tombstone after; 404 for any other id', async () => {
    const { comments, store } = build();
    const top = await comments.create(as(ALICE), PRODUCT, { body: 'buy followers here' }, {});
    const admin = new AdminProductCommentsController(store as never);

    const live = await admin.get({ commentId: top.id });
    expect(AdminProductCommentSchema.parse(live)).toMatchObject({
      id: top.id,
      productId: PRODUCT,
      authorId: ALICE,
      body: 'buy followers here',
      status: 'published',
      removalReason: null,
    });

    await comments.applyRemoval(top.id, null, 'spam');
    expect(await admin.get({ commentId: top.id })).toMatchObject({
      body: null,
      status: 'removed',
      removalReason: 'spam',
    });

    // An event comment's id (or one retention took) is not this module's row.
    await expect(admin.get({ commentId: randomUUID() })).rejects.toBeInstanceOf(NotFoundException);
  });
});
