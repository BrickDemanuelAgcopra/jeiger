/**
 * Share Date (P69 · `DATE-6`; PDD §10; feature map §15).
 *
 * Two controllers, because they answer two different callers:
 *
 * - **`/events/:eventId/share-date`** — a dater, signed in. Mint a link (with
 *   optional trusted contacts JEIGER sends it to), read the live one, revoke
 *   it. **No `@Requires()`**: feature map §29 sells no tier of a safety
 *   feature, so there is no feature key to name; the gate is the `share_date`
 *   flag (asked by the service, `countries` targeting is the "geo flag") and
 *   the rule that only a dater of a confirmed Date Event may share it. The
 *   `@Requires` sweep waives both mutating routes as `universal`. Revoking
 *   is not behind the flag at all: a feature turned off must never stop
 *   somebody taking back a link to where they will be.
 * - **`/share-date?t=`** — whoever holds the link, with no account.
 *   `@Public()` and `InvitationThrottle()`, a read only; the token travels as
 *   `t`, which `SENSITIVE_KEYS` redacts from logs and traces. Forged 404,
 *   revoked or expired 410 with the reason, so the page can say which.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { DateShareWriteSchema } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { InvitationThrottle } from '../../../security/throttle-buckets.js';
import type { EntitlementRequest } from '../../entitlement/can/entitlement-context.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { translateDatingError } from '../dating-errors.js';
import {
  CreateDateShareDto,
  DateShareCreatedResponse,
  DateShareEventParamDto,
  DateShareResponse,
  DateShareTokenQueryDto,
  DateShareViewResponse,
} from '../dto/share-date.dto.js';
import { actorOf } from '../preferences/me-dating-filters.controller.js';
import { DateShareService } from './date-share.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('dating')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/share-date', version: '1' })
export class ShareDateController {
  constructor(private readonly shares: DateShareService) {}

  @Post()
  @ApiOperation({
    summary:
      'Share a confirmed Date Event: a revocable, expiring link for trusted contacts (DATE-6).',
    description:
      'Either dater of a confirmed Date Event may share it. The link shows the time, the place and ' +
      'the match, read from the event whenever it is opened, and stops working ' +
      '`share_date.expiry_hours_after_end` after the date ends. Minting another revokes your ' +
      'previous link. `contacts` (at most `share_date.max_contacts`) are sent the link by email ' +
      'or SMS, and told when the date changes. The URL is in this answer only.',
  })
  @ApiCreatedResponse({ type: DateShareCreatedResponse })
  @ApiBadRequestResponse({ description: '`fieldErrors`: a malformed, duplicate or extra contact.' })
  @ApiForbiddenResponse({ description: '`reason: "flag"` — Share Date is not available to you.' })
  @ApiNotFoundResponse({ description: 'No such Date Event of yours.' })
  @ApiConflictResponse({ description: '`not_confirmed` or `unscheduled`: not shareable yet.' })
  async create(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DateShareEventParamDto,
    @Body() body: CreateDateShareDto,
  ): Promise<DateShareCreatedResponse> {
    const parsed = DateShareWriteSchema.safeParse({
      ...asSubmitted(body),
      ...(body.contacts === undefined
        ? {}
        : { contacts: body.contacts.map((c) => asSubmitted(c)) }),
    });
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Those contacts are not well formed.',
        reason: 'invalid',
        fieldErrors: parsed.error.issues.map((issue) => ({
          field: issue.path.map(String).join('.'),
          code: 'invalid',
          message: issue.message,
        })),
      });
    }
    return translateDatingError(async () =>
      this.shares.create(actorOf(principal, request), params.eventId, parsed.data),
    );
  }

  @Get()
  @ApiOperation({ summary: 'Your live Share Date link on this event — without the link itself.' })
  @ApiOkResponse({ type: DateShareResponse })
  @ApiNotFoundResponse({ description: 'You have not shared this date, or revoked it.' })
  async mine(
    @CurrentUser() principal: Principal,
    @Param() params: DateShareEventParamDto,
  ): Promise<DateShareResponse> {
    return translateDatingError(async () => this.shares.mine(principal.id, params.eventId));
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Turn your Share Date link off, at once (DATE-6).',
    description: 'Idempotent. Anyone opening the link is then told it has been turned off.',
  })
  @ApiNoContentResponse({ description: 'Off, or never on.' })
  async revoke(
    @CurrentUser() principal: Principal,
    @Param() params: DateShareEventParamDto,
  ): Promise<void> {
    await this.shares.revoke(principal.id, params.eventId);
  }
}

@ApiTags('dating')
@Public()
@InvitationThrottle()
@Controller({ path: 'share-date', version: '1' })
export class ShareDateLinkController {
  constructor(private readonly shares: DateShareService) {}

  @Get()
  @ApiOperation({
    summary: 'What a Share Date link shows: time, place and match, as the date is now (DATE-6).',
  })
  @ApiOkResponse({ type: DateShareViewResponse })
  @ApiNotFoundResponse({ description: '`share_not_found`: the link does not work.' })
  @ApiGoneResponse({ description: '`share_revoked` or `share_expired`.' })
  async view(@Query() query: DateShareTokenQueryDto): Promise<DateShareViewResponse> {
    return translateDatingError(async () => this.shares.view(query.t));
  }
}
