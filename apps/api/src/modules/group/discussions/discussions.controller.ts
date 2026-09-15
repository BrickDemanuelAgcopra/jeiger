/**
 * Group discussions over HTTP (`GRP-4`, `SOC-4`; feature map §10; P50 · TASK-050).
 *
 * | route | gate |
 * |---|---|
 * | `GET /groups/:groupId/discussions`, `GET …/:discussionId`, `GET …/:discussionId/replies` | `@Public()`; the group's visibility and its `discussions` section |
 * | `POST /groups/:groupId/discussions`, `POST …/:discussionId/replies` | a member or organizer, in the service |
 * | `PATCH`, `DELETE …/:discussionId`; `PATCH`, `DELETE /groups/:groupId/discussion-replies/:replyId` | the author, in the service |
 * | `PUT`, `DELETE …/like`; `PUT`, `DELETE …/:discussionId/follow`; `POST …/report` | a member (report: any reader), in the service |
 * | `PUT`, `DELETE …/:discussionId/lock`; `POST …/remove`; `GET`, `POST /groups/:groupId/discussion-reports…` | `@RequiresPermission('permission.discussion.moderate', { scopeParam: 'groupId' })` |
 *
 * ## Why taking part carries no `@Requires()` and no permission on the route
 *
 * Waived as `universal` in `requires-sweep.e2e.test.ts`, as joining the group
 * is: feature map §29 sells no tier of talking in a group you belong to, and
 * "belongs" is a membership row the service reads, not a permission. What the
 * organizer does is §10's own permission, `permission.discussion.moderate`, at
 * this group's scope — held by the Primary, Co- and Assistant Organizers and
 * Network Admins.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { resolveTrustConfigContext, type TrustRequestContext } from '../../trust/trust-context.js';
import {
  DecideDiscussionReportDto,
  DiscussionBoardQueryDto,
  DiscussionBoardResponse,
  DiscussionLikeCountResponse,
  DiscussionParamDto,
  DiscussionReplyPageResponse,
  DiscussionReplyParamDto,
  DiscussionReplyResponse,
  DiscussionReportListResponse,
  DiscussionReportParamDto,
  DiscussionResponse,
  ModerateDiscussionPostDto,
  ReportDiscussionPostDto,
  UpdateDiscussionDto,
  UpdateDiscussionReplyDto,
  WriteDiscussionDto,
  WriteDiscussionReplyDto,
} from '../dto/group-discussion.dto.js';
import { GroupParamDto } from '../dto/group.dto.js';
import { translateGroupError } from '../group-errors.js';
import { DISCUSSION_MODERATE_PERMISSION, DiscussionService } from './discussion.service.js';

@ApiTags('group-discussions')
@Controller({ path: 'groups/:groupId/discussions', version: '1' })
export class GroupDiscussionsController {
  constructor(private readonly discussions: DiscussionService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'A group’s discussion board, sorted (`group.discussion_default_sort`).',
  })
  @ApiOkResponse({ type: DiscussionBoardResponse })
  async board(
    @Req() request: RequestWithPrincipal,
    @Param() params: GroupParamDto,
    @Query() query: DiscussionBoardQueryDto,
  ): Promise<DiscussionBoardResponse> {
    return translateGroupError(async () =>
      this.discussions.board(request.user ?? null, params.groupId, query),
    );
  }

  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Start a discussion. Members and organizers of an approved group.' })
  @ApiOkResponse({ type: DiscussionResponse })
  async create(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
    @Body() body: WriteDiscussionDto,
  ): Promise<DiscussionResponse> {
    return translateGroupError(async () =>
      this.discussions.create(principal, params.groupId, { title: body.title, body: body.body }),
    );
  }

  @Get(':discussionId')
  @Public()
  @ApiOperation({ summary: 'One discussion.' })
  @ApiOkResponse({ type: DiscussionResponse })
  async read(
    @Req() request: RequestWithPrincipal,
    @Param() params: DiscussionParamDto,
  ): Promise<DiscussionResponse> {
    return translateGroupError(async () =>
      this.discussions.get(request.user ?? null, params.groupId, params.discussionId),
    );
  }

  @Patch(':discussionId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Edit your own discussion.' })
  @ApiOkResponse({ type: DiscussionResponse })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionParamDto,
    @Body() body: UpdateDiscussionDto,
  ): Promise<DiscussionResponse> {
    return translateGroupError(async () =>
      this.discussions.update(principal, params.groupId, params.discussionId, body),
    );
  }

  @Delete(':discussionId')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete your own discussion; one with replies stays as a tombstone.' })
  @ApiNoContentResponse()
  async delete(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionParamDto,
  ): Promise<void> {
    await translateGroupError(async () =>
      this.discussions.delete(principal, params.groupId, params.discussionId),
    );
  }

  @Get(':discussionId/replies')
  @Public()
  @ApiOperation({ summary: 'A discussion’s replies, oldest first.' })
  @ApiOkResponse({ type: DiscussionReplyPageResponse })
  async replies(
    @Req() request: RequestWithPrincipal,
    @Param() params: DiscussionParamDto,
    @Query() query: DiscussionBoardQueryDto,
  ): Promise<DiscussionReplyPageResponse> {
    return translateGroupError(async () =>
      this.discussions.replies(request.user ?? null, params.groupId, params.discussionId, {
        ...(query.limit === undefined ? {} : { limit: query.limit }),
        ...(query.offset === undefined ? {} : { offset: query.offset }),
      }),
    );
  }

  @Post(':discussionId/replies')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Reply to a discussion, or to a reply in it.',
    description: 'A locked discussion takes replies from its moderators only. Replying follows it.',
  })
  @ApiOkResponse({ type: DiscussionReplyResponse })
  async reply(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionParamDto,
    @Body() body: WriteDiscussionReplyDto,
  ): Promise<DiscussionReplyResponse> {
    return translateGroupError(async () =>
      this.discussions.reply(principal, params.groupId, params.discussionId, {
        body: body.body,
        ...(body.parentReplyId === undefined ? {} : { parentReplyId: body.parentReplyId }),
      }),
    );
  }

  @Put(':discussionId/like')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Like a discussion.' })
  @ApiOkResponse({ type: DiscussionLikeCountResponse })
  async like(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionParamDto,
  ): Promise<DiscussionLikeCountResponse> {
    return translateGroupError(async () => ({
      likeCount: await this.discussions.like(
        principal,
        params.groupId,
        { kind: 'discussion', id: params.discussionId },
        true,
      ),
    }));
  }

  @Delete(':discussionId/like')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Take a like back.' })
  @ApiOkResponse({ type: DiscussionLikeCountResponse })
  async unlike(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionParamDto,
  ): Promise<DiscussionLikeCountResponse> {
    return translateGroupError(async () => ({
      likeCount: await this.discussions.like(
        principal,
        params.groupId,
        { kind: 'discussion', id: params.discussionId },
        false,
      ),
    }));
  }

  @Put(':discussionId/follow')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Follow a discussion: hear about its replies.' })
  @ApiNoContentResponse()
  async follow(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionParamDto,
  ): Promise<void> {
    await translateGroupError(async () =>
      this.discussions.follow(principal, params.groupId, params.discussionId, true),
    );
  }

  @Delete(':discussionId/follow')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Stop following a discussion.' })
  @ApiNoContentResponse()
  async unfollow(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionParamDto,
  ): Promise<void> {
    await translateGroupError(async () =>
      this.discussions.follow(principal, params.groupId, params.discussionId, false),
    );
  }

  @Post(':discussionId/report')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Report a discussion to Trust & Safety and the group’s moderators.',
    description: 'The report reasons are `GET /report-reasons?entityType=discussion`.',
  })
  @ApiNoContentResponse()
  async report(
    @CurrentUser() principal: Principal,
    @Req() request: TrustRequestContext,
    @Param() params: DiscussionParamDto,
    @Body() body: ReportDiscussionPostDto,
  ): Promise<void> {
    await translateGroupError(async () =>
      this.discussions.report(
        principal,
        params.groupId,
        { kind: 'discussion', id: params.discussionId },
        { reason: body.reason, ...(body.note === undefined ? {} : { note: body.note }) },
        resolveTrustConfigContext(request),
      ),
    );
  }

  @Put(':discussionId/lock')
  @ApiBearerAuth()
  @RequiresPermission(DISCUSSION_MODERATE_PERMISSION, { scopeParam: 'groupId' })
  @ApiOperation({ summary: 'Lock a discussion: no more replies or likes from members.' })
  @ApiOkResponse({ type: DiscussionResponse })
  async lock(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionParamDto,
  ): Promise<DiscussionResponse> {
    return translateGroupError(async () =>
      this.discussions.setLocked(principal, params.groupId, params.discussionId, true),
    );
  }

  @Delete(':discussionId/lock')
  @ApiBearerAuth()
  @RequiresPermission(DISCUSSION_MODERATE_PERMISSION, { scopeParam: 'groupId' })
  @ApiOperation({ summary: 'Unlock a discussion.' })
  @ApiOkResponse({ type: DiscussionResponse })
  async unlock(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionParamDto,
  ): Promise<DiscussionResponse> {
    return translateGroupError(async () =>
      this.discussions.setLocked(principal, params.groupId, params.discussionId, false),
    );
  }

  @Post(':discussionId/remove')
  @ApiBearerAuth()
  @RequiresPermission(DISCUSSION_MODERATE_PERMISSION, { scopeParam: 'groupId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Take a discussion down. Leaves a tombstone; resolves its reports.' })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionParamDto,
    @Body() body: ModerateDiscussionPostDto,
  ): Promise<void> {
    await translateGroupError(async () =>
      this.discussions.remove(
        principal,
        params.groupId,
        { kind: 'discussion', id: params.discussionId },
        body.reason,
      ),
    );
  }
}

@ApiTags('group-discussions')
@ApiBearerAuth()
@Controller({ path: 'groups/:groupId/discussion-replies/:replyId', version: '1' })
export class GroupDiscussionRepliesController {
  constructor(private readonly discussions: DiscussionService) {}

  @Patch()
  @ApiOperation({ summary: 'Edit your own reply.' })
  @ApiOkResponse({ type: DiscussionReplyResponse })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionReplyParamDto,
    @Body() body: UpdateDiscussionReplyDto,
  ): Promise<DiscussionReplyResponse> {
    return translateGroupError(async () =>
      this.discussions.updateReply(principal, params.groupId, params.replyId, body.body),
    );
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete your own reply; one with replies stays as a tombstone.' })
  @ApiNoContentResponse()
  async delete(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionReplyParamDto,
  ): Promise<void> {
    await translateGroupError(async () =>
      this.discussions.deleteReply(principal, params.groupId, params.replyId),
    );
  }

  @Put('like')
  @ApiOperation({ summary: 'Like a reply.' })
  @ApiOkResponse({ type: DiscussionLikeCountResponse })
  async like(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionReplyParamDto,
  ): Promise<DiscussionLikeCountResponse> {
    return translateGroupError(async () => ({
      likeCount: await this.discussions.like(
        principal,
        params.groupId,
        { kind: 'reply', id: params.replyId },
        true,
      ),
    }));
  }

  @Delete('like')
  @ApiOperation({ summary: 'Take a like back.' })
  @ApiOkResponse({ type: DiscussionLikeCountResponse })
  async unlike(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionReplyParamDto,
  ): Promise<DiscussionLikeCountResponse> {
    return translateGroupError(async () => ({
      likeCount: await this.discussions.like(
        principal,
        params.groupId,
        { kind: 'reply', id: params.replyId },
        false,
      ),
    }));
  }

  @Post('report')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Report a reply to Trust & Safety and the group’s moderators.' })
  @ApiNoContentResponse()
  async report(
    @CurrentUser() principal: Principal,
    @Req() request: TrustRequestContext,
    @Param() params: DiscussionReplyParamDto,
    @Body() body: ReportDiscussionPostDto,
  ): Promise<void> {
    await translateGroupError(async () =>
      this.discussions.report(
        principal,
        params.groupId,
        { kind: 'reply', id: params.replyId },
        { reason: body.reason, ...(body.note === undefined ? {} : { note: body.note }) },
        resolveTrustConfigContext(request),
      ),
    );
  }

  @Post('remove')
  @RequiresPermission(DISCUSSION_MODERATE_PERMISSION, { scopeParam: 'groupId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Take a reply down. Leaves a tombstone; resolves its reports.' })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionReplyParamDto,
    @Body() body: ModerateDiscussionPostDto,
  ): Promise<void> {
    await translateGroupError(async () =>
      this.discussions.remove(
        principal,
        params.groupId,
        { kind: 'reply', id: params.replyId },
        body.reason,
      ),
    );
  }
}

@ApiTags('group-discussions')
@ApiBearerAuth()
@Controller({ path: 'groups/:groupId/discussion-reports', version: '1' })
export class GroupDiscussionReportsController {
  constructor(private readonly discussions: DiscussionService) {}

  @Get()
  @RequiresPermission(DISCUSSION_MODERATE_PERMISSION, { scopeParam: 'groupId' })
  @ApiOperation({ summary: 'The group’s moderation queue: open reports on its discussions.' })
  @ApiOkResponse({ type: DiscussionReportListResponse })
  async list(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
  ): Promise<DiscussionReportListResponse> {
    return translateGroupError(async () => ({
      items: (await this.discussions.openReports(principal, params.groupId)).map((row) => ({
        id: row.id,
        discussionId: row.discussionId,
        replyId: row.replyId,
        reason: row.reason,
        note: row.note,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
    }));
  }

  @Post(':reportId/decision')
  @RequiresPermission(DISCUSSION_MODERATE_PERMISSION, { scopeParam: 'groupId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Resolve (optionally removing the post) or dismiss a report.' })
  @ApiNoContentResponse()
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: DiscussionReportParamDto,
    @Body() body: DecideDiscussionReportDto,
  ): Promise<void> {
    await translateGroupError(async () =>
      this.discussions.decideReport(principal, params.groupId, params.reportId, {
        decision: body.decision,
        reason: body.reason,
        ...(body.removePost === undefined ? {} : { removePost: body.removePost }),
      }),
    );
  }
}
