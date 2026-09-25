/**
 * Content ▸ Talk — feature map §19's Super Admin column, "Forum admin,
 * taxonomy, moderation", and §40's `Content ├ … ├ Talk` (P88b · `SOC-4`).
 *
 * Every route carries `@AdminOnly()` **and** names
 * `permission.content.moderate`, which is what `/admin/qa`, `/admin/reviews`
 * and `/admin/business-posts` already ask: §40 files Talk under Content, a
 * nav node names what its routes ask (P55), and both the Content Moderator and
 * the Community Manager hold it. No new permission — a forum post is content.
 *
 * ## The three columns
 *
 * - **Moderation**: every thread in any status, a thread's replies in any
 *   status, remove (a tombstone with its reason) and lock. Each decision writes
 *   its `admin_audit` row **inside its own transaction**, and not at all when
 *   nothing changed.
 * - **Taxonomy**: which categories and cities threads are filed under and how
 *   many each carries. The categories and cities themselves are edited where
 *   they always were — `/admin/categories` and `/admin/locations` — because
 *   the forum has no vocabulary of its own (q696).
 * - **Forum admin**: the `forum.*` rows and the `talk_forum` flag, resolved and
 *   **explained, not edited**; both have an audited editor already (P74).
 *
 * There is no business- or organizer-side twin: §19 gives that column "—".
 */

import { Body, Controller, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DEFAULT_PAGE_SIZE } from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import type { ForumReplyRow, ForumThreadRow } from '../entities/forum.entity.js';
import { translateForumError } from './forum-errors.js';
import {
  AdminForumDecisionResponse,
  AdminForumQueryDto,
  AdminForumRepliesQueryDto,
  AdminForumReplyListResponse,
  AdminForumSettingsResponse,
  AdminForumTaxonomyResponse,
  AdminForumThreadListResponse,
  AdminForumThreadResponse,
  ForumReplyIdParamDto,
  ForumThreadIdParamDto,
  LockForumThreadDto,
  ModerateForumPostDto,
} from './forum.dto.js';
import { ForumService } from './forum.service.js';
import { ForumStore, type ForumPostKind } from './forum.store.js';

/** The `admin_audit` actions this console writes. */
export const FORUM_AUDIT_ACTIONS = {
  removeThread: 'forum.thread.remove',
  removeReply: 'forum.reply.remove',
  lockThread: 'forum.thread.lock',
  unlockThread: 'forum.thread.unlock',
} as const;

export const FORUM_AUDIT_ENTITY_TYPES = {
  thread: 'forum_thread',
  reply: 'forum_reply',
} as const;

@ApiTags('admin-forum')
@ApiBearerAuth()
@Controller({ path: 'admin/forum', version: '1' })
@AdminOnly()
export class AdminForumController {
  constructor(
    private readonly forum: ForumService,
    private readonly store: ForumStore,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
  ) {}

  /* ------------------------------------------------------------ moderation */

  @Get('threads')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'Every thread, any board, any status.',
    description:
      'Unfiltered by status unless asked: `removed` is the appeal list and `deleted` is what ' +
      'an author withdrew, and a moderator reading a complaint needs both.',
  })
  @ApiOkResponse({ type: AdminForumThreadListResponse })
  async threads(@Query() query: AdminForumQueryDto): Promise<AdminForumThreadListResponse> {
    const filter = {
      cityId: query.cityId,
      categoryId: query.categoryId,
      statuses: query.status,
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      offset: query.offset ?? 0,
    };
    const [rows, total] = await Promise.all([
      this.store.listForModeration(filter),
      this.store.countForModeration(filter),
    ]);
    return { items: rows.map((row) => adminThread(row)), total };
  }

  @Get('threads/:threadId')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'One thread, any status (P88f).',
    description:
      'What the moderation screen for one thread heads with. The public read answers ' +
      '`published` threads only, and a moderator reading an appeal needs the removed one.',
  })
  @ApiOkResponse({ type: AdminForumThreadResponse })
  async thread(@Param() params: ForumThreadIdParamDto): Promise<AdminForumThreadResponse> {
    const row = await this.store.findThread(params.threadId);
    if (row === undefined) throw new NotFoundException('No such thread.');
    return adminThread(row);
  }

  @Get('threads/:threadId/replies')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({ summary: 'A thread’s replies in every status, oldest first.' })
  @ApiOkResponse({ type: AdminForumReplyListResponse })
  async replies(
    @Param() params: ForumThreadIdParamDto,
    @Query() query: AdminForumRepliesQueryDto,
  ): Promise<AdminForumReplyListResponse> {
    const { rows, total } = await this.store.repliesForModeration(params.threadId, {
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      offset: query.offset ?? 0,
    });
    return { items: rows.map((row) => adminReply(row)), total };
  }

  @Post('threads/:threadId/remove')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'Take a thread down.',
    description:
      '`removed`, not `deleted`: the reason stays on the row for the author’s appeal and is ' +
      'shown to no other reader. Its replies stand — they are other people’s words.',
  })
  @ApiOkResponse({ type: AdminForumDecisionResponse })
  async removeThread(
    @Param() params: ForumThreadIdParamDto,
    @Body() body: ModerateForumPostDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdminForumDecisionResponse> {
    return this.remove('thread', params.threadId, body.reason, principal);
  }

  @Post('replies/:replyId/remove')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'Take a reply down.',
    description: 'Its thread’s `reply_count` is recomputed in the same transaction.',
  })
  @ApiOkResponse({ type: AdminForumDecisionResponse })
  async removeReply(
    @Param() params: ForumReplyIdParamDto,
    @Body() body: ModerateForumPostDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdminForumDecisionResponse> {
    return this.remove('reply', params.replyId, body.reason, principal);
  }

  @Post('threads/:threadId/lock')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'Lock a thread against new replies, or reopen it.',
    description:
      'A locked thread stays readable and reportable; nobody may reply, its author included.',
  })
  @ApiOkResponse({ type: AdminForumDecisionResponse })
  async lock(
    @Param() params: ForumThreadIdParamDto,
    @Body() body: LockForumThreadDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdminForumDecisionResponse> {
    const applied = await translateForumError(async () =>
      this.forum.setLocked(params.threadId, principal.id, body.locked, async (manager) =>
        this.audit.record(
          {
            actorId: principal.id,
            action: body.locked ? FORUM_AUDIT_ACTIONS.lockThread : FORUM_AUDIT_ACTIONS.unlockThread,
            entityType: FORUM_AUDIT_ENTITY_TYPES.thread,
            entityId: params.threadId,
            before: { locked: !body.locked },
            after: { locked: body.locked },
          },
          manager,
        ),
      ),
    );
    return { applied };
  }

  /* -------------------------------------------------------------- taxonomy */

  @Get('taxonomy')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'The categories and cities threads are filed under, with their thread counts.',
    description:
      '`name: null` marks a category or city that no longer resolves. Edit the vocabulary ' +
      'itself at `/admin/categories` and `/admin/locations`: the forum has none of its own.',
  })
  @ApiOkResponse({ type: AdminForumTaxonomyResponse })
  async taxonomy(): Promise<AdminForumTaxonomyResponse> {
    return this.forum.taxonomy();
  }

  /* ----------------------------------------------------------- forum admin */

  @Get('settings')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'The rules behind the forum, resolved, and where each one is edited.',
    description:
      'Read-only. Every value is a `forum.*` config row or the `talk_forum` flag, and both ' +
      'have an audited editor already.',
  })
  @ApiOkResponse({ type: AdminForumSettingsResponse })
  async settings(): Promise<AdminForumSettingsResponse> {
    const [limits, defaultSort] = await Promise.all([
      this.config.get('forum.limits', {}),
      this.config.get('forum.default_sort', {}),
    ]);
    return {
      limits,
      defaultSort,
      flagKeys: ['talk_forum'],
      editors: {
        'forum.*': '/admin/config',
        talk_forum: '/admin/flags',
        categories: '/admin/categories',
        cities: '/admin/locations',
      },
    };
  }

  /**
   * One removal, its audit row written **inside the same transaction**, and
   * none when the post was already removed — so a retry writes no second
   * receipt into the append-only `admin_audit`.
   */
  private async remove(
    kind: ForumPostKind,
    postId: string,
    reason: string,
    principal: Principal,
  ): Promise<AdminForumDecisionResponse> {
    const applied = await this.forum.applyRemoval(
      kind,
      postId,
      principal.id,
      reason,
      async (manager) =>
        this.audit.record(
          {
            actorId: principal.id,
            action:
              kind === 'thread'
                ? FORUM_AUDIT_ACTIONS.removeThread
                : FORUM_AUDIT_ACTIONS.removeReply,
            entityType: FORUM_AUDIT_ENTITY_TYPES[kind],
            entityId: postId,
            after: { status: 'removed', reason },
          },
          manager,
        ),
    );
    return { applied };
  }
}

function adminThread(row: ForumThreadRow): AdminForumThreadListResponse['items'][number] {
  return {
    id: row.id,
    cityId: row.locationId,
    categoryId: row.categoryId,
    authorId: row.authorId,
    title: row.title,
    body: row.body,
    status: row.status,
    locked: row.lockedAt !== null,
    replyCount: row.replyCount,
    removalReason: row.removalReason,
    lastActivityAt: row.lastActivityAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

function adminReply(row: ForumReplyRow): AdminForumReplyListResponse['items'][number] {
  return {
    id: row.id,
    threadId: row.threadId,
    authorId: row.authorId,
    body: row.body,
    status: row.status,
    removalReason: row.removalReason,
    createdAt: row.createdAt.toISOString(),
  };
}
