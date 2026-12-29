/**
 * `/businesses/:businessId/inbox-automation` and `/saved-replies` — a
 * business's automatic messages and the replies its team keeps to hand
 * (TASK-332 · `INB-2`, PRD §12 q1520).
 *
 * Every route asks `permission.inbox.manage` at the business, the inbox's own
 * key. **No `@Requires()`**: no plan cell names inbox automation (§29 sells no
 * tier of it yet), and the feature is closed for everybody until
 * `inbox.automation_rules` is set — the write answers 409 `not_open` and the
 * read says `rules: null`, so a console can explain itself.
 *
 * Their own paths, not `…/inbox/automation`: `GET …/inbox/:conversationId`
 * would answer a literal segment registered after it (P54's rule across
 * controllers).
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  InboxAutomationWriteSchema,
  SavedReplyWriteSchema,
  fieldErrorsFromZod,
  type InboxAutomationView,
  type ReplyDraft,
  type SavedReply,
} from '@jeiger/contracts';

import { RequiresPermission } from '../../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../../identity/current-user.decorator.js';
import type { Principal } from '../../../identity/identity.types.js';
import { InboxAutomationBodyDto, SavedReplyBodyDto } from './inbox-automation.dto.js';
import {
  InboxAutomationRejectedError,
  InboxAutomationService,
} from './inbox-automation.service.js';
import { InboxRejectedError } from '../business-inbox.service.js';
import { ReplyDraftService } from './reply-draft.service.js';

const PERMISSION = 'permission.inbox.manage';
const SCOPE = { scopeParam: 'businessId' } as const;

async function answer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof InboxAutomationRejectedError)) throw error;
    const body = { message: error.message, reason: error.reason, fieldErrors: error.fieldErrors };
    switch (error.reason) {
      case 'not_found':
        throw new NotFoundException(error.message);
      case 'invalid':
        throw new BadRequestException(body);
      default:
        throw new ConflictException(body);
    }
  }
}

@ApiTags('business-inbox')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId', version: '1' })
export class InboxAutomationController {
  constructor(
    private readonly automation: InboxAutomationService,
    private readonly drafts: ReplyDraftService,
  ) {}

  /**
   * TASK-333. A draft for the reply box. **Nothing is sent**: the person sends
   * through `POST /conversations/:id/messages`, as for any message.
   */
  @Post('inbox/:conversationId/reply-draft')
  @RequiresPermission(PERMISSION, SCOPE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Ask for an AI draft of a reply to this thread. Nothing is sent.',
    description:
      '`aiAvailable` is false when AI is switched off, unconfigured, refused or timed out; `draft` is null then.',
  })
  @ApiOkResponse({ description: 'The draft, or that none is available.' })
  async draft(
    @CurrentUser() principal: Principal,
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('conversationId', ParseUUIDPipe) conversationId: string,
  ): Promise<ReplyDraft> {
    try {
      return await this.drafts.draftFor(businessId, conversationId, {
        userId: principal.id,
        audience: 'business',
        roles: principal.roles,
      });
    } catch (error) {
      if (error instanceof InboxRejectedError) {
        throw new NotFoundException('No such thread for this business.');
      }
      throw error;
    }
  }

  @Get('inbox-automation')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The business’s automatic messages, and the limits they are held to.',
    description: '`rules` is null while inbox automation is closed; nothing is sent then.',
  })
  @ApiOkResponse({ description: 'The settings and the limits.' })
  view(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<InboxAutomationView> {
    return answer(() => this.automation.view(businessId));
  }

  @Put('inbox-automation')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Save the instant reply, the away message and the follow-up sequence.',
    description:
      'Each automatic message is written into the thread, marked automatic. A follow-up stops when the customer replies, opts out, or the thread is closed. No text message is sent.',
  })
  @ApiOkResponse({ description: 'The settings as saved.' })
  @ApiConflictResponse({ description: 'Inbox automation is not available yet.' })
  save(
    @CurrentUser() principal: Principal,
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Body() body: InboxAutomationBodyDto,
  ): Promise<InboxAutomationView> {
    // The whole document, judged by the contracts' strict schema.
    const parsed = InboxAutomationWriteSchema.safeParse(body.settings);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Those settings cannot be saved as written.',
        fieldErrors: fieldErrorsFromZod(parsed.error),
      });
    }
    return answer(() => this.automation.save(businessId, parsed.data, principal.id));
  }

  @Get('saved-replies')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The replies the team keeps to hand, by title.' })
  @ApiOkResponse({ description: 'The saved replies.' })
  async replies(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<{ items: SavedReply[] }> {
    return answer(async () => ({ items: await this.automation.replies(businessId) }));
  }

  @Post('saved-replies')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Save a reply to insert into the composer later.' })
  @ApiCreatedResponse({ description: 'The saved reply.' })
  @ApiConflictResponse({ description: 'Not available yet, or the business is at its limit.' })
  addReply(
    @CurrentUser() principal: Principal,
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Body() body: SavedReplyBodyDto,
  ): Promise<SavedReply> {
    return answer(() => this.automation.addReply(businessId, replyOf(body), principal.id));
  }

  @Put('saved-replies/:replyId')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Change a saved reply.' })
  @ApiOkResponse({ description: 'The saved reply.' })
  editReply(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('replyId', ParseUUIDPipe) replyId: string,
    @Body() body: SavedReplyBodyDto,
  ): Promise<SavedReply> {
    return answer(() => this.automation.editReply(businessId, replyId, replyOf(body)));
  }

  @Delete('saved-replies/:replyId')
  @RequiresPermission(PERMISSION, SCOPE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a saved reply. Never refused for being closed.' })
  @ApiNoContentResponse({ description: 'Removed.' })
  removeReply(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('replyId', ParseUUIDPipe) replyId: string,
  ): Promise<void> {
    return answer(() => this.automation.removeReply(businessId, replyId));
  }
}

function replyOf(body: SavedReplyBodyDto): { title: string; body: string } {
  const parsed = SavedReplyWriteSchema.safeParse({ title: body.title, body: body.body });
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'That reply cannot be saved as written.',
      fieldErrors: fieldErrorsFromZod(parsed.error),
    });
  }
  return parsed.data;
}
