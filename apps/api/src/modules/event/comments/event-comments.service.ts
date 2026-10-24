/**
 * Event comments — threaded replies, likes, delete, report, notifications and
 * moderation (`EVT-9`, `SOC-4`; feature map §19 "Event comments (replies,
 * likes, delete, report, notifications)", Organizer "Moderate", Super Admin
 * "Enable, threading, reactions, retention"; P50 · TASK-050; ADR-058).
 *
 * ## Who may do what
 *
 * | action | who |
 * |---|---|
 * | read | whoever may see the event (`EventAccess.canView`) — anonymous for a public event |
 * | comment, reply | a signed-in viewer, on a **published** event, while `event.comments_enabled` |
 * | like | a signed-in viewer, on a published comment |
 * | edit, delete | the author, on their own published comment |
 * | remove, work the report queue | whoever may change the event (organizer, group `permission.event.edit`) |
 * | report | any signed-in viewer except the author |
 *
 * Every refusal about *seeing* is a 404, as everywhere in this module.
 *
 * ## Threads
 *
 * A reply's depth is its parent's plus one and may not pass
 * `event.comment_thread_max_depth`; only a published comment can be replied
 * to. An author deleting a comment with replies leaves a **tombstone** (status
 * `deleted`, no body) so the thread keeps its shape; one without replies is
 * removed outright. A moderator's removal is always a tombstone with a reason.
 *
 * ## Blocks
 *
 * Feature map §19: a block "hides both directions everywhere". A comment whose
 * author is blocked either way with the viewer is left out of what the viewer
 * reads, and replying to one is a 404. `SOCIAL_GRAPH` is `@Optional()` (social
 * is absent from `indexer`); without it nothing is hidden, which is only ever
 * the case in a process that serves no reads.
 *
 * ## Trust & Safety
 *
 * A report is filed with trust first (`TRUST_REPORTS`, entity `comment`) and
 * then recorded in the organizer's queue with the case id. A `trust.action`
 * `remove_content` on a comment arrives through `EventCommentEnforcementListener`
 * and is `applyRemoval` with no organizer.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  canReplyAt,
  visibleBody,
  type CommunityReportDecision,
  type ConfigContext,
  type EventComment,
  type EventCommentSort,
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
import { POLICY_SCAN, type PolicyScanPort } from '../../trust/policy/policy-scan.port.js';
import { EventAccess } from '../access/event-access.service.js';
import type { EventCommentReportRow, EventCommentRow } from '../entities/event-comment.entity.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventRejectedError } from '../event-errors.js';
import {
  COMMENT_PAGE_MAX,
  COMMENT_RATE_PREFIX,
  COMMENT_RATE_WINDOW_SECONDS,
  COMMENT_REPORT_QUEUE_MAX,
} from '../event.constants.js';
import { EventConfigContext } from '../lifecycle/event-config-context.js';
import { EventCommentStore } from './event-comment.store.js';

export interface CommentPageRequest {
  readonly sort?: EventCommentSort;
  readonly limit?: number;
  readonly offset?: number;
}

export interface CommentListView {
  readonly items: EventComment[];
  readonly total: number;
}

const notFound = (): EventRejectedError => new EventRejectedError('not_found', 'No such comment.');

@Injectable()
export class EventComments {
  private readonly logger = new Logger(EventComments.name);

  constructor(
    private readonly store: EventCommentStore,
    private readonly access: EventAccess,
    private readonly config: ConfigStore,
    private readonly contexts: EventConfigContext,
    private readonly notifications: NotificationsService,
    @InjectRedis('cache') private readonly redis: RedisCounter,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    @Optional() @Inject(SOCIAL_GRAPH) private readonly graph?: SocialGraph,
    @Optional() @Inject(TRUST_REPORTS) private readonly trust?: TrustReportsPort,
    @Optional() private readonly flags?: FlagsService,
    @Optional() @Inject(POLICY_SCAN) private readonly policy?: PolicyScanPort,
  ) {}

  /* ------------------------------------------------------------------ reads */

  async list(
    viewer: Principal | null,
    eventId: string,
    page: CommentPageRequest = {},
  ): Promise<CommentListView> {
    const event = await this.access.loadVisible(viewer?.id ?? null, eventId);
    const result = await this.store.topLevel(event.id, {
      sort: page.sort ?? 'newest',
      limit: Math.min(page.limit ?? 20, COMMENT_PAGE_MAX),
      offset: page.offset ?? 0,
      hiddenAuthors: await this.hiddenAuthorsFor(viewer),
    });
    return { items: await this.present(viewer, event, result.rows), total: result.total };
  }

  async replies(
    viewer: Principal | null,
    commentId: string,
    page: CommentPageRequest = {},
  ): Promise<CommentListView> {
    const { comment, event } = await this.loadVisible(viewer, commentId);
    const result = await this.store.replies(comment.id, {
      limit: Math.min(page.limit ?? 20, COMMENT_PAGE_MAX),
      offset: page.offset ?? 0,
      hiddenAuthors: await this.hiddenAuthorsFor(viewer),
    });
    return { items: await this.present(viewer, event, result.rows), total: result.total };
  }

  /* ----------------------------------------------------------------- writes */

  /**
   * TASK-175 (q1284): on a Meetup with `meetup_guest_media` on, a comment is
   * scanned before it is stored, and one that matches a prohibited term is
   * refused — nothing unmoderated reaches the guest list. Links and contact
   * details are findings the scan reports and this allows: guests share them
   * on purpose. Every other event keeps EVT-9's publish-then-moderate.
   */
  private async screenMeetupComment(
    event: { readonly type: string },
    body: string,
    context: ConfigContext,
  ): Promise<void> {
    if (event.type !== 'meetup' || this.policy === undefined || this.flags === undefined) return;
    if (!(await this.flags.isOn('meetup_guest_media'))) return;
    const scan = await this.policy.scan({ surface: 'event_comment', fields: { body } }, context);
    if (scan.findings.some((finding) => finding.kind === 'prohibited_term')) {
      throw new EventRejectedError(
        'invalid',
        'This comment can’t be posted here. Reword it and try again.',
        { field: 'body', problem: 'prohibited_term' },
      );
    }
  }

  async create(
    principal: Principal,
    eventId: string,
    input: { readonly body: string; readonly parentId?: string | undefined },
  ): Promise<EventComment> {
    const event = await this.access.loadVisible(principal.id, eventId);
    const context = await this.contexts.forLocation(event.locationId);
    await this.assertOpen(event, context);
    const body = await this.normaliseBody(input.body, context);
    await this.screenMeetupComment(event, body, context);

    let parent: EventCommentRow | undefined;
    if (input.parentId !== undefined) {
      parent = await this.store.findById(input.parentId);
      if (parent === undefined || parent.eventId !== event.id) throw notFound();
      if (await this.isHiddenFrom(principal, parent.authorId)) throw notFound();
      if (parent.status !== 'published') {
        throw new EventRejectedError(
          'illegal_transition',
          'That comment was deleted or removed and cannot be replied to.',
        );
      }
      const maxDepth = await this.config.get('event.comment_thread_max_depth', context);
      if (!canReplyAt(parent.depth, maxDepth)) {
        throw new EventRejectedError(
          'invalid',
          maxDepth === 0
            ? 'Replies to comments are switched off here.'
            : `Replies may nest at most ${maxDepth} deep.`,
        );
      }
    }

    await this.consumeRate(principal.id, context);

    const created = await this.store.transaction(async (manager) => {
      if (parent !== undefined) {
        // Re-read under a lock: a parent removed while this reply was typed is
        // not one to attach to, and the count must see this reply.
        const locked = await this.store.findForUpdate(parent.id, manager);
        if (locked?.status !== 'published') {
          throw new EventRejectedError(
            'illegal_transition',
            'That comment was deleted or removed and cannot be replied to.',
          );
        }
      }
      const row = await this.store.insert(
        {
          eventId: event.id,
          parentId: parent?.id ?? null,
          rootId: parent === undefined ? null : (parent.rootId ?? parent.id),
          depth: parent === undefined ? 0 : parent.depth + 1,
          authorId: principal.id,
          body,
        },
        manager,
      );
      if (parent !== undefined) await this.store.recountReplies(parent.id, manager);
      return row;
    });

    await this.announceComment(event, created, parent, principal.id);
    const [view] = await this.present(principal, event, [created]);
    /* c8 ignore next -- one row in, one view out. */
    if (view === undefined) throw notFound();
    return view;
  }

  async update(principal: Principal, commentId: string, rawBody: string): Promise<EventComment> {
    const { comment, event } = await this.loadVisible(principal, commentId);
    if (comment.authorId !== principal.id || comment.status !== 'published') {
      throw new EventRejectedError('not_permitted', 'Only the author may edit a comment.');
    }
    const body = await this.normaliseBody(
      rawBody,
      await this.contexts.forLocation(event.locationId),
    );
    await this.store.transaction(async (manager) =>
      this.store.update(comment.id, { body, editedAt: new Date() }, manager),
    );
    const [view] = await this.present(principal, event, [
      { ...comment, body, editedAt: new Date() },
    ]);
    /* c8 ignore next -- one row in, one view out. */
    if (view === undefined) throw notFound();
    return view;
  }

  /** The author withdrawing their comment. A tombstone when replies hang off it. */
  async delete(principal: Principal, commentId: string): Promise<void> {
    const { comment } = await this.loadVisible(principal, commentId);
    if (comment.authorId !== principal.id) {
      throw new EventRejectedError('not_permitted', 'Only the author may delete a comment.');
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

  async like(principal: Principal, commentId: string): Promise<number> {
    const { comment, event } = await this.loadVisible(principal, commentId);
    if (comment.status !== 'published') {
      throw new EventRejectedError('illegal_transition', 'Only a published comment can be liked.');
    }
    const { added, count } = await this.store.transaction(async (manager) => {
      const wasAdded = await this.store.like(comment.id, principal.id, manager);
      return { added: wasAdded, count: await this.store.recountLikes(comment.id, manager) };
    });
    if (added) await this.announceLike(event, comment, principal.id);
    return count;
  }

  async unlike(principal: Principal, commentId: string): Promise<number> {
    const { comment } = await this.loadVisible(principal, commentId);
    return this.store.transaction(async (manager) => {
      await this.store.unlike(comment.id, principal.id, manager);
      return this.store.recountLikes(comment.id, manager);
    });
  }

  /**
   * Report a comment: to Trust & Safety, then to the organizer's queue. A
   * second report by the same person while the first is open is not an error
   * and files nothing new locally.
   */
  async report(
    principal: Principal,
    commentId: string,
    input: { readonly reason: string; readonly note?: string | undefined },
    context: ConfigContext,
  ): Promise<void> {
    const { comment, event } = await this.loadVisible(principal, commentId);
    if (comment.authorId === principal.id) {
      throw new EventRejectedError('invalid', 'You cannot report your own comment.');
    }

    let caseId: string | null = null;
    if (this.trust === undefined) {
      this.logger.warn('TRUST_REPORTS is absent from this process; the report stays local');
    } else {
      try {
        const filed = await this.trust.file(
          principal.id,
          {
            entityType: 'comment',
            entityId: comment.id,
            reason: input.reason,
            ...(input.note === undefined ? {} : { note: input.note }),
          },
          context,
        );
        caseId = filed.caseId;
      } catch (error) {
        if (error instanceof TrustReportRefusedError) {
          throw new EventRejectedError(
            error.reason === 'rate_limited' ? 'throttled' : 'invalid',
            error.message,
            { reason: error.reason },
          );
        }
        throw error;
      }
    }

    await this.store.insertReport({
      commentId: comment.id,
      eventId: event.id,
      reporterId: principal.id,
      reason: input.reason,
      note: input.note ?? null,
      caseId,
    });
  }

  /* ------------------------------------------------------------- moderation */

  async remove(principal: Principal, commentId: string, reason: string): Promise<void> {
    const { comment } = await this.loadModeratable(principal, commentId);
    await this.applyRemoval(comment.id, principal.id, reason);
  }

  async openReports(principal: Principal, eventId: string): Promise<EventCommentReportRow[]> {
    const event = await this.access.loadEditable(principal.id, eventId);
    return this.store.openReports(event.id, COMMENT_REPORT_QUEUE_MAX);
  }

  async decideReport(
    principal: Principal,
    reportId: string,
    decision: CommunityReportDecision,
  ): Promise<void> {
    const report = await this.store.findReport(reportId);
    if (report === undefined) throw new EventRejectedError('not_found', 'No such report.');
    await this.access.loadEditable(principal.id, report.eventId);
    if (report.status !== 'open') {
      throw new EventRejectedError('illegal_transition', 'That report was already decided.');
    }

    if (decision.decision === 'resolved' && decision.removePost === true) {
      await this.applyRemoval(report.commentId, principal.id, decision.reason);
      return;
    }
    await this.store.transaction(async (manager) =>
      this.store.decideReports(
        { id: report.id },
        { status: decision.decision, decidedBy: principal.id, reason: decision.reason },
        manager,
      ),
    );
  }

  /**
   * Take a comment down: a tombstone with its reason, its parent's count
   * recomputed, its open reports resolved. Idempotent — a comment already
   * removed stays as it was. `moderatorId` is null for Trust & Safety's action
   * arriving without a person the event module knows.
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
      await this.store.decideReports(
        { commentId },
        { status: 'resolved', decidedBy: moderatorId, reason },
        manager,
      );
      return true;
    });
  }

  /* ---------------------------------------------------------------- helpers */

  private async loadVisible(
    viewer: Principal | null,
    commentId: string,
  ): Promise<{ comment: EventCommentRow; event: EventRow }> {
    const comment = await this.store.findById(commentId);
    if (comment === undefined) throw notFound();
    let event: EventRow;
    try {
      event = await this.access.loadVisible(viewer?.id ?? null, comment.eventId);
    } catch (error) {
      if (error instanceof EventRejectedError && error.reason === 'not_found') throw notFound();
      throw error;
    }
    if (viewer !== null && (await this.isHiddenFrom(viewer, comment.authorId))) throw notFound();
    return { comment, event };
  }

  private async loadModeratable(
    principal: Principal,
    commentId: string,
  ): Promise<{ comment: EventCommentRow; event: EventRow }> {
    const comment = await this.store.findById(commentId);
    if (comment === undefined) throw notFound();
    try {
      return { comment, event: await this.access.loadEditable(principal.id, comment.eventId) };
    } catch (error) {
      if (error instanceof EventRejectedError && error.reason === 'not_found') throw notFound();
      throw error;
    }
  }

  private async assertOpen(event: EventRow, context: ConfigContext): Promise<void> {
    if (!(await this.config.get('event.comments_enabled', context))) {
      throw new EventRejectedError('not_permitted', 'Comments are switched off here.');
    }
    if (event.status !== 'published') {
      throw new EventRejectedError(
        'illegal_transition',
        `A ${event.status} event does not take new comments.`,
      );
    }
  }

  private async normaliseBody(body: string, context: ConfigContext): Promise<string> {
    const text = body.trim();
    const max = await this.config.get('event.comment_max_length', context);
    if (text.length === 0) throw new EventRejectedError('invalid', 'A comment needs some text.');
    if (text.length > max) {
      throw new EventRejectedError('invalid', `A comment may be at most ${max} characters.`);
    }
    return text;
  }

  private async consumeRate(userId: string, context: ConfigContext): Promise<void> {
    const decision = await consumeFixedWindow(this.redis, {
      prefix: COMMENT_RATE_PREFIX,
      subject: userId,
      limit: await this.config.get('event.comment_rate_per_hour', context),
      windowSeconds: COMMENT_RATE_WINDOW_SECONDS,
    });
    if (decision.unavailable) {
      this.logger.error('the comment rate limit could not be consulted and is refusing the post');
    }
    if (!decision.allowed) {
      throw new EventRejectedError('throttled', 'You are commenting too quickly.', {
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

  private async present(
    viewer: Principal | null,
    event: EventRow,
    rows: readonly EventCommentRow[],
  ): Promise<EventComment[]> {
    if (rows.length === 0) return [];
    const authorIds = [
      ...new Set(rows.map((row) => row.authorId).filter((id): id is string => id !== null)),
    ];
    const context = await this.contexts.forLocation(event.locationId);
    const [names, liked, moderator, enabled, maxDepth] = await Promise.all([
      this.names.displayNamesOf(authorIds),
      viewer === null
        ? Promise.resolve(new Set<string>())
        : this.store.likedAmong(
            viewer.id,
            rows.map((row) => row.id),
          ),
      viewer === null ? Promise.resolve(false) : this.access.canEdit(viewer.id, event),
      this.config.get('event.comments_enabled', context),
      this.config.get('event.comment_thread_max_depth', context),
    ]);
    const open = enabled && event.status === 'published' && viewer !== null;

    return rows.map((row) => {
      const published = row.status === 'published';
      const mine = viewer !== null && row.authorId === viewer.id;
      return {
        id: row.id,
        eventId: row.eventId,
        parentId: row.parentId,
        rootId: row.rootId,
        depth: row.depth,
        author:
          row.authorId === null || !published
            ? null
            : { id: row.authorId, displayName: names.get(row.authorId) ?? null },
        body: visibleBody(row.status, row.body),
        status: row.status,
        likeCount: row.likeCount,
        replyCount: row.replyCount,
        likedByViewer: liked.has(row.id),
        canEdit: mine && published,
        canDelete: mine && published,
        canModerate: moderator && row.status !== 'removed',
        canReply: open && published && canReplyAt(row.depth, maxDepth),
        editedAt: row.editedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  /** A comment tells the organizer; a reply tells the parent's author. Never yourself. */
  private async announceComment(
    event: EventRow,
    comment: EventCommentRow,
    parent: EventCommentRow | undefined,
    actorId: string,
  ): Promise<void> {
    const recipient = parent === undefined ? event.organizerUserId : parent.authorId;
    if (recipient === null || recipient === actorId) return;
    try {
      const actorName = (await this.names.displayNamesOf([actorId])).get(actorId) ?? 'Someone';
      await this.notifications.trigger({
        templateKey: 'reviews_content.comment',
        recipients: [{ userId: recipient }],
        variables: {
          actorName,
          subjectTitle: event.title ?? 'an event',
          commentUrl: `/events/${event.id}?comment=${comment.id}`,
          isReply: parent === undefined ? '' : 'yes',
        },
        idempotencyKey: `event-comment:${comment.id}`,
      });
    } catch (error) {
      this.logger.warn(`could not announce comment ${comment.id}: ${messageOf(error)}`);
    }
  }

  private async announceLike(
    event: EventRow,
    comment: EventCommentRow,
    actorId: string,
  ): Promise<void> {
    if (comment.authorId === null || comment.authorId === actorId) return;
    try {
      const actorName = (await this.names.displayNamesOf([actorId])).get(actorId) ?? 'Someone';
      await this.notifications.trigger({
        templateKey: 'reviews_content.like',
        recipients: [{ userId: comment.authorId }],
        variables: {
          actorName,
          subjectTitle: event.title ?? 'an event',
          contentUrl: `/events/${event.id}?comment=${comment.id}`,
        },
        idempotencyKey: `event-comment-like:${comment.id}:${actorId}`,
      });
    } catch (error) {
      this.logger.warn(`could not announce a like on ${comment.id}: ${messageOf(error)}`);
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
