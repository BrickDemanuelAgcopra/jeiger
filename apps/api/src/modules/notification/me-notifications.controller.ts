/**
 * `/api/v1/me/notifications` — the in-app inbox (`NOT-1`, feature map §32).
 *
 * Three routes and no more: list, mark one read, mark everything read. An inbox
 * item is not deletable by design — it is the record of something the product
 * told the user, and "delete" on that is either a hidden read receipt or a hole
 * in a history someone will later ask about. Retention removes read items after
 * `notification.inbox_retention_days`.
 *
 * **No `@Requires()`.** The PDD §6 `can()` decorator arrives with P14, and there
 * is no feature key here to decorate with: reading your own notifications is not
 * a plan capability, and `FEATURE_KEYS` has no entry for one. The authorization
 * that matters is that every query is scoped by the caller's own id — a caller
 * cannot read or mark another user's item even by guessing a uuid.
 */

import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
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

import { currentUserId, type RequestWithUser } from './current-user.js';
import { InboxItemParamDto, InboxPageResponse, InboxQueryDto } from './dto/notifications.dto.js';
import { InboxService } from './inbox.service.js';
import { INBOX_PAGE_SIZE } from './notification.constants.js';

@ApiTags('me/notifications')
@ApiBearerAuth()
@Controller({ path: 'me/notifications', version: '1' })
export class MeNotificationsController {
  constructor(private readonly inbox: InboxService) {}

  @Get()
  @ApiOperation({
    summary: 'The caller’s in-app inbox, newest first.',
    description:
      'Keyset pagination: pass the previous page’s `nextCursor` as `before`. The unread count is ' +
      'returned alongside so a client can render the badge without a second call.',
  })
  @ApiOkResponse({ type: InboxPageResponse })
  async list(
    @Req() request: RequestWithUser,
    @Query() query: InboxQueryDto,
  ): Promise<InboxPageResponse> {
    const page = await this.inbox.list(
      currentUserId(request),
      query.limit ?? INBOX_PAGE_SIZE,
      query.before === undefined ? undefined : new Date(query.before),
    );
    return { items: [...page.items], unread: page.unread, nextCursor: page.nextCursor };
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Mark one item read.',
    description:
      'Idempotent: an item that is already read answers 404, because the update matches only ' +
      'unread rows — the same answer as "no such item" and "not yours", so the route is not an ' +
      'existence oracle.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No unread item of the caller’s has that id.' })
  async markRead(
    @Req() request: RequestWithUser,
    @Param() params: InboxItemParamDto,
  ): Promise<void> {
    const marked = await this.inbox.markRead(currentUserId(request), params.id);
    if (!marked) throw new NotFoundException('No unread notification with that id.');
  }

  @Post('read-all')
  @ApiOperation({ summary: 'Mark every unread item read.' })
  @ApiOkResponse({ schema: { type: 'object', properties: { marked: { type: 'integer' } } } })
  async markAllRead(@Req() request: RequestWithUser): Promise<{ marked: number }> {
    return { marked: await this.inbox.markAllRead(currentUserId(request)) };
  }
}
