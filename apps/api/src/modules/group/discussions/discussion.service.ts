/**
 * Group discussions — create, reply, like, follow, delete, lock, report
 * (`GRP-4`, `SOC-4`; feature map §10 "Group discussions" with Organizer
 * "Moderate" and Super Admin "Enable, sorting, moderation queue,
 * notifications"; P50 · TASK-050; ADR-058).
 *
 * ## Who may do what
 *
 * | action | who |
 * |---|---|
 * | read the board, a discussion, its replies | whoever may see the group **and** is not hidden from its discussions (`groupVisibilityFor`: a private group hiding `discussions` shows them to members and organizers only) |
 * | start a discussion, reply, like, follow | an active member, or somebody who runs the group, of an **approved** group, while `group.discussions_enabled` |
 * | reply to or like a **locked** discussion | only `permission.discussion.moderate` at the group (q291) |
 * | edit, delete | the author, on their own published post |
 * | lock, unlock, remove, work the report queue | `permission.discussion.moderate` at the group |
 * | report | anybody who may read it, except its author |
 *
 * Every refusal about *seeing* is a 404, the group module's rule.
 *
 * ## Threads, tombstones and counts
 *
 * A reply may answer the opening post or a top-level reply — one level, the
 * shape a board has (q290). Deleting a post that has replies leaves a
 * tombstone; one without is removed outright. A moderator's removal is always a
 * tombstone with its reason. Counts are recomputed in the transaction.
 *
 * ## Following and notifications
 *
 * The author follows what they start and a replier follows what they reply to
 * (q293). A reply tells every follower but its author
 * (`reviews_content.discussion`); a like tells the author
 * (`reviews_content.like`). Starting a discussion tells nobody: nobody follows
 * it yet.
 *
 * ## Trust & Safety
 *
 * A report goes to trust first (`TRUST_REPORTS`, entity `discussion` for the
 * opening post or a reply alike) and then into the group's moderation queue
 * with the case id; `trust.action` `remove_content` on `discussion` arrives
 * through `DiscussionEnforcementListener`.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  groupVisibilityFor,
  isDiscussionOpenTo,
  visibleBody,
  type CommunityReportDecision,
  type ConfigContext,
  type Discussion,
  type DiscussionReply,
  type DiscussionSort,
} from '@jeiger/contracts';

import { consumeFixedWindow } from '../../../infra/redis/fixed-window.js';
import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisCounter } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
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
import type {
  GroupDiscussionReplyRow,
  GroupDiscussionReportRow,
  GroupDiscussionRow,
} from '../entities/group-discussion.entity.js';
import type { GroupRow } from '../entities/group.entity.js';
import { GroupViewerService } from '../group-viewer.service.js';
import { GroupService } from '../listing/group.service.js';
import { DiscussionStore } from './discussion.store.js';

export const DISCUSSION_MODERATE_PERMISSION = 'permission.discussion.moderate';

const RATE_PREFIX = 'group:discussions';
const RATE_WINDOW_SECONDS = 3_600;
/** Engineering ceilings, not product rules. */
export const DISCUSSION_PAGE_MAX = 100;
const REPORT_QUEUE_MAX = 200;

export type DiscussionRejection =
  | 'not_found'
  | 'invalid'
  | 'not_member'
  | 'not_author'
  | 'disabled'
  | 'locked'
  | 'illegal_transition'
  | 'throttled';

export class DiscussionRejectedError extends Error {
  constructor(
    readonly reason: DiscussionRejection,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'DiscussionRejectedError';
  }
}

const notFound = (what = 'discussion'): DiscussionRejectedError =>
  new DiscussionRejectedError('not_found', `No such ${what}.`);

interface Seat {
  readonly group: GroupRow;
  readonly member: boolean;
  readonly moderator: boolean;
  readonly context: ConfigContext;
}

@Injectable()
export class DiscussionService {
  private readonly logger = new Logger(DiscussionService.name);

  constructor(
    private readonly store: DiscussionStore,
    private readonly viewer: GroupViewerService,
    private readonly groups: GroupService,
    private readonly rbac: RbacService,
    private readonly config: ConfigStore,
    private readonly notifications: NotificationsService,
    @InjectRedis('cache') private readonly redis: RedisCounter,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    @Optional() @Inject(SOCIAL_GRAPH) private readonly graph?: SocialGraph,
    @Optional() @Inject(TRUST_REPORTS) private readonly trust?: TrustReportsPort,
  ) {}

  /* ------------------------------------------------------------------ reads */

  async board(
    viewer: Principal | null,
    groupId: string,
    page: { readonly sort?: DiscussionSort; readonly limit?: number; readonly offset?: number },
  ): Promise<{ items: Discussion[]; total: number; sort: DiscussionSort }> {
    const seat = await this.seat(viewer, groupId);
    const sort =
      page.sort ?? (await this.config.get('group.discussion_default_sort', seat.context));
    const result = await this.store.board(seat.group.id, {
      sort,
      limit: Math.min(page.limit ?? 20, DISCUSSION_PAGE_MAX),
      offset: page.offset ?? 0,
      hiddenAuthors: await this.hiddenAuthorsFor(viewer),
    });
    return {
      items: await this.presentDiscussions(viewer, seat, result.rows),
      total: result.total,
      sort,
    };
  }

  async get(viewer: Principal | null, groupId: string, discussionId: string): Promise<Discussion> {
    const { seat, discussion } = await this.loadDiscussion(viewer, groupId, discussionId);
    const [view] = await this.presentDiscussions(viewer, seat, [discussion]);
    /* c8 ignore next -- one row in, one view out. */
    if (view === undefined) throw notFound();
    return view;
  }

  async replies(
    viewer: Principal | null,
    groupId: string,
    discussionId: string,
    page: { readonly limit?: number; readonly offset?: number },
  ): Promise<{ items: DiscussionReply[]; total: number }> {
    const { seat, discussion } = await this.loadDiscussion(viewer, groupId, discussionId);
    const result = await this.store.replies(discussion.id, {
      limit: Math.min(page.limit ?? 50, DISCUSSION_PAGE_MAX),
      offset: page.offset ?? 0,
      hiddenAuthors: await this.hiddenAuthorsFor(viewer),
    });
    return { items: await this.presentReplies(viewer, seat, result.rows), total: result.total };
  }

  /* ----------------------------------------------------------------- writes */

  async create(
    principal: Principal,
    groupId: string,
    input: { readonly title: string; readonly body: string },
  ): Promise<Discussion> {
    const seat = await this.seat(principal, groupId);
    await this.assertMayPost(seat);
    const title = await this.bounded(
      input.title,
      'group.discussion_title_max_length',
      'title',
      seat,
    );
    const body = await this.bounded(input.body, 'group.discussion_body_max_length', 'post', seat);
    await this.consumeRate(principal.id, seat.context);

    const created = await this.store.transaction(async (manager) => {
      const row = await this.store.insertDiscussion(
        { groupId: seat.group.id, authorId: principal.id, title, body },
        manager,
      );
      await this.store.follow(row.id, principal.id, manager);
      return row;
    });
    return this.get(principal, seat.group.id, created.id);
  }

  async update(
    principal: Principal,
    groupId: string,
    discussionId: string,
    input: { readonly title?: string | undefined; readonly body?: string | undefined },
  ): Promise<Discussion> {
    const { seat, discussion } = await this.loadDiscussion(principal, groupId, discussionId);
    if (discussion.authorId !== principal.id || discussion.status !== 'published') {
      throw new DiscussionRejectedError('not_author', 'Only the author may edit a discussion.');
    }
    const patch = {
      ...(input.title === undefined
        ? {}
        : {
            title: await this.bounded(
              input.title,
              'group.discussion_title_max_length',
              'title',
              seat,
            ),
          }),
      ...(input.body === undefined
        ? {}
        : {
            body: await this.bounded(input.body, 'group.discussion_body_max_length', 'post', seat),
          }),
      editedAt: new Date(),
    };
    await this.store.transaction(async (manager) =>
      this.store.updateDiscussion(discussion.id, patch, manager),
    );
    return this.get(principal, seat.group.id, discussion.id);
  }

  async delete(principal: Principal, groupId: string, discussionId: string): Promise<void> {
    const { discussion } = await this.loadDiscussion(principal, groupId, discussionId);
    if (discussion.authorId !== principal.id) {
      throw new DiscussionRejectedError('not_author', 'Only the author may delete a discussion.');
    }
    await this.store.transaction(async (manager) => {
      const locked = await this.store.lockDiscussion(discussion.id, manager);
      if (locked?.status !== 'published') return;
      if (await this.store.hasReplies(discussion.id, manager)) {
        await this.store.updateDiscussion(
          discussion.id,
          { status: 'deleted', body: null, title: null },
          manager,
        );
      } else {
        await this.store.deleteDiscussion(discussion.id, manager);
      }
    });
  }

  async reply(
    principal: Principal,
    groupId: string,
    discussionId: string,
    input: { readonly body: string; readonly parentReplyId?: string | undefined },
  ): Promise<DiscussionReply> {
    const { seat, discussion } = await this.loadDiscussion(principal, groupId, discussionId);
    await this.assertMayPost(seat);
    this.assertOpen(discussion, seat);
    const body = await this.bounded(input.body, 'group.discussion_reply_max_length', 'reply', seat);

    if (input.parentReplyId !== undefined) {
      const parent = await this.store.findReply(input.parentReplyId);
      if (parent?.discussionId !== discussion.id) throw notFound('reply');
      if (await this.isHiddenFrom(principal, parent.authorId)) throw notFound('reply');
      if (parent.parentReplyId !== null) {
        throw new DiscussionRejectedError(
          'invalid',
          'A reply may answer the post or a reply to it, not deeper.',
        );
      }
      if (parent.status !== 'published') {
        throw new DiscussionRejectedError(
          'illegal_transition',
          'That reply was deleted or removed.',
        );
      }
    }
    await this.consumeRate(principal.id, seat.context);

    const created = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockDiscussion(discussion.id, manager);
      if (locked === undefined) throw notFound();
      this.assertOpen(locked, seat);
      const row = await this.store.insertReply(
        {
          discussionId: discussion.id,
          groupId: seat.group.id,
          parentReplyId: input.parentReplyId ?? null,
          authorId: principal.id,
          body,
        },
        manager,
      );
      await this.store.recountDiscussion(discussion.id, manager);
      await this.store.follow(discussion.id, principal.id, manager);
      return row;
    });

    await this.announceReply(seat.group, discussion, created.id, principal.id);
    const [view] = await this.presentReplies(principal, seat, [created]);
    /* c8 ignore next -- one row in, one view out. */
    if (view === undefined) throw notFound('reply');
    return view;
  }

  async updateReply(
    principal: Principal,
    groupId: string,
    replyId: string,
    rawBody: string,
  ): Promise<DiscussionReply> {
    const { seat, reply } = await this.loadReply(principal, groupId, replyId);
    if (reply.authorId !== principal.id || reply.status !== 'published') {
      throw new DiscussionRejectedError('not_author', 'Only the author may edit a reply.');
    }
    const body = await this.bounded(rawBody, 'group.discussion_reply_max_length', 'reply', seat);
    const editedAt = new Date();
    await this.store.transaction(async (manager) =>
      this.store.updateReply(reply.id, { body, editedAt }, manager),
    );
    const [view] = await this.presentReplies(principal, seat, [{ ...reply, body, editedAt }]);
    /* c8 ignore next -- one row in, one view out. */
    if (view === undefined) throw notFound('reply');
    return view;
  }

  async deleteReply(principal: Principal, groupId: string, replyId: string): Promise<void> {
    const { reply } = await this.loadReply(principal, groupId, replyId);
    if (reply.authorId !== principal.id) {
      throw new DiscussionRejectedError('not_author', 'Only the author may delete a reply.');
    }
    if (reply.status !== 'published') return;
    await this.store.transaction(async (manager) => {
      await this.store.lockDiscussion(reply.discussionId, manager);
      if (await this.store.hasChildReplies(reply.id, manager)) {
        await this.store.updateReply(reply.id, { status: 'deleted', body: null }, manager);
      } else {
        await this.store.deleteReply(reply.id, manager);
      }
      await this.store.recountDiscussion(reply.discussionId, manager);
    });
  }

  /* ----------------------------------------------------------- likes, follow */

  async like(
    principal: Principal,
    groupId: string,
    target: { readonly kind: 'discussion' | 'reply'; readonly id: string },
    liked: boolean,
  ): Promise<number> {
    if (target.kind === 'discussion') {
      const { seat, discussion } = await this.loadDiscussion(principal, groupId, target.id);
      if (liked) {
        await this.assertMayPost(seat);
        this.assertOpen(discussion, seat);
      }
      const { added, count } = await this.store.transaction(async (manager) => {
        const wasAdded = liked
          ? await this.store.likeDiscussion(discussion.id, principal.id, manager)
          : (await this.store.unlikeDiscussion(discussion.id, principal.id, manager), false);
        return {
          added: wasAdded,
          count: await this.store.recountDiscussionLikes(discussion.id, manager),
        };
      });
      if (added) {
        await this.announceLike(
          seat.group,
          discussion.authorId,
          principal.id,
          discussion.title,
          discussion.id,
          null,
        );
      }
      return count;
    }

    const { seat, reply, discussion } = await this.loadReply(principal, groupId, target.id);
    if (liked) {
      await this.assertMayPost(seat);
      this.assertOpen(discussion, seat);
      if (reply.status !== 'published') {
        throw new DiscussionRejectedError(
          'illegal_transition',
          'Only a published reply can be liked.',
        );
      }
    }
    const { added, count } = await this.store.transaction(async (manager) => {
      const wasAdded = liked
        ? await this.store.likeReply(reply.id, principal.id, manager)
        : (await this.store.unlikeReply(reply.id, principal.id, manager), false);
      return { added: wasAdded, count: await this.store.recountReplyLikes(reply.id, manager) };
    });
    if (added) {
      await this.announceLike(
        seat.group,
        reply.authorId,
        principal.id,
        discussion.title,
        discussion.id,
        reply.id,
      );
    }
    return count;
  }

  async follow(
    principal: Principal,
    groupId: string,
    discussionId: string,
    following: boolean,
  ): Promise<void> {
    const { seat, discussion } = await this.loadDiscussion(principal, groupId, discussionId);
    if (!following) {
      await this.store.unfollow(discussion.id, principal.id);
      return;
    }
    if (!seat.member && !seat.moderator) {
      throw new DiscussionRejectedError('not_member', 'Join the group to follow its discussions.');
    }
    await this.store.follow(discussion.id, principal.id);
  }

  /* ----------------------------------------------------------------- report */

  async report(
    principal: Principal,
    groupId: string,
    target: { readonly kind: 'discussion' | 'reply'; readonly id: string },
    input: { readonly reason: string; readonly note?: string | undefined },
    context: ConfigContext,
  ): Promise<void> {
    let discussionId: string;
    let replyId: string | null = null;
    let authorId: string | null;
    let group: GroupRow;
    if (target.kind === 'discussion') {
      const loaded = await this.loadDiscussion(principal, groupId, target.id);
      discussionId = loaded.discussion.id;
      authorId = loaded.discussion.authorId;
      group = loaded.seat.group;
    } else {
      const loaded = await this.loadReply(principal, groupId, target.id);
      discussionId = loaded.discussion.id;
      replyId = loaded.reply.id;
      authorId = loaded.reply.authorId;
      group = loaded.seat.group;
    }
    if (authorId === principal.id) {
      throw new DiscussionRejectedError('invalid', 'You cannot report what you wrote.');
    }

    let caseId: string | null = null;
    if (this.trust === undefined) {
      this.logger.warn('TRUST_REPORTS is absent from this process; the report stays local');
    } else {
      try {
        caseId = (
          await this.trust.file(
            principal.id,
            {
              entityType: 'discussion',
              entityId: replyId ?? discussionId,
              reason: input.reason,
              ...(input.note === undefined ? {} : { note: input.note }),
            },
            context,
          )
        ).caseId;
      } catch (error) {
        if (error instanceof TrustReportRefusedError) {
          throw new DiscussionRejectedError(
            error.reason === 'rate_limited' ? 'throttled' : 'invalid',
            error.message,
            { reason: error.reason },
          );
        }
        throw error;
      }
    }

    await this.store.insertReport({
      groupId: group.id,
      discussionId,
      replyId,
      reporterId: principal.id,
      reason: input.reason,
      note: input.note ?? null,
      caseId,
    });
  }

  /* ------------------------------------------------------------- moderation */

  async setLocked(
    principal: Principal,
    groupId: string,
    discussionId: string,
    locked: boolean,
  ): Promise<Discussion> {
    const { seat, discussion } = await this.loadDiscussion(principal, groupId, discussionId);
    this.assertModerator(seat);
    await this.store.transaction(async (manager) =>
      this.store.updateDiscussion(
        discussion.id,
        locked
          ? { lockedAt: new Date(), lockedBy: principal.id }
          : { lockedAt: null, lockedBy: null },
        manager,
      ),
    );
    return this.get(principal, seat.group.id, discussion.id);
  }

  async remove(
    principal: Principal,
    groupId: string,
    target: { readonly kind: 'discussion' | 'reply'; readonly id: string },
    reason: string,
  ): Promise<void> {
    if (target.kind === 'discussion') {
      const { seat, discussion } = await this.loadDiscussion(principal, groupId, target.id);
      this.assertModerator(seat);
      await this.applyRemoval(discussion.id, principal.id, reason);
      return;
    }
    const { seat, reply } = await this.loadReply(principal, groupId, target.id);
    this.assertModerator(seat);
    await this.applyRemoval(reply.id, principal.id, reason);
  }

  async openReports(principal: Principal, groupId: string): Promise<GroupDiscussionReportRow[]> {
    const seat = await this.seat(principal, groupId);
    this.assertModerator(seat);
    return this.store.openReports(seat.group.id, REPORT_QUEUE_MAX);
  }

  async decideReport(
    principal: Principal,
    groupId: string,
    reportId: string,
    decision: CommunityReportDecision,
  ): Promise<void> {
    const seat = await this.seat(principal, groupId);
    this.assertModerator(seat);
    const report = await this.store.findReport(reportId);
    if (report?.groupId !== seat.group.id) throw notFound('report');
    if (report.status !== 'open') {
      throw new DiscussionRejectedError('illegal_transition', 'That report was already decided.');
    }
    if (decision.decision === 'resolved' && decision.removePost === true) {
      await this.applyRemoval(report.replyId ?? report.discussionId, principal.id, decision.reason);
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
   * Take a discussion or a reply down — a tombstone with its reason, counts
   * recomputed, open reports resolved. The id may be either kind: a trust case
   * about a `discussion` names whichever was reported. Idempotent.
   */
  async applyRemoval(postId: string, moderatorId: string | null, reason: string): Promise<boolean> {
    return this.store.transaction(async (manager) => {
      const discussion = await this.store.lockDiscussion(postId, manager);
      if (discussion !== undefined) {
        if (discussion.status === 'removed') return false;
        await this.store.updateDiscussion(
          discussion.id,
          {
            status: 'removed',
            title: null,
            body: null,
            removedBy: moderatorId,
            removalReason: reason,
          },
          manager,
        );
        await this.store.decideReports(
          { discussionId: discussion.id, replyId: null },
          { status: 'resolved', decidedBy: moderatorId, reason },
          manager,
        );
        return true;
      }

      const reply = await this.store.findReply(postId, manager);
      if (reply === undefined) return false;
      await this.store.lockDiscussion(reply.discussionId, manager);
      if (reply.status === 'removed') return false;
      await this.store.updateReply(
        reply.id,
        { status: 'removed', body: null, removedBy: moderatorId, removalReason: reason },
        manager,
      );
      await this.store.recountDiscussion(reply.discussionId, manager);
      await this.store.decideReports(
        { discussionId: reply.discussionId, replyId: reply.id },
        { status: 'resolved', decidedBy: moderatorId, reason },
        manager,
      );
      return true;
    });
  }

  /* ---------------------------------------------------------------- helpers */

  /** The group, if this viewer may see its discussions, and how they stand to it. */
  private async seat(viewer: Principal | null, groupId: string): Promise<Seat> {
    const { row, relation } = await this.viewer.require(viewer, groupId);
    const { hidden } = groupVisibilityFor(
      { status: row.status, visibility: row.visibility, hidden: row.hiddenSections },
      relation,
    );
    if (hidden.includes('discussions')) throw notFound('group');
    const moderator =
      viewer !== null && (await this.rbac.can(viewer.id, DISCUSSION_MODERATE_PERMISSION, row.id));
    return {
      group: row,
      member: relation === 'member' || relation === 'organizer',
      moderator,
      context: await this.groups.configContext(row.locationId),
    };
  }

  private async loadDiscussion(
    viewer: Principal | null,
    groupId: string,
    discussionId: string,
  ): Promise<{ seat: Seat; discussion: GroupDiscussionRow }> {
    const seat = await this.seat(viewer, groupId);
    const discussion = await this.store.findDiscussion(discussionId);
    if (discussion?.groupId !== seat.group.id) throw notFound();
    if (viewer !== null && (await this.isHiddenFrom(viewer, discussion.authorId))) throw notFound();
    return { seat, discussion };
  }

  private async loadReply(
    viewer: Principal | null,
    groupId: string,
    replyId: string,
  ): Promise<{ seat: Seat; reply: GroupDiscussionReplyRow; discussion: GroupDiscussionRow }> {
    const seat = await this.seat(viewer, groupId);
    const reply = await this.store.findReply(replyId);
    if (reply?.groupId !== seat.group.id) throw notFound('reply');
    if (viewer !== null && (await this.isHiddenFrom(viewer, reply.authorId)))
      throw notFound('reply');
    const discussion = await this.store.findDiscussion(reply.discussionId);
    /* c8 ignore next -- a reply cascades with its discussion. */
    if (discussion === undefined) throw notFound();
    return { seat, reply, discussion };
  }

  private async assertMayPost(seat: Seat): Promise<void> {
    if (!(await this.config.get('group.discussions_enabled', seat.context))) {
      throw new DiscussionRejectedError('disabled', 'Discussions are switched off here.');
    }
    if (seat.group.status !== 'approved') {
      throw new DiscussionRejectedError(
        'illegal_transition',
        'This group is not open for discussion.',
      );
    }
    if (!seat.member && !seat.moderator) {
      throw new DiscussionRejectedError(
        'not_member',
        'Join the group to take part in its discussions.',
      );
    }
  }

  private assertOpen(discussion: GroupDiscussionRow, seat: Seat): void {
    if (discussion.status !== 'published') {
      throw new DiscussionRejectedError(
        'illegal_transition',
        'That discussion was deleted or removed.',
      );
    }
    if (
      !isDiscussionOpenTo(
        { status: discussion.status, locked: discussion.lockedAt !== null },
        seat.moderator,
      )
    ) {
      throw new DiscussionRejectedError('locked', 'This discussion is locked.');
    }
  }

  private assertModerator(seat: Seat): void {
    if (!seat.moderator) {
      throw new DiscussionRejectedError(
        'not_member',
        `Moderating discussions needs ${DISCUSSION_MODERATE_PERMISSION} at this group.`,
      );
    }
  }

  private async bounded(
    raw: string,
    key:
      | 'group.discussion_title_max_length'
      | 'group.discussion_body_max_length'
      | 'group.discussion_reply_max_length',
    what: string,
    seat: Seat,
  ): Promise<string> {
    const text = raw.trim();
    const max = await this.config.get(key, seat.context);
    if (text.length === 0)
      throw new DiscussionRejectedError('invalid', `A ${what} needs some text.`);
    if (text.length > max) {
      throw new DiscussionRejectedError('invalid', `A ${what} may be at most ${max} characters.`, {
        field: what,
        max,
      });
    }
    return text;
  }

  private async consumeRate(userId: string, context: ConfigContext): Promise<void> {
    const decision = await consumeFixedWindow(this.redis, {
      prefix: RATE_PREFIX,
      subject: userId,
      limit: await this.config.get('group.discussion_rate_per_hour', context),
      windowSeconds: RATE_WINDOW_SECONDS,
    });
    if (decision.unavailable) {
      this.logger.error(
        'the discussion rate limit could not be consulted and is refusing the post',
      );
    }
    if (!decision.allowed) {
      throw new DiscussionRejectedError('throttled', 'You are posting too quickly.', {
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

  private async presentDiscussions(
    viewer: Principal | null,
    seat: Seat,
    rows: readonly GroupDiscussionRow[],
  ): Promise<Discussion[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const [names, liked, followed, enabled] = await Promise.all([
      this.names.displayNamesOf(authorsOf(rows)),
      viewer === null
        ? Promise.resolve(new Set<string>())
        : this.store.likedDiscussions(viewer.id, ids),
      viewer === null
        ? Promise.resolve(new Set<string>())
        : this.store.followedAmong(viewer.id, ids),
      this.config.get('group.discussions_enabled', seat.context),
    ]);
    const mayPost = enabled && seat.group.status === 'approved' && (seat.member || seat.moderator);

    return rows.map((row) => {
      const published = row.status === 'published';
      const mine = viewer !== null && row.authorId === viewer.id;
      const locked = row.lockedAt !== null;
      return {
        id: row.id,
        groupId: row.groupId,
        author:
          row.authorId === null || !published
            ? null
            : { id: row.authorId, displayName: names.get(row.authorId) ?? null },
        title: published ? row.title : null,
        body: visibleBody(row.status, row.body),
        status: row.status,
        locked,
        likeCount: row.likeCount,
        replyCount: row.replyCount,
        likedByViewer: liked.has(row.id),
        followedByViewer: followed.has(row.id),
        canEdit: mine && published,
        canDelete: mine && published,
        canModerate: seat.moderator,
        canReply: mayPost && isDiscussionOpenTo({ status: row.status, locked }, seat.moderator),
        lastActivityAt: row.lastActivityAt.toISOString(),
        editedAt: row.editedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  private async presentReplies(
    viewer: Principal | null,
    seat: Seat,
    rows: readonly GroupDiscussionReplyRow[],
  ): Promise<DiscussionReply[]> {
    if (rows.length === 0) return [];
    const [names, liked] = await Promise.all([
      this.names.displayNamesOf(authorsOf(rows)),
      viewer === null
        ? Promise.resolve(new Set<string>())
        : this.store.likedReplies(
            viewer.id,
            rows.map((row) => row.id),
          ),
    ]);
    return rows.map((row) => {
      const published = row.status === 'published';
      const mine = viewer !== null && row.authorId === viewer.id;
      return {
        id: row.id,
        discussionId: row.discussionId,
        parentReplyId: row.parentReplyId,
        author:
          row.authorId === null || !published
            ? null
            : { id: row.authorId, displayName: names.get(row.authorId) ?? null },
        body: visibleBody(row.status, row.body),
        status: row.status,
        likeCount: row.likeCount,
        likedByViewer: liked.has(row.id),
        canEdit: mine && published,
        canDelete: mine && published,
        canModerate: seat.moderator && row.status !== 'removed',
        editedAt: row.editedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  private async announceReply(
    group: GroupRow,
    discussion: GroupDiscussionRow,
    replyId: string,
    actorId: string,
  ): Promise<void> {
    try {
      const followers = (await this.store.followerIds(discussion.id)).filter(
        (id) => id !== actorId,
      );
      if (followers.length === 0) return;
      const actorName = (await this.names.displayNamesOf([actorId])).get(actorId) ?? 'Someone';
      await this.notifications.trigger({
        templateKey: 'reviews_content.discussion',
        recipients: followers.map((userId) => ({ userId })),
        variables: {
          actorName,
          groupName: group.name,
          discussionTitle: discussion.title ?? 'a discussion',
          discussionUrl: `/groups/${group.slug}/discussions/${discussion.id}`,
        },
        idempotencyKey: `discussion-reply:${replyId}`,
      });
    } catch (error) {
      this.logger.warn(`could not announce a reply in ${discussion.id}: ${messageOf(error)}`);
    }
  }

  private async announceLike(
    group: GroupRow,
    authorId: string | null,
    actorId: string,
    title: string | null,
    discussionId: string,
    replyId: string | null,
  ): Promise<void> {
    if (authorId === null || authorId === actorId) return;
    try {
      const actorName = (await this.names.displayNamesOf([actorId])).get(actorId) ?? 'Someone';
      await this.notifications.trigger({
        templateKey: 'reviews_content.like',
        recipients: [{ userId: authorId }],
        variables: {
          actorName,
          subjectTitle: title ?? group.name,
          contentUrl: `/groups/${group.slug}/discussions/${discussionId}${replyId === null ? '' : `?reply=${replyId}`}`,
        },
        idempotencyKey: `discussion-like:${replyId ?? discussionId}:${actorId}`,
      });
    } catch (error) {
      this.logger.warn(
        `could not announce a like on ${replyId ?? discussionId}: ${messageOf(error)}`,
      );
    }
  }
}

function authorsOf(rows: readonly { readonly authorId: string | null }[]): string[] {
  return [...new Set(rows.map((row) => row.authorId).filter((id): id is string => id !== null))];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
