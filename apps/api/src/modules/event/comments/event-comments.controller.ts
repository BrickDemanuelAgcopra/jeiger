/**
 * Event comments over HTTP (`EVT-9`, `SOC-4`; feature map §19; P50 · TASK-050).
 *
 * | route | who |
 * |---|---|
 * | `GET /events/:eventId/comments` | `@Public()`; the event's own visibility |
 * | `POST /events/:eventId/comments` | a signed-in viewer (a reply names `parentId`) |
 * | `GET /events/:eventId/comments/reports` | whoever may change the event |
 * | `GET /event-comments/:commentId/replies` | `@Public()`; the event's own visibility |
 * | `PATCH`, `DELETE /event-comments/:commentId` | the author |
 * | `PUT`, `DELETE /event-comments/:commentId/like` | a signed-in viewer |
 * | `POST /event-comments/:commentId/report` | a signed-in viewer (filed with Trust & Safety) |
 * | `POST /event-comments/:commentId/remove` | whoever may change the event |
 * | `POST /event-comment-reports/:reportId/decision` | whoever may change the event |
 *
 * A comment's own routes hang off `/event-comments` rather than
 * `/events/comments`, so no pattern here can be read as an event id.
 *
 * ## No `@Requires()`, deliberately
 *
 * Waived in `requires-sweep.e2e.test.ts`: commenting, liking and reporting are
 * `universal` — feature map §29 sells no tier of them, and reporting is never
 * gated — and removing a comment or deciding a report is the organizer running
 * their own event, authorised by `EventAccess.loadEditable` as editing and
 * cancelling are (P43's `universal` waiver). The rules §19 does ask for are
 * config rows enforced in the service (`event.comments_enabled`,
 * `event.comment_*`).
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
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { resolveTrustConfigContext, type TrustRequestContext } from '../../trust/trust-context.js';
import {
  CommentPageQueryDto,
  CommentParamDto,
  CommentReportParamDto,
  CommunityReportListResponse,
  DecideReportDto,
  EventCommentPageResponse,
  EventCommentResponse,
  LikeCountResponse,
  ModeratePostDto,
  ReportPostDto,
  UpdateCommentDto,
  WriteCommentDto,
} from '../dto/event-content.dto.js';
import { EventParamDto } from '../dto/event.dto.js';
import { translateEventError } from '../event-errors.js';
import { EventComments } from './event-comments.service.js';

@ApiTags('event-comments')
@Controller({ path: 'events/:eventId/comments', version: '1' })
export class EventCommentsController {
  constructor(private readonly comments: EventComments) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'An event’s top-level comments, newest or oldest first.' })
  @ApiOkResponse({ type: EventCommentPageResponse })
  @ApiNotFoundResponse({ description: 'No such event, or not one this viewer may see.' })
  async list(
    @Req() request: RequestWithPrincipal,
    @Param() params: EventParamDto,
    @Query() query: CommentPageQueryDto,
  ): Promise<EventCommentPageResponse> {
    return translateEventError(async () =>
      this.comments.list(request.user ?? null, params.eventId, query),
    );
  }

  @Post()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Comment on an event, or reply to a comment on it.',
    description:
      'Published events only, while `event.comments_enabled`. A reply may nest at most ' +
      '`event.comment_thread_max_depth` deep. `event.comment_rate_per_hour` bounds how often.',
  })
  @ApiOkResponse({ type: EventCommentResponse })
  async create(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
    @Body() body: WriteCommentDto,
  ): Promise<EventCommentResponse> {
    return translateEventError(async () =>
      this.comments.create(principal, params.eventId, {
        body: body.body,
        ...(body.parentId === undefined ? {} : { parentId: body.parentId }),
      }),
    );
  }

  @Get('reports')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'The open reports on this event’s comments, for its organizers.' })
  @ApiOkResponse({ type: CommunityReportListResponse })
  async reports(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<CommunityReportListResponse> {
    return translateEventError(async () => ({
      items: (await this.comments.openReports(principal, params.eventId)).map((row) => ({
        id: row.id,
        postId: row.commentId,
        reason: row.reason,
        note: row.note,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
    }));
  }
}

@ApiTags('event-comments')
@Controller({ path: 'event-comments/:commentId', version: '1' })
export class EventCommentController {
  constructor(private readonly comments: EventComments) {}

  @Get('replies')
  @Public()
  @ApiOperation({ summary: 'A comment’s direct replies, oldest first.' })
  @ApiOkResponse({ type: EventCommentPageResponse })
  async replies(
    @Req() request: RequestWithPrincipal,
    @Param() params: CommentParamDto,
    @Query() query: CommentPageQueryDto,
  ): Promise<EventCommentPageResponse> {
    return translateEventError(async () =>
      this.comments.replies(request.user ?? null, params.commentId, query),
    );
  }

  @Patch()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Edit your own comment.' })
  @ApiOkResponse({ type: EventCommentResponse })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: CommentParamDto,
    @Body() body: UpdateCommentDto,
  ): Promise<EventCommentResponse> {
    return translateEventError(async () =>
      this.comments.update(principal, params.commentId, body.body),
    );
  }

  @Delete()
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete your own comment.',
    description: 'A comment with replies stays as a tombstone, so the thread keeps its shape.',
  })
  @ApiNoContentResponse()
  async delete(
    @CurrentUser() principal: Principal,
    @Param() params: CommentParamDto,
  ): Promise<void> {
    await translateEventError(async () => this.comments.delete(principal, params.commentId));
  }

  @Put('like')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Like a comment. Liking twice is one like.' })
  @ApiOkResponse({ type: LikeCountResponse })
  async like(
    @CurrentUser() principal: Principal,
    @Param() params: CommentParamDto,
  ): Promise<LikeCountResponse> {
    return translateEventError(async () => ({
      likeCount: await this.comments.like(principal, params.commentId),
    }));
  }

  @Delete('like')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Take a like back.' })
  @ApiOkResponse({ type: LikeCountResponse })
  async unlike(
    @CurrentUser() principal: Principal,
    @Param() params: CommentParamDto,
  ): Promise<LikeCountResponse> {
    return translateEventError(async () => ({
      likeCount: await this.comments.unlike(principal, params.commentId),
    }));
  }

  @Post('report')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Report a comment to Trust & Safety and the event’s organizers.',
    description: 'The report reasons are `GET /report-reasons?entityType=comment`.',
  })
  @ApiNoContentResponse()
  async report(
    @CurrentUser() principal: Principal,
    @Req() request: TrustRequestContext,
    @Param() params: CommentParamDto,
    @Body() body: ReportPostDto,
  ): Promise<void> {
    await translateEventError(async () =>
      this.comments.report(
        principal,
        params.commentId,
        { reason: body.reason, ...(body.note === undefined ? {} : { note: body.note }) },
        resolveTrustConfigContext(request),
      ),
    );
  }

  @Post('remove')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Take a comment down, as the event’s organizer.',
    description: 'Leaves a tombstone and resolves the open reports on it.',
  })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: CommentParamDto,
    @Body() body: ModeratePostDto,
  ): Promise<void> {
    await translateEventError(async () =>
      this.comments.remove(principal, params.commentId, body.reason),
    );
  }
}

@ApiTags('event-comments')
@ApiBearerAuth()
@Controller({ path: 'event-comment-reports/:reportId', version: '1' })
export class EventCommentReportsController {
  constructor(private readonly comments: EventComments) {}

  @Post('decision')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Decide a report on a comment: resolve (optionally removing it) or dismiss.',
  })
  @ApiNoContentResponse()
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: CommentReportParamDto,
    @Body() body: DecideReportDto,
  ): Promise<void> {
    await translateEventError(async () =>
      this.comments.decideReport(principal, params.reportId, {
        decision: body.decision,
        reason: body.reason,
        ...(body.removePost === undefined ? {} : { removePost: body.removePost }),
      }),
    );
  }
}
