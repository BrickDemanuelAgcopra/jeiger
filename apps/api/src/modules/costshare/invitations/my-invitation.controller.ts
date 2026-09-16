/**
 * `/api/v1/events/:eventId/invitation` — the same form in-app (`CS-5`; PDD §8.4:
 * "for logged-in app users the same form appears in-app and the token is
 * bypassed via session").
 *
 * The session says who is answering: the account's own participant row on the
 * event. Somebody who is not on the list, or an event not yet sent, is a 404.
 * An answer here spends the emailed link too, so the link then answers 409.
 *
 * **No `@Requires()`, waived `universal`**: answering an invitation you were
 * sent is not a tier of anything — feature map §29 sells making events, not
 * replying to one — and a lapsed plan must not leave somebody unable to decline.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiGoneResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { InvitationAnswerSchema } from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { InvitationThrottle } from '../../../security/throttle-buckets.js';
import type { EntitlementRequest } from '../../entitlement/can/entitlement-context.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { translateCostShareError } from '../costshare-errors.js';
import {
  InvitationAnswerDto,
  InvitationAnswerResultResponse,
  InvitationParamDto,
  InvitationViewResponse,
} from '../dto/invitation.dto.js';
import { contextOf, malformed } from './invitations.controller.js';
import { InvitationService } from './invitation.service.js';

@ApiTags('invitations')
@ApiBearerAuth()
@InvitationThrottle()
@Controller({ path: 'events/:eventId/invitation', version: '1' })
export class MyInvitationController {
  constructor(private readonly invitations: InvitationService) {}

  @Get()
  @ApiOperation({ summary: 'My invitation to this event, in-app (CS-5).' })
  @ApiOkResponse({ type: InvitationViewResponse })
  @ApiNotFoundResponse({ description: 'Not on the list, or the invitations were not sent.' })
  async view(
    @CurrentUser() principal: Principal,
    @Req() request: EntitlementRequest,
    @Param() params: InvitationParamDto,
  ): Promise<InvitationViewResponse> {
    return translateCostShareError(async () =>
      this.invitations.viewForUser(params.eventId, principal.id, contextOf(request)),
    );
  }

  @Post('respond')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiOperation({ summary: 'Approve, reject or counter-propose in-app (CS-5).' })
  @ApiOkResponse({ type: InvitationAnswerResultResponse })
  @ApiBadRequestResponse({ description: '`errors`: structured field errors.' })
  @ApiNotFoundResponse({ description: 'Not on the list, or the invitations were not sent.' })
  @ApiConflictResponse({ description: 'Already answered, or the event takes no answers.' })
  @ApiGoneResponse({ description: '`invitation_expired`.' })
  async respond(
    @CurrentUser() principal: Principal,
    @Req() request: EntitlementRequest,
    @Param() params: InvitationParamDto,
    @Body() body: InvitationAnswerDto,
  ): Promise<InvitationAnswerResultResponse> {
    // `asSubmitted`, not `body` — the same reason as the link route; see
    // `as-submitted.ts`.
    const parsed = InvitationAnswerSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw malformed(parsed.error.issues);
    return translateCostShareError(async () =>
      this.invitations.respondForUser(
        params.eventId,
        principal.id,
        parsed.data,
        contextOf(request),
      ),
    );
  }
}
