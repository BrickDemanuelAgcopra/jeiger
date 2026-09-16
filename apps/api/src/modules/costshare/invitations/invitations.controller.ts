/**
 * `/api/v1/i/:eventId` — the invitation form by link (`CS-5`; PDD §8.4, §15).
 *
 * | route | who | refusals |
 * |---|---|---|
 * | `GET  /i/:eventId?t=` | anybody holding the link | 404 forged · 409 spent · 410 expired |
 * | `POST /i/:eventId/respond` | the same, bound to `participantId` | as above, plus 400 field errors and 409 illegal move |
 *
 * **`@Public()`, no `@Requires()`, waived `signed-callback` in the sweep**: the
 * caller may have no account, so there is no principal for the `can()`
 * pipeline to ask about; what authorises the request is a mailed single-use
 * token checked inside the handler — the unsubscribe link's arrangement.
 *
 * **`@InvitationThrottle()`** on both — the bucket `security/throttle-buckets.ts`
 * sized for token redemption — and **`@RequiresIdempotencyKey()`** on the answer
 * (CLAUDE.md: "Idempotency keys required on payment/invitation endpoints"), so
 * a form resubmitted after a dropped connection gets its first answer back
 * rather than a 409 for its own spent link.
 *
 * The token is a query parameter on the GET because the link is (PDD §8.4);
 * `t` is therefore in the log and span redaction lists. The POST takes it in the
 * body.
 */

import {
  BadRequestException,
  Body,
  Controller,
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
  ApiConflictResponse,
  ApiGoneResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { InvitationLinkAnswerSchema, type ConfigContext } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { InvitationThrottle } from '../../../security/throttle-buckets.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { translateCostShareError } from '../costshare-errors.js';
import {
  InvitationAnswerResultResponse,
  InvitationLinkAnswerDto,
  InvitationParamDto,
  InvitationTokenQueryDto,
  InvitationViewResponse,
} from '../dto/invitation.dto.js';
import { InvitationService } from './invitation.service.js';

@ApiTags('invitations')
@Public()
@InvitationThrottle()
@Controller({ path: 'i/:eventId', version: '1' })
export class InvitationsController {
  constructor(private readonly invitations: InvitationService) {}

  @Get()
  @ApiOperation({
    summary: 'The invitation form by link: event summary, table and form schema (CS-5).',
  })
  @ApiOkResponse({ type: InvitationViewResponse })
  @ApiNotFoundResponse({ description: 'No such event, or a token that was never issued for it.' })
  @ApiConflictResponse({ description: '`invitation_used`: the link has already been answered.' })
  @ApiGoneResponse({ description: '`invitation_expired`.' })
  async view(
    @Req() request: EntitlementRequest,
    @Param() params: InvitationParamDto,
    @Query() query: InvitationTokenQueryDto,
  ): Promise<InvitationViewResponse> {
    return translateCostShareError(async () =>
      this.invitations.viewByToken(params.eventId, query.t, contextOf(request)),
    );
  }

  @Post('respond')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Approve, reject or counter-propose by link (CS-5).',
    description:
      'Bound to the token and the participant it was issued to. Single-use: any answer spends ' +
      'the link. A counter takes `pct` (one of `costshare.pct_steps`; not under the RPS ' +
      'Challenge), `startsAt` (future) and/or `venueId` (a bookable venue).',
  })
  @ApiOkResponse({ type: InvitationAnswerResultResponse })
  @ApiBadRequestResponse({ description: '`errors`: structured field errors.' })
  @ApiNotFoundResponse({ description: 'Forged token, or a participant id it was not issued to.' })
  @ApiConflictResponse({ description: '`invitation_used`, or `illegal_transition`.' })
  @ApiGoneResponse({ description: '`invitation_expired`.' })
  async respond(
    @Req() request: EntitlementRequest,
    @Param() params: InvitationParamDto,
    @Body() body: InvitationLinkAnswerDto,
  ): Promise<InvitationAnswerResultResponse> {
    // `asSubmitted`, not `body`: a DTO instance carries every declared optional
    // field as an own `undefined` key, and the approve/reject branch of this
    // union is `.strict()`. See `as-submitted.ts` — this is what made every
    // approve and every reject a 400.
    const parsed = InvitationLinkAnswerSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw malformed(parsed.error.issues);
    return translateCostShareError(async () =>
      this.invitations.respondByToken(params.eventId, parsed.data, contextOf(request)),
    );
  }
}

export function contextOf(request: EntitlementRequest): ConfigContext {
  const country = buildEntitlementContext(request).country;
  return country === undefined ? {} : { region: country };
}

export function malformed(
  issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[],
): BadRequestException {
  return new BadRequestException({
    message: 'That answer is not well formed.',
    reason: 'invalid',
    fieldErrors: issues.map((issue) => ({
      field: issue.path.map(String).join('.'),
      message: issue.message,
    })),
  });
}
