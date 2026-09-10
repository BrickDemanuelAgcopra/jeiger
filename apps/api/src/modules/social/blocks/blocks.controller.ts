/**
 * Blocks and reports — `SOC-1`, feature map §19 ("Block / report users").
 *
 * **No `@Requires()`**, for the reason the rest of this module gives, and here
 * it is sharper than elsewhere: blocking somebody is a safety control, and a
 * safety control that a plan could withhold is not one.
 *
 * **Not behind `friends_enabled`.** Turning friends off must not turn blocking
 * off with it.
 *
 * The block list is only ever the caller's own. There is no route that says who
 * has blocked *you* — that is precisely the disclosure a block exists to
 * prevent.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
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

import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  BlockDto,
  BlockListResponse,
  ReportUserDto,
  UserIdParamDto,
  UserReportResponse,
} from '../dto/social.dto.js';
import { MessagingRulesService } from '../messaging/messaging-rules.service.js';
import { resolveSocialContext } from '../social-context.js';
import { BlockRejectedError, BlockService } from './block.service.js';

@ApiTags('blocks')
@ApiBearerAuth()
@Controller({ path: 'blocks', version: '1' })
export class BlocksController {
  constructor(
    private readonly blocks: BlockService,
    private readonly rules: MessagingRulesService,
  ) {}

  /** `GET /blocks` — the accounts this one has blocked. */
  @Get()
  @ApiOperation({ summary: 'The accounts this one has blocked.' })
  @ApiOkResponse({ type: BlockListResponse })
  async list(@CurrentUser() principal: Principal): Promise<BlockListResponse> {
    const rows = await this.blocks.list(principal.id);
    return {
      items: rows.map((row) => ({
        blockedUserId: row.blockedId,
        blockedAt: row.createdAt.toISOString(),
      })),
    };
  }

  /**
   * `POST /blocks` — block an account.
   *
   * Idempotent, and it also removes the friendship and both follows in the same
   * transaction. Unblocking later restores none of them, which is what somebody
   * who blocked a person meant.
   */
  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Block an account, in both directions.',
    description:
      'Removes the friendship and both follows. The block is applied everywhere the platform asks — profiles, messages, friend requests, follows — and is never disclosed to the blocked account.',
  })
  @ApiNoContentResponse()
  async block(@CurrentUser() principal: Principal, @Body() body: BlockDto): Promise<void> {
    await this.run(async () => this.blocks.block(principal.id, body.userId));
  }

  /** `DELETE /blocks/:userId` — lift a block. */
  @Delete(':userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Lift a block. Restores nothing else.' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'This account has not blocked that one.' })
  async unblock(
    @CurrentUser() principal: Principal,
    @Param() params: UserIdParamDto,
  ): Promise<void> {
    await this.run(async () => this.blocks.unblock(principal.id, params.userId));
  }

  /**
   * `POST /blocks/reports` — report an account.
   *
   * Reporting does **not** block. They are two buttons in every product that
   * has both, because "leave me alone" and "somebody should look at this" are
   * different asks.
   */
  @Post('reports')
  @ApiOperation({
    summary: 'Report an account to Trust & Safety.',
    description:
      'Filing the same report twice is one row, not a 409 — a report is not a thing to be told off for repeating.',
  })
  @ApiCreatedResponse({ type: UserReportResponse })
  async report(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Body() body: ReportUserDto,
  ): Promise<UserReportResponse> {
    const context = resolveSocialContext(request);
    const noteRequiredFor = await this.rules.reportNoteRequiredFor(context.config);

    return this.run(async () => {
      const row = await this.blocks.report(
        principal.id,
        {
          reportedUserId: body.userId,
          reason: body.reason,
          note: body.note,
          conversationId: body.conversationId,
        },
        noteRequiredFor,
      );
      return {
        id: row.id,
        reason: row.reason,
        state: row.state,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  private async run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof BlockRejectedError)) throw error;
      switch (error.reason) {
        case 'not_found':
          throw new NotFoundException(error.message);
        case 'self':
        case 'note_required':
          throw new BadRequestException(error.message);
      }
    }
  }
}
