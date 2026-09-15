/**
 * `/api/v1/events/:eventId/proposals/:roundId/approve|reject` and
 * `/api/v1/events/:eventId/responses` — the organizer's side of the
 * renegotiation loop (`CS-6`; PDD §8.2; ADR-055).
 *
 * | route | gate |
 * |---|---|
 * | `GET  …/responses` | none — the organizer; 404 for anyone else |
 * | `POST …/proposals/:roundId/approve` | `@Requires({ anyOf, select })`: `event.create.<eventType>`; `Idempotency-Key` required |
 * | `POST …/proposals/:roundId/reject` | the same |
 * | `POST …/participants/:participantId/resend` | the same (P53, q312) |
 *
 * **The gate is the send route's.** Deciding what an invitation says is part of
 * making the event, the capability `POST …/participants/send` already asks for;
 * the body restates the kind so the selector can resolve it, and the service
 * refuses a kind that is not the event's. An approval that binds a new venue
 * also asks `venue.book` in the service, when the venue is chosen.
 *
 * **`Idempotency-Key` is mandatory**, because a decision can mint and send new
 * single-use links — the "second invitation" `@RequiresIdempotencyKey()` exists
 * to stop — and the invitation throttle applies for the same reason.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { InvitationResendSchema, type ProposalDecisionKind } from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { InvitationThrottle } from '../../security/throttle-buckets.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../entitlement/can/entitlement-context.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { COST_SHARE_SEND_GATE } from './cost-share.controller.js';
import { translateCostShareError } from './costshare-errors.js';
import { CostShareEventParamDto } from './dto/cost-share.dto.js';
import { malformed } from './invitations/invitations.controller.js';
import { InvitationResendService } from './invitations/invitation-resend.service.js';
import {
  EventResponsesViewResponse,
  InvitationResendParamDto,
  InvitationResendResultResponse,
  ProposalDecisionDto,
  ProposalDecisionResultResponse,
  ProposalRoundParamDto,
} from './dto/proposal.dto.js';
import { ProposalDecisionService } from './negotiation/proposal-decision.service.js';
import { EventResponsesService } from './responses/event-responses.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('cost-share')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId', version: '1' })
export class ProposalsController {
  constructor(
    private readonly decisions: ProposalDecisionService,
    private readonly responses: EventResponsesService,
    private readonly resends: InvitationResendService,
  ) {}

  @Get('responses')
  @ApiOperation({
    summary: 'The organizer response console (CS-6).',
    description:
      'One row per participant: status, share, whether a link is open, and every counter-proposal ' +
      'round with its outcome; `pendingRoundId` is the one to approve or reject.',
  })
  @ApiOkResponse({ type: EventResponsesViewResponse })
  @ApiNotFoundResponse({ description: 'No such event, not one with a cost share, or not yours.' })
  async view(
    @CurrentUser() principal: Principal,
    @Param() params: CostShareEventParamDto,
  ): Promise<EventResponsesViewResponse> {
    return translateCostShareError(async () => this.responses.view(principal.id, params.eventId));
  }

  @Post('proposals/:roundId/approve')
  @HttpCode(HttpStatus.OK)
  @Requires(COST_SHARE_SEND_GATE)
  @RequiresIdempotencyKey()
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Approve a counter-proposal: CounterProposed → Accepted, terms updated (CS-6).',
    description:
      'A percentage re-apportions the rest in proportion and re-invites everyone whose share moved; ' +
      'a time or venue is written to the event (and the venue re-asked when ' +
      '`event.counter.auto_reverify_venue`).',
  })
  @ApiOkResponse({ type: ProposalDecisionResultResponse })
  @ApiBadRequestResponse({ description: '`errors`: the proposal can no longer be applied.' })
  @ApiForbiddenResponse({ description: '`venue.book` refused for the proposed venue.' })
  @ApiNotFoundResponse({ description: 'No such event or proposal, or not yours to decide.' })
  @ApiConflictResponse({ description: 'Already decided, or the event takes no decisions.' })
  @ApiGoneResponse({ description: '`invitation_expired`.' })
  async approve(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: ProposalRoundParamDto,
    @Body() body: ProposalDecisionDto,
  ): Promise<ProposalDecisionResultResponse> {
    return this.decide(principal, request, params, body, 'approve');
  }

  @Post('proposals/:roundId/reject')
  @HttpCode(HttpStatus.OK)
  @Requires(COST_SHARE_SEND_GATE)
  @RequiresIdempotencyKey()
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Reject a counter-proposal: a new round, or Rejected in the last one (CS-6).',
    description:
      'While `event.counter_proposal_max_rounds` allows, the participant is Invited again with a ' +
      'fresh single-use link; in the last round the participant is Rejected.',
  })
  @ApiOkResponse({ type: ProposalDecisionResultResponse })
  @ApiNotFoundResponse({ description: 'No such event or proposal, or not yours to decide.' })
  @ApiConflictResponse({ description: 'Already decided, or the event takes no decisions.' })
  @ApiGoneResponse({ description: '`invitation_expired`.' })
  async reject(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: ProposalRoundParamDto,
    @Body() body: ProposalDecisionDto,
  ): Promise<ProposalDecisionResultResponse> {
    return this.decide(principal, request, params, body, 'reject');
  }

  @Post('participants/:participantId/resend')
  @HttpCode(HttpStatus.OK)
  @Requires(COST_SHARE_SEND_GATE)
  @RequiresIdempotencyKey()
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Send a participant who has not answered a fresh invitation link (CS-4, CS-6).',
    description:
      'Only for a participant still Invited on a sent, unexpired event. A new single-use link ' +
      'replaces the old one, which stops working; `invite_expires_at` does not move.',
  })
  @ApiOkResponse({ type: InvitationResendResultResponse })
  @ApiNotFoundResponse({ description: 'No such event or participant, or not yours.' })
  @ApiConflictResponse({ description: '`illegal_transition`: the participant cannot answer now.' })
  @ApiGoneResponse({ description: '`invitation_expired`.' })
  async resend(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: InvitationResendParamDto,
    @Body() body: ProposalDecisionDto,
  ): Promise<InvitationResendResultResponse> {
    const parsed = InvitationResendSchema.safeParse(body);
    if (!parsed.success) throw malformed(parsed.error.issues);
    return translateCostShareError(async () =>
      this.resends.resend(
        { userId: principal.id, entitlement: buildEntitlementContext(request) },
        params.eventId,
        params.participantId,
        parsed.data,
      ),
    );
  }

  private async decide(
    principal: Principal,
    request: ActorRequest,
    params: ProposalRoundParamDto,
    body: ProposalDecisionDto,
    kind: ProposalDecisionKind,
  ): Promise<ProposalDecisionResultResponse> {
    return translateCostShareError(async () =>
      this.decisions.decide(
        { userId: principal.id, entitlement: buildEntitlementContext(request) },
        params.eventId,
        params.roundId,
        kind,
        { eventType: body.eventType },
      ),
    );
  }
}
