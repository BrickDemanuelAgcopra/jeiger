/**
 * The Talk forum — feature map §19 "Talk forum (categories/cities, threads,
 * replies, report)", Consumer "Post" (P88b · `SOC-4`).
 *
 * ## No `@Requires()` on any route, deliberately
 *
 * `talk_forum` is catalogued with `gates: []` since P08: §29's entitlement
 * matrix sells no forum tier, and starting a thread or replying is something
 * every account does. A route carrying no `@Requires()` is a route the guard
 * never runs, so `ForumService` asks the flag itself, at the two acts that
 * begin something (P82b). Every mutating route here is therefore waived
 * `universal` in `requires-sweep.e2e.test.ts`.
 *
 * ## `@Public()` on the reads
 *
 * A board is public, like a listing's Q&A. The public routes take
 * `@Req() request` and read `request.user ?? null` — never `@CurrentUser()`,
 * which throws for the very visitors `@Public()` admits (P86c). The bearer
 * annotation is per authenticated method rather than on the class (P86b).
 *
 * ## Declaration order
 *
 * `threads` (literal) comes before `threads/:threadId`, and every deeper route
 * ends in a literal segment, so no two routes here are the same shape to the
 * router; `route-shadowing.e2e.test.ts` holds that across controllers.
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
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  ForumReply,
  ForumReplyPage,
  ForumRules,
  ForumThread,
  ForumThreadPage,
} from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { translateForumError } from './forum-errors.js';
import {
  CreateForumThreadDto,
  ForumBoardQueryDto,
  ForumRepliesQueryDto,
  ForumReplyIdParamDto,
  ForumReplyPageResponse,
  ForumReplyResponse,
  ForumReportResponse,
  ForumRulesQueryDto,
  ForumRulesResponse,
  ForumThreadIdParamDto,
  ForumThreadPageResponse,
  ForumThreadResponse,
  ReportForumPostDto,
  UpdateForumThreadDto,
  WriteForumReplyDto,
} from './forum.dto.js';
import { ForumService } from './forum.service.js';

@ApiTags('forum')
@Controller({ path: 'forum', version: '1' })
export class ForumController {
  constructor(private readonly forum: ForumService) {}

  /* --------------------------------------------------------------- reading */

  @Get('rules')
  @Public()
  @ApiOperation({
    summary: 'The forum rules a composer may not set.',
    description:
      'Whether `talk_forum` is on for this caller and city (`open`), whether they may post ' +
      '(`open` and signed in), and the `forum.limits` lengths — far below the wire ceilings a ' +
      'form would otherwise take its `maxlength` from.',
  })
  @ApiOkResponse({ type: ForumRulesResponse })
  @ApiNotFoundResponse({ description: 'The `cityId` names no location.' })
  async rules(
    @Query() query: ForumRulesQueryDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<ForumRules> {
    return translateForumError(async () => this.forum.rules(request.user ?? null, query.cityId));
  }

  @Get('threads')
  @Public()
  @ApiOperation({
    summary: 'A board: threads in a city, a category, both or neither.',
    description:
      'Offset-paged. A `categoryId` includes its descendants. Withdrawn threads appear only ' +
      'while published replies still hang off them. Posts by anybody the caller blocked, or ' +
      'who blocked the caller, are absent.',
  })
  @ApiOkResponse({ type: ForumThreadPageResponse })
  async board(
    @Query() query: ForumBoardQueryDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<ForumThreadPage> {
    return translateForumError(async () =>
      this.forum.board(request.user ?? null, {
        cityId: query.cityId,
        categoryId: query.categoryId,
        sort: query.sort,
        limit: query.limit,
        offset: query.offset,
      }),
    );
  }

  @Get('threads/:threadId')
  @Public()
  @ApiOperation({ summary: 'One thread.' })
  @ApiOkResponse({ type: ForumThreadResponse })
  @ApiNotFoundResponse({ description: 'No such thread, or a blocked author’s.' })
  async get(
    @Param() params: ForumThreadIdParamDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<ForumThread> {
    return translateForumError(async () => this.forum.get(request.user ?? null, params.threadId));
  }

  @Get('threads/:threadId/replies')
  @Public()
  @ApiOperation({
    summary: 'A thread’s replies, oldest first.',
    description: 'A removed reply stays in place as a bodiless tombstone.',
  })
  @ApiOkResponse({ type: ForumReplyPageResponse })
  async replies(
    @Param() params: ForumThreadIdParamDto,
    @Query() query: ForumRepliesQueryDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<ForumReplyPage> {
    return translateForumError(async () =>
      this.forum.replies(request.user ?? null, params.threadId, {
        limit: query.limit,
        offset: query.offset,
      }),
    );
  }

  /* --------------------------------------------------------------- threads */

  @Post('threads')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Start a thread on a city’s board.',
    description:
      '403 `flag` while `talk_forum` is off for this city; 422 with `fieldErrors` for a city ' +
      'that is not a supported city, an inactive category or text over `forum.limits`; 403 ' +
      '`quota` once the day’s allowance is spent.',
  })
  @ApiCreatedResponse({ type: ForumThreadResponse })
  async create(
    @Body() body: CreateForumThreadDto,
    @CurrentUser() principal: Principal,
  ): Promise<ForumThread> {
    return translateForumError(async () =>
      this.forum.create(principal, {
        cityId: body.cityId,
        categoryId: body.categoryId,
        title: body.title,
        body: body.body,
      }),
    );
  }

  @Patch('threads/:threadId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Reword your own thread.',
    description: 'Its city and category stay (q697). Allowed whether or not the flag is on.',
  })
  @ApiOkResponse({ type: ForumThreadResponse })
  async update(
    @Param() params: ForumThreadIdParamDto,
    @Body() body: UpdateForumThreadDto,
    @CurrentUser() principal: Principal,
  ): Promise<ForumThread> {
    return translateForumError(async () =>
      this.forum.update(principal, params.threadId, { title: body.title, body: body.body }),
    );
  }

  @Delete('threads/:threadId')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Withdraw your own thread.',
    description: 'A bodiless tombstone while replies hang off it; gone when nobody answered.',
  })
  @ApiNoContentResponse()
  async delete(
    @Param() params: ForumThreadIdParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await translateForumError(async () => this.forum.delete(principal, params.threadId));
  }

  /* --------------------------------------------------------------- replies */

  @Post('threads/:threadId/replies')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Reply to a thread.',
    description:
      '403 `flag` while `talk_forum` is off for the thread’s city; 409 `locked` on a locked ' +
      'thread; 410 on a withdrawn or removed one.',
  })
  @ApiCreatedResponse({ type: ForumReplyResponse })
  async reply(
    @Param() params: ForumThreadIdParamDto,
    @Body() body: WriteForumReplyDto,
    @CurrentUser() principal: Principal,
  ): Promise<ForumReply> {
    return translateForumError(async () => this.forum.reply(principal, params.threadId, body.body));
  }

  @Patch('replies/:replyId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reword your own reply.' })
  @ApiOkResponse({ type: ForumReplyResponse })
  async updateReply(
    @Param() params: ForumReplyIdParamDto,
    @Body() body: WriteForumReplyDto,
    @CurrentUser() principal: Principal,
  ): Promise<ForumReply> {
    return translateForumError(async () =>
      this.forum.updateReply(principal, params.replyId, body.body),
    );
  }

  @Delete('replies/:replyId')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Withdraw your own reply.' })
  @ApiNoContentResponse()
  async deleteReply(
    @Param() params: ForumReplyIdParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await translateForumError(async () => this.forum.deleteReply(principal, params.replyId));
  }

  /* --------------------------------------------------------------- reports */

  @Post('threads/:threadId/reports')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Report a thread to Trust & Safety.',
    description:
      'Filed as a `talk_post` case. There is no forum-side queue: nobody but Trust & Safety ' +
      'and the Super Admin moderates the forum. Never refused by the flag.',
  })
  @ApiCreatedResponse({ type: ForumReportResponse })
  async reportThread(
    @Param() params: ForumThreadIdParamDto,
    @Body() body: ReportForumPostDto,
    @CurrentUser() principal: Principal,
  ): Promise<ForumReportResponse> {
    return translateForumError(async () =>
      this.forum.report(principal, { kind: 'thread', id: params.threadId }, body),
    );
  }

  @Post('replies/:replyId/reports')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Report a reply to Trust & Safety.' })
  @ApiCreatedResponse({ type: ForumReportResponse })
  async reportReply(
    @Param() params: ForumReplyIdParamDto,
    @Body() body: ReportForumPostDto,
    @CurrentUser() principal: Principal,
  ): Promise<ForumReportResponse> {
    return translateForumError(async () =>
      this.forum.report(principal, { kind: 'reply', id: params.replyId }, body),
    );
  }
}
