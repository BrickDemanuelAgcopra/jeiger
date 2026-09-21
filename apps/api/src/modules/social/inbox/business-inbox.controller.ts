/**
 * `/businesses/:businessId/inbox` — `INB-1`, feature map §24.
 *
 * ## Two gates, and they answer different questions
 *
 * `@RequiresPermission('permission.inbox.manage', { scopeParam: 'businessId' })`
 * asks **who**: a Manager of *this* business, not of another one. P13's guard
 * resolves it at the business's scope, which is what stops a Manager of one
 * listing from reading another's leads.
 *
 * There is no `@Requires()` here, and it is worth saying why given
 * `permission.inbox.manage` itself declares `gates: ['raq']`. That declaration
 * is the *catalogue* recording which entitlement the permission relates to;
 * running the PDD §6 pipeline on this route would gate reading your own
 * customers' messages behind a Request-a-Quote plan, which is a different
 * product from the one feature map §24 describes — §24 is a P0 requirement with
 * no plan column at all. `raq` gates the quote *flow*, which is P80's.
 *
 * ## Reading the thread is the consumer route
 *
 * There is no message-listing route here. A business team member is a
 * `business`-role participant on the conversation, so they read and reply
 * through `/conversations/:id` exactly as the customer does — one messaging
 * surface, one set of rules, one place where the block check and the rate
 * limits live. What this controller adds is the *inbox*: the cross-thread list,
 * the status taxonomy and the search.
 */

import { Controller, Get, NotFoundException, Param, Patch, Body, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  BusinessIdParamDto,
  BusinessInboxQueryDto,
  BusinessInboxResponse,
  BusinessThreadParamDto,
  ConversationResponse,
  SetThreadStatusDto,
} from '../dto/messaging.dto.js';
import { conversationFields } from '../messaging/conversations.controller.js';
import { BusinessInboxService, InboxRejectedError } from './business-inbox.service.js';
import type { ConversationRow } from '../entities/conversation.entity.js';

const DEFAULT_LIMIT = 25;

@ApiTags('business-inbox')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/inbox', version: '1' })
export class BusinessInboxController {
  constructor(private readonly inbox: BusinessInboxService) {}

  /** `GET /businesses/:businessId/inbox` — the lead list. */
  @Get()
  @RequiresPermission('permission.inbox.manage', { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Every message thread for this business.',
    description:
      'Filtered by feature map §24’s lead status, by what the thread is about (`subjectType`: a venue request, a theme notice, or `none` for a customer’s own message), and searched over the thread title and the AI lead summary. Message bodies live in Cassandra and are not searched here — that is the OpenSearch index’s job.',
  })
  @ApiOkResponse({ type: BusinessInboxResponse })
  async list(
    @Param() params: BusinessIdParamDto,
    @Query() query: BusinessInboxQueryDto,
  ): Promise<BusinessInboxResponse> {
    const result = await this.inbox.list(
      params.businessId,
      { status: query.status, query: query.q, subjectType: query.subjectType },
      { limit: query.limit ?? DEFAULT_LIMIT, offset: query.offset ?? 0 },
    );
    const summaries = await this.inbox.summariesVisible();
    return {
      items: result.items.map((row) => toThreadResponse(row, summaries)),
      total: result.total,
    };
  }

  /**
   * `GET /businesses/:businessId/inbox/:conversationId` — one thread's header.
   *
   * Opening a thread re-syncs the participant rows with the business's current
   * team, so somebody who joined yesterday can answer today. Only additions: a
   * colleague who has left keeps their rows, because their messages have to
   * stay attributable.
   */
  @Get(':conversationId')
  @RequiresPermission('permission.inbox.manage', { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'One thread’s header, with its lead status and AI summary.' })
  @ApiOkResponse({ type: ConversationResponse })
  @ApiNotFoundResponse({ description: 'No such thread for this business.' })
  async thread(@Param() params: BusinessThreadParamDto): Promise<ConversationResponse> {
    return this.run(async () => {
      const conversation = await this.inbox.thread(params.businessId, params.conversationId);
      await this.inbox.refreshTeam(conversation);
      return toThreadResponse(conversation, await this.inbox.summariesVisible());
    });
  }

  /** `PATCH /businesses/:businessId/inbox/:conversationId/status`. */
  @Patch(':conversationId/status')
  @RequiresPermission('permission.inbox.manage', { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Move a thread’s lead status.',
    description:
      '`new`, `open`, `archived` or `spam`. `replied` is set by the platform when somebody on the business side answers — a team that could set it by hand would be a team whose "unanswered leads" number means nothing.',
  })
  @ApiOkResponse({ type: ConversationResponse })
  async setStatus(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessThreadParamDto,
    @Body() body: SetThreadStatusDto,
  ): Promise<ConversationResponse> {
    return this.run(async () => {
      const conversation = await this.inbox.setStatus(
        params.businessId,
        params.conversationId,
        body.status,
        principal.id,
      );
      return toThreadResponse(conversation, await this.inbox.summariesVisible());
    });
  }

  private async run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof InboxRejectedError) throw new NotFoundException(error.message);
      throw error;
    }
  }
}

/**
 * A thread as the inbox renders it.
 *
 * `unreadCount` is zero and `participants` empty: this list is a *business*
 * view, and "unread" on a shared inbox is a per-person fact the consumer route
 * already answers. Filling it here would mean one Cassandra count per row per
 * team member, for a number the screen does not show.
 */
function toThreadResponse(row: ConversationRow, aiSummary: boolean): ConversationResponse {
  return {
    ...conversationFields(row, aiSummary ? row.aiSummary : null),
    unreadCount: 0,
    participants: [],
  };
}
