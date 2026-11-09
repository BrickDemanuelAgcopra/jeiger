/**
 * `/api/v1/events/:eventId/cost-share` and `/participants/send` — the cost-share form as HTTP
 * (`EVT-7`, `CS-1`, `CS-2`, `CS-3`, `CS-7`).
 *
 * | route | gate |
 * |---|---|
 * | `GET  …/cost-share` | none — the organizer, or somebody on the event; 404 otherwise |
 * | `GET  …/cost-share/schemes` | none — the organizer; the list is already filtered by `can()` |
 * | `PUT  …/cost-share` | `@Requires({ anyOf, select })`: `rps.challenge` for the RPS Challenge, else `event.create.<eventType>` |
 * | `POST …/participants/send` | `@Requires({ anyOf, select })`: `event.create.<eventType>`; `Idempotency-Key` required |
 *
 * **Why the body restates the kind.** A selector reads the body and params and
 * nothing else (`SelectableRequest`), and the capability a cost share exercises
 * is the kind's: offering a Date Event's split is part of creating a Date Event.
 * The service refuses a body whose `eventType` is not the event's — the
 * `POST /events/:id/copy` arrangement — so naming the wrong kind buys nothing.
 * The RPS Challenge gates on its own key, because CS-2's challenge is sold
 * separately (`rps.challenge`) and chosen here; `SchemeCatalogService` also
 * filters the catalogue on it, so the form never offers what the route refuses.
 *
 * **P46 moved send under the list it sends to** (`/participants/send`, the
 * P46 prompt's route) and made `Idempotency-Key` mandatory: a send mints one
 * single-use link per participant and emails and texts it, which is exactly the
 * "second invitation" `@RequiresIdempotencyKey()` exists to stop. No client
 * called the old path, so there is no alias (PRD §12 q241). The
 * **participant's answer** is `InvitationsController` (by link) and
 * `MyInvitationController` (in-app). The **organizer's cancel** is
 * `POST /events/:eventId/cancel`, whose `event.cancelled` this module consumes.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { FeatureKey } from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { InvitationThrottle } from '../../security/throttle-buckets.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../entitlement/can/entitlement-context.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import type { SelectableRequest } from '../entitlement/can/requires.guard.js';
import { CurrentUser, type RequestWithPrincipal } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { translateCostShareError } from './costshare-errors.js';
import {
  CostShareEventParamDto,
  CostShareSchemeOptionListResponse,
  CostShareSendDto,
  CostShareViewResponse,
  CostShareWriteDto,
} from './dto/cost-share.dto.js';
import { PublishAndSendService } from './invitations/publish-and-send.service.js';
import { NegotiationService, type NegotiationActor } from './negotiation/negotiation.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

function kindKey(body: unknown): FeatureKey {
  return (body as { eventType?: unknown } | undefined)?.eventType === 'date'
    ? 'event.create.date'
    : // An unknown kind is a 400 from the DTO; the guard still needs a catalogued key.
      'event.create.meetup';
}

/** `rps.challenge` for the RPS Challenge, otherwise the kind's own key. */
export const COST_SHARE_TERMS_GATE = {
  anyOf: ['rps.challenge', 'event.create.meetup', 'event.create.date'],
  select: (request: SelectableRequest): FeatureKey =>
    (request.body as { scheme?: unknown } | undefined)?.scheme === 'RPS_CHALLENGE'
      ? 'rps.challenge'
      : kindKey(request.body),
} as const satisfies { anyOf: readonly FeatureKey[]; select: (r: SelectableRequest) => FeatureKey };

export const COST_SHARE_SEND_GATE = {
  anyOf: ['event.create.meetup', 'event.create.date'],
  select: (request: SelectableRequest): FeatureKey => kindKey(request.body),
} as const satisfies { anyOf: readonly FeatureKey[]; select: (r: SelectableRequest) => FeatureKey };

@ApiTags('cost-share')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId', version: '1' })
export class CostShareController {
  constructor(
    private readonly negotiation: NegotiationService,
    private readonly publishAndSendService: PublishAndSendService,
  ) {}

  @Get('cost-share')
  @ApiOperation({
    summary: 'The apportionment table (CS-3).',
    description:
      'Scheme, estimate (computed, override, effective, lines) and one row per person. In Draft ' +
      'the shares and estimate are live and `errors` says what would stop a send.',
  })
  @ApiOkResponse({ type: CostShareViewResponse })
  @ApiNotFoundResponse({ description: 'No such event, not one with a cost share, or not yours.' })
  async view(
    @CurrentUser() principal: Principal,
    @Param() params: CostShareEventParamDto,
  ): Promise<CostShareViewResponse> {
    return translateCostShareError(async () => this.negotiation.view(principal.id, params.eventId));
  }

  @Get('cost-share/schemes')
  @ApiOperation({ summary: 'The schemes this organizer may choose for this event (CS-1, CS-2).' })
  @ApiOkResponse({ type: CostShareSchemeOptionListResponse })
  async schemes(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: CostShareEventParamDto,
  ): Promise<CostShareSchemeOptionListResponse> {
    return translateCostShareError(async () => ({
      items: await this.negotiation.offered(actorOf(principal, request), params.eventId),
    }));
  }

  @Put('cost-share')
  @Requires(COST_SHARE_TERMS_GATE)
  @ApiOperation({
    summary: 'Choose the scheme, custom percentages and cost override (EVT-7).',
    description:
      'Draft only. Percentages are accepted only under CUSTOM and must be in `costshare.pct_steps` ' +
      'and total 100. The RPS Challenge takes no percentage and no override, and is for two people.',
  })
  @ApiOkResponse({ type: CostShareViewResponse })
  @ApiBadRequestResponse({ description: '`errors`: structured field errors, one per wrong row.' })
  @ApiConflictResponse({ description: 'The invitations have already been sent.' })
  async setTerms(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: CostShareEventParamDto,
    @Body() body: CostShareWriteDto,
  ): Promise<CostShareViewResponse> {
    return translateCostShareError(async () =>
      this.negotiation.setTerms(actorOf(principal, request), params.eventId, {
        eventType: body.eventType,
        scheme: body.scheme,
        ...(body.shares === undefined ? {} : { shares: body.shares }),
        ...(body.estimatedCostOverrideMinor === undefined
          ? {}
          : { estimatedCostOverrideMinor: body.estimatedCostOverrideMinor }),
        ...(body.plannedHeadcount === undefined ? {} : { plannedHeadcount: body.plannedHeadcount }),
        ...(body.otherCostMinor === undefined ? {} : { otherCostMinor: body.otherCostMinor }),
      }),
    );
  }

  @Post('participants/send')
  @HttpCode(HttpStatus.OK)
  @Requires(COST_SHARE_SEND_GATE)
  @RequiresIdempotencyKey()
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Send the invitations: Draft → Sent (CS-4, CS-5, CS-7).',
    description:
      'Needs a published event and terms that still add up. Sets `invite_expires_at` from ' +
      '`event.invite_expiry_hours`, snapshots `event.counter_proposal_max_rounds`, mints one ' +
      'single-use link per participant (only its SHA-256 stored) and sends `event.invitation` ' +
      'by email, SMS, push and inbox.',
  })
  @ApiOkResponse({ type: CostShareViewResponse })
  @ApiBadRequestResponse({ description: '`errors`: what would have to change first.' })
  @ApiConflictResponse({ description: 'Not a Draft, or not yet published.' })
  async send(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: CostShareEventParamDto,
    @Body() body: CostShareSendDto,
  ): Promise<CostShareViewResponse> {
    return translateCostShareError(async () =>
      this.negotiation.send(actorOf(principal, request), params.eventId, {
        eventType: body.eventType,
      }),
    );
  }
  /**
   * TASK-170 · `EVT-12` (PRD §12 q1263): a draft published **only if** its
   * invitations go out. The quota is the publish route's (q224), spent by the
   * guard and handed back by `EntitlementInterceptor` when the send is refused —
   * which is why every refusal here is thrown. An event already published keeps
   * `POST …/participants/send`, which spends nothing.
   */
  @Post('participants/publish-and-send')
  @HttpCode(HttpStatus.OK)
  @Requires('events.per_month')
  @RequiresIdempotencyKey()
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Publish a draft and send its invitations, or neither (EVT-12, CS-4, CS-7).',
    description:
      'Spends one of this month’s `events.per_month` — and gives it back if the send is ' +
      'refused, when the event is put back to draft. The send’s own capability ' +
      '(`event.create.<eventType>`) is asked too. Answers what `POST …/participants/send` answers.',
  })
  @ApiOkResponse({ type: CostShareViewResponse })
  @ApiBadRequestResponse({ description: '`errors`: what would have to change first.' })
  @ApiConflictResponse({ description: 'Not a draft, or not a Draft negotiation.' })
  @ApiNotFoundResponse({ description: 'No such event, or not yours to send.' })
  async publishAndSend(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: CostShareEventParamDto,
    @Body() body: CostShareSendDto,
  ): Promise<CostShareViewResponse> {
    return translateCostShareError(async () =>
      this.publishAndSendService.publishAndSend(actorOf(principal, request), params.eventId, {
        eventType: body.eventType,
      }),
    );
  }
}

function actorOf(principal: Principal, request: ActorRequest): NegotiationActor {
  return { userId: principal.id, entitlement: buildEntitlementContext(request) };
}
