/**
 * Product comments — threaded replies, likes, withdraw, report and owner
 * removal under a product (TASK-132 · `HOME-9`; feature map §6 "Product page:
 * comments"; PRD §12 q1235). The event comment's design (`EventComments`,
 * P50), over a subject this module does not own.
 *
 * ## Who may do what
 *
 * | action | who |
 * |---|---|
 * | read | whoever may see the product (`ContentSubjectRegistry.isVisible`) — anonymous too |
 * | comment, reply | a signed-in viewer, while the `product_comments` flag is on |
 * | like | a signed-in viewer, on a published comment |
 * | edit, delete | the author, on their own published comment |
 * | remove | whoever may act as the product's owner (`canActAsOwner`) |
 * | report | any signed-in viewer except the author (filed with Trust & Safety) |
 *
 * Every refusal about *seeing* is a 404.
 *
 * ## The flag, asked here
 *
 * `product_comments` gates no feature key (§29 sells no tier of commenting),
 * so nobody asks it at `can()` and the service must (P82b's rule). Off, a read
 * answers an empty page with `open: false` — the page draws no section — and
 * every write is refused with `reason: 'flag'`. The rows stay, and come back
 * when the flag does.
 *
 * ## No local report queue
 *
 * An event's organizer reads a queue of reports on its comments; a product's
 * business does not. A complaint about a remark under somebody's product goes
 * to Trust & Safety alone (`TRUST_REPORTS`, entity `comment`), whose
 * `remove_content` arrives through `ProductCommentEnforcementListener` — P82a's
 * "report with a second reader drops to the enforcement listener" when the
 * second reader would be a party to it. The business may still take a comment
 * down from its own product (`remove`), which is what "Moderate" means here.
 *
 * ## The config context
 *
 * This module cannot read a product's country, so the limits resolve at the
 * **request's** region (`resolveTrustConfigContext`), as a report's do.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  canReplyAt,
  visibleBody,
  type ConfigContext,
  type ProductComment,
  type ProductCommentPage,
  type ProductCommentSort,
} from '@jeiger/contracts';

import { consumeFixedWindow } from '../../../infra/redis/fixed-window.js';
import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisCounter } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import type { Principal } from '../../identity/identity.types.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { SOCIAL_GRAPH, type SocialGraph } from '../../social/blocks/social-graph.port.js';
import {
  TRUST_REPORTS,
  TrustReportRefusedError,
  type TrustReportsPort,
} from '../../trust/reports/trust-reports.port.js';
import { ContentSubjectRegistry } from '../subjects/content-subject.registry.js';
import type { ProductCommentRow } from './entities/product-comment.entity.js';
import { ProductCommentStore } from './product-comment.store.js';
import {
  PRODUCT_COMMENT_PAGE_MAX,
  PRODUCT_COMMENT_RATE_PREFIX,
  PRODUCT_COMMENT_RATE_WINDOW_SECONDS,
} from './product-comments.constants.js';

/**
 * Why a product comment action was refused. A closed set, so the controller
 * maps each to one status.
 *
 * - `not_found` — no such product or comment, or not one this viewer may see.
 * - `flag` — the `product_comments` flag is off.
 * - `not_permitted` — somebody else's comment, or not the product's owner.
 * - `gone` — the comment is a tombstone; it cannot be replied to, liked or edited.
 * - `invalid` — empty, too long, too deep, or reporting your own.
 * - `throttled` — `product.comment_rate_per_hour` is spent; `details.retryAfter`.
 */
export const PRODUCT_COMMENT_REFUSALS = [
  'not_found',
  'flag',
  'not_permitted',
  'gone',
  'invalid',
  'throttled',
] as const;
export type ProductCommentRefusal = (typeof PRODUCT_COMMENT_REFUSALS)[number];

export class ProductCommentRefusedError extends Error {
  constructor(
    readonly reason: ProductCommentRefusal,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'ProductCommentRefusedError';
  }
}

export interface ProductCommentPageRequest {
  readonly sort?: ProductCommentSort | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface ProductCommentReplies {
  readonly items: ProductComment[];
  readonly total: number;
}

const notFound = (): ProductCommentRefusedError =>
  new ProductCommentRefusedError('not_found', 'No such comment.');

@Injectable()
export class ProductComments {
  private readonly logger = new Logger(ProductComments.name);

  constructor(
    private readonly store: ProductCommentStore,
    private readonly subjects: ContentSubjectRegistry,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly notifications: NotificationsService,
    @InjectRedis('cache') private readonly redis: RedisCounter,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    @Optional() @Inject(SOCIAL_GRAPH) private readonly graph?: SocialGraph,
    @Optional() @Inject(TRUST_REPORTS) private readonly trust?: TrustReportsPort,
  ) {}

  /* ------------------------------------------------------------------ reads */

  async list(
    viewer: Principal | null,
    productId: string,
    context: ConfigContext,
    page: ProductCommentPageRequest = {},
  ): Promise<ProductCommentPage> {
    await this.assertVisible(viewer, productId);
    const [open, maxLength] = await Promise.all([
      this.isOpen(viewer, context),
      this.config.get('product.comment_max_length', context),
    ]);
    if (!open) return { items: [], total: 0, open: false, canComment: false, maxLength };

    const result = await this.store.topLevel(productId, {
      sort: page.sort ?? 'newest',
      limit: Math.min(page.limit ?? 20, PRODUCT_COMMENT_PAGE_MAX),
      offset: page.offset ?? 0,
      hiddenAuthors: await this.hiddenAuthorsFor(viewer),
    });
    return {
      items: await this.present(viewer, productId, result.rows, context, open),
      total: result.total,
      open,
      canComment: viewer !== null,
      maxLength,
    };
  }

  async replies(
    viewer: Principal | null,
    commentId: string,
    context: ConfigContext,
    page: ProductCommentPageRequest = {},
  ): Promise<ProductCommentReplies> {
    const comment = await this.loadVisible(viewer, commentId);
    const open = await this.isOpen(viewer, context);
    if (!open) return { items: [], total: 0 };
    const result = await this.store.replies(comment.id, {
      limit: Math.min(page.limit ?? 20, PRODUCT_COMMENT_PAGE_MAX),
      offset: page.offset ?? 0,
      hiddenAuthors: await this.hiddenAuthorsFor(viewer),
    });
    return {
      items: await this.present(viewer, comment.productId, result.rows, context, open),
      total: result.total,
    };
  }

  /* ----------------------------------------------------------------- writes */

  async create(
    principal: Principal,
    productId: string,
    input: { readonly body: string; readonly parentId?: string | undefined },
    context: ConfigContext,
  ): Promise<ProductComment> {
    await this.assertVisible(principal, productId);
    await this.assertOpen(principal, context);
    const body = await this.normaliseBody(input.body, context);

    let parent: ProductCommentRow | undefined;
    if (input.parentId !== undefined) {
      parent = await this.store.findById(input.parentId);
      if (parent?.productId !== productId) throw notFound();
      if (await this.isHiddenFrom(principal, parent.authorId)) throw notFound();
      if (parent.status !== 'published') {
        throw new ProductCommentRefusedError(
          'gone',
          'That comment was deleted or removed and cannot be replied to.',
        );
      }
      const maxDepth = await this.config.get('product.comment_thread_max_depth', context);
      if (!canReplyAt(parent.depth, maxDepth)) {
        throw new ProductCommentRefusedError(
          'invalid',
          maxDepth === 0
            ? 'Replies to comments are switched off here.'
            : `Replies may nest at most ${maxDepth} deep.`,
        );
      }
    }

    await this.consumeRate(principal.id, context);
    const byOwner = await this.subjects.canActAsOwner('product', productId, principal);

    const created = await this.store.transaction(async (manager) => {
      if (parent !== undefined) {
        // Re-read under a lock: a parent removed while this reply was typed is
        // not one to attach to, and the count must see this reply.
        const locked = await this.store.findForUpdate(parent.id, manager);
        if (locked?.status !== 'published') {
          throw new ProductCommentRefusedError(
            'gone',
            'That comment was deleted or removed and cannot be replied to.',
          );
        }
      }
      const row = await this.store.insert(
        {
          productId,
          parentId: parent?.id ?? null,
          rootId: parent === undefined ? null : (parent.rootId ?? parent.id),
          depth: parent === undefined ? 0 : parent.depth + 1,
          authorId: principal.id,
          byOwner,
          body,
        },
        manager,
      );
      if (parent !== undefined) await this.store.recountReplies(parent.id, manager);
      return row;
    });

    if (parent !== undefined) await this.announceReply(productId, created, parent, principal.id);
    return this.presentOne(principal, created, context);
  }

  async update(
    principal: Principal,
    commentId: string,
    rawBody: string,
    context: ConfigContext,
  ): Promise<ProductComment> {
    const comment = await this.loadVisible(principal, commentId);
    if (comment.authorId !== principal.id) {
      throw new ProductCommentRefusedError('not_permitted', 'Only the author may edit a comment.');
    }
    if (comment.status !== 'published') {
      throw new ProductCommentRefusedError('gone', 'That comment was deleted or removed.');
    }
    await this.assertOpen(principal, context);
    const body = await this.normaliseBody(rawBody, context);
    const editedAt = new Date();
    await this.store.transaction(async (manager) =>
      this.store.update(comment.id, { body, editedAt }, manager),
    );
    return this.presentOne(principal, { ...comment, body, editedAt }, context);
  }

  /**
   * The author withdrawing their comment: a tombstone when replies hang off
   * it, gone otherwise. Not behind the flag — taking your own words down is
   * never something a switch should stop.
   */
  async delete(principal: Principal, commentId: string): Promise<void> {
    const comment = await this.loadVisible(principal, commentId);
    if (comment.authorId !== principal.id) {
      throw new ProductCommentRefusedError(
        'not_permitted',
        'Only the author may delete a comment.',
      );
    }
    if (comment.status !== 'published') return;

    await this.store.transaction(async (manager) => {
      const locked = await this.store.findForUpdate(comment.id, manager);
      if (locked?.status !== 'published') return;
      if (await this.store.hasReplies(comment.id, manager)) {
        await this.store.update(comment.id, { status: 'deleted', body: null }, manager);
      } else {
        await this.store.delete(comment.id, manager);
      }
      if (comment.parentId !== null) await this.store.recountReplies(comment.parentId, manager);
    });
  }

  async like(principal: Principal, commentId: string, context: ConfigContext): Promise<number> {
    const comment = await this.loadVisible(principal, commentId);
    await this.assertOpen(principal, context);
    if (comment.status !== 'published') {
      throw new ProductCommentRefusedError('gone', 'Only a published comment can be liked.');
    }
    return this.store.transaction(async (manager) => {
      await this.store.like(comment.id, principal.id, manager);
      return this.store.recountLikes(comment.id, manager);
    });
  }

  /** Taking a like back is never stopped by the flag. */
  async unlike(principal: Principal, commentId: string): Promise<number> {
    const comment = await this.loadVisible(principal, commentId);
    return this.store.transaction(async (manager) => {
      await this.store.unlike(comment.id, principal.id, manager);
      return this.store.recountLikes(comment.id, manager);
    });
  }

  /** Report a comment to Trust & Safety. Never gated by the flag. */
  async report(
    principal: Principal,
    commentId: string,
    input: { readonly reason: string; readonly note?: string | undefined },
    context: ConfigContext,
  ): Promise<void> {
    const comment = await this.loadVisible(principal, commentId);
    if (comment.authorId === principal.id) {
      throw new ProductCommentRefusedError('invalid', 'You cannot report your own comment.');
    }
    // TASK-132c · the server's half of `canReport`: a tombstone (withdrawn or
    // removed) has no words left to report, and a case about one would ask
    // Trust & Safety to judge nothing.
    if (comment.status !== 'published') {
      throw new ProductCommentRefusedError(
        'gone',
        'That comment was deleted or removed, so there is nothing to report.',
      );
    }
    if (this.trust === undefined) {
      // A root without trust has nowhere to put a report; refusing silently
      // would tell the reporter it was filed.
      this.logger.warn('TRUST_REPORTS is absent from this process; the report is not filed');
      throw new ProductCommentRefusedError('invalid', 'Reports cannot be filed right now.');
    }
    try {
      await this.trust.file(
        principal.id,
        {
          entityType: 'comment',
          entityId: comment.id,
          reason: input.reason,
          ...(input.note === undefined ? {} : { note: input.note }),
        },
        context,
      );
    } catch (error) {
      if (error instanceof TrustReportRefusedError) {
        throw new ProductCommentRefusedError(
          error.reason === 'rate_limited' ? 'throttled' : 'invalid',
          error.message,
          { reason: error.reason },
        );
      }
      throw error;
    }
  }

  /* ------------------------------------------------------------- moderation */

  /** The product's owner taking a comment down from their own product. */
  async remove(principal: Principal, commentId: string, reason: string): Promise<void> {
    const comment = await this.loadVisible(principal, commentId);
    if (!(await this.subjects.canActAsOwner('product', comment.productId, principal))) {
      throw new ProductCommentRefusedError(
        'not_permitted',
        'Only the product’s business may remove a comment.',
      );
    }
    await this.applyRemoval(comment.id, principal.id, reason);
  }

  /**
   * Take a comment down: a tombstone with its reason, its parent's count
   * recomputed. Idempotent — a comment already removed stays as it was.
   * `moderatorId` is null for Trust & Safety's action arriving with no actor.
   */
  async applyRemoval(
    commentId: string,
    moderatorId: string | null,
    reason: string,
  ): Promise<boolean> {
    return this.store.transaction(async (manager) => {
      const locked = await this.store.findForUpdate(commentId, manager);
      if (locked === undefined || locked.status === 'removed') return false;
      await this.store.update(
        commentId,
        { status: 'removed', body: null, removedBy: moderatorId, removalReason: reason },
        manager,
      );
      if (locked.parentId !== null) await this.store.recountReplies(locked.parentId, manager);
      return true;
    });
  }

  /* ---------------------------------------------------------------- helpers */

  private async isOpen(viewer: Principal | null, context: ConfigContext): Promise<boolean> {
    return this.flags.isOn('product_comments', {
      ...(viewer === null ? {} : { userId: viewer.id }),
      ...(context.region === undefined ? {} : { country: context.region }),
    });
  }

  private async assertOpen(principal: Principal, context: ConfigContext): Promise<void> {
    if (!(await this.isOpen(principal, context))) {
      throw new ProductCommentRefusedError('flag', 'Comments are switched off here.');
    }
  }

  private async assertVisible(viewer: Principal | null, productId: string): Promise<void> {
    if (!(await this.subjects.isVisible('product', productId, viewer))) {
      throw new ProductCommentRefusedError('not_found', 'No such product.');
    }
  }

  private async loadVisible(
    viewer: Principal | null,
    commentId: string,
  ): Promise<ProductCommentRow> {
    const comment = await this.store.findById(commentId);
    if (comment === undefined) throw notFound();
    if (!(await this.subjects.isVisible('product', comment.productId, viewer))) throw notFound();
    if (viewer !== null && (await this.isHiddenFrom(viewer, comment.authorId))) throw notFound();
    return comment;
  }

  private async normaliseBody(body: string, context: ConfigContext): Promise<string> {
    const text = body.trim();
    const max = await this.config.get('product.comment_max_length', context);
    if (text.length === 0) {
      throw new ProductCommentRefusedError('invalid', 'A comment needs some text.');
    }
    if (text.length > max) {
      throw new ProductCommentRefusedError(
        'invalid',
        `A comment may be at most ${max} characters.`,
      );
    }
    return text;
  }

  private async consumeRate(userId: string, context: ConfigContext): Promise<void> {
    const decision = await consumeFixedWindow(this.redis, {
      prefix: PRODUCT_COMMENT_RATE_PREFIX,
      subject: userId,
      limit: await this.config.get('product.comment_rate_per_hour', context),
      windowSeconds: PRODUCT_COMMENT_RATE_WINDOW_SECONDS,
    });
    if (decision.unavailable) {
      this.logger.error('the comment rate limit could not be consulted and is refusing the post');
    }
    if (!decision.allowed) {
      throw new ProductCommentRefusedError('throttled', 'You are commenting too quickly.', {
        retryAfter: decision.retryAfterSeconds,
      });
    }
  }

  private async hiddenAuthorsFor(viewer: Principal | null): Promise<readonly string[]> {
    if (viewer === null || this.graph === undefined) return [];
    return this.graph.blockedIdsFor(viewer.id);
  }

  private async isHiddenFrom(viewer: Principal, authorId: string | null): Promise<boolean> {
    if (authorId === null || authorId === viewer.id || this.graph === undefined) return false;
    return this.graph.isBlockedEitherWay(viewer.id, authorId);
  }

  private async presentOne(
    viewer: Principal,
    row: ProductCommentRow,
    context: ConfigContext,
  ): Promise<ProductComment> {
    const [view] = await this.present(viewer, row.productId, [row], context, true);
    /* c8 ignore next -- one row in, one view out. */
    if (view === undefined) throw notFound();
    return view;
  }

  private async present(
    viewer: Principal | null,
    productId: string,
    rows: readonly ProductCommentRow[],
    context: ConfigContext,
    open: boolean,
  ): Promise<ProductComment[]> {
    if (rows.length === 0) return [];
    const authorIds = [
      ...new Set(rows.map((row) => row.authorId).filter((id): id is string => id !== null)),
    ];
    const [names, liked, owner, maxDepth] = await Promise.all([
      this.names.displayNamesOf(authorIds),
      viewer === null
        ? Promise.resolve(new Set<string>())
        : this.store.likedAmong(
            viewer.id,
            rows.map((row) => row.id),
          ),
      viewer === null
        ? Promise.resolve(false)
        : this.subjects.canActAsOwner('product', productId, viewer),
      this.config.get('product.comment_thread_max_depth', context),
    ]);

    return rows.map((row) =>
      presentProductComment(row, {
        viewerId: viewer?.id ?? null,
        displayName: row.authorId === null ? null : (names.get(row.authorId) ?? null),
        liked: liked.has(row.id),
        viewerIsOwner: owner,
        open,
        maxDepth,
      }),
    );
  }

  /** A reply tells the parent's author. Never yourself; best-effort. */
  private async announceReply(
    productId: string,
    comment: ProductCommentRow,
    parent: ProductCommentRow,
    actorId: string,
  ): Promise<void> {
    if (parent.authorId === null || parent.authorId === actorId) return;
    try {
      const [actorName, subjectTitle] = await Promise.all([
        this.names.displayNamesOf([actorId]).then((names) => names.get(actorId) ?? 'Someone'),
        this.subjects.displayName('product', productId),
      ]);
      await this.notifications.trigger({
        templateKey: 'reviews_content.comment',
        recipients: [{ userId: parent.authorId }],
        variables: {
          actorName,
          subjectTitle: subjectTitle ?? 'a product',
          commentUrl: `/products/${productId}#comment-${comment.id}`,
          isReply: 'yes',
        },
        idempotencyKey: `product-comment:${comment.id}`,
      });
    } catch (error) {
      this.logger.warn(
        `could not announce comment ${comment.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}

/** What one viewer is shown of one row. Pure, so the matrix is unit-tested directly. */
export function presentProductComment(
  row: ProductCommentRow,
  facts: {
    readonly viewerId: string | null;
    readonly displayName: string | null;
    readonly liked: boolean;
    readonly viewerIsOwner: boolean;
    readonly open: boolean;
    readonly maxDepth: number;
  },
): ProductComment {
  const published = row.status === 'published';
  const signedIn = facts.viewerId !== null;
  const mine = signedIn && row.authorId === facts.viewerId;
  return {
    id: row.id,
    productId: row.productId,
    parentId: row.parentId,
    rootId: row.rootId,
    depth: row.depth,
    author:
      row.authorId === null || !published
        ? null
        : { id: row.authorId, displayName: facts.displayName },
    byOwner: published && row.byOwner,
    body: visibleBody(row.status, row.body),
    status: row.status,
    likeCount: row.likeCount,
    replyCount: row.replyCount,
    likedByViewer: facts.liked,
    canEdit: mine && published,
    canDelete: mine && published,
    canModerate: facts.viewerIsOwner && row.status !== 'removed',
    canReply: facts.open && signedIn && published && canReplyAt(row.depth, facts.maxDepth),
    canReport: signedIn && !mine && published,
    editedAt: row.editedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
