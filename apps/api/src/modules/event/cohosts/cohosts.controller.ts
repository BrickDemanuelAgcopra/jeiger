/**
 * `/api/v1/events/:eventId/cohosts` and `/api/v1/me/cohost-invitations` —
 * co-hosts of a Meetup Event (TASK-171 · `EVT-14`; PRD §12 q1268, q1271;
 * PDD §8.13). The rules are `CohostService`'s header.
 *
 * | route | who | gate |
 * |---|---|---|
 * | `GET    …/cohosts` | an editor | none (a read); `open: false` while `meetup_cohosts` is off |
 * | `POST   …/cohosts` | the creator | `@Requires('event.cohosts')`, `Idempotency-Key`, the invitation throttle |
 * | `POST   …/cohosts/me/accept`, `…/me/decline` | the invitee | **no `@Requires()`, waived `universal`**: answering is not a tier of anything, and a lapsed plan must never leave somebody unable to decline (`my-invitation.controller.ts`'s rule); the flag is asked in the service |
 * | `DELETE …/cohosts/me` | a co-host, leaving | the same waiver |
 * | `DELETE …/cohosts/:userId` | the creator | `@Requires('event.cohosts')` |
 * | `POST   …/cohosts/:userId/creator` | the creator | `@Requires('event.cohosts')`, `Idempotency-Key` |
 * | `GET    /me/cohost-invitations` | anybody signed in | none (a read) |
 *
 * `me` routes are declared before `:userId` ones, and `:userId` is a UUID, so
 * `DELETE …/cohosts/me` is never read as somebody's id.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { LIVE_COHOST_STATUSES, type EventCohostStatus } from '@jeiger/contracts';
import { IsUUID } from 'class-validator';

import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { InvitationThrottle } from '../../../security/throttle-buckets.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { EventParamDto } from '../dto/event.dto.js';
import { translateEventError } from '../event-errors.js';
import { CohostService } from './cohost.service.js';

export class CohostParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  eventId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

export class CohostInviteDto {
  @ApiProperty({ format: 'uuid', description: 'The account to ask — someone the picker offers.' })
  @IsUUID('4')
  userId!: string;
}

export class CohostResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ enum: LIVE_COHOST_STATUSES }) status!: Extract<
    EventCohostStatus,
    'pending' | 'accepted'
  >;
  @ApiProperty({ format: 'date-time' }) invitedAt!: string;
  @ApiPropertyOptional({ format: 'date-time', nullable: true }) answeredAt!: string | null;
  @ApiProperty({ description: 'The row is the caller’s own.' }) self!: boolean;
}

export class CohostListResponse {
  @ApiProperty({ description: 'Co-hosts are on for this event (`meetup_cohosts`, a Meetup).' })
  open!: boolean;

  @ApiProperty({ description: 'The caller is the creator: they may invite, remove and hand over.' })
  manage!: boolean;

  @ApiProperty({ description: '`event.max_cohosts`.' }) max!: number;

  @ApiProperty({ type: [CohostResponse] }) items!: CohostResponse[];
}

export class CohostInvitationResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty() eventTitle!: string;
  @ApiProperty() invitedByName!: string;
  @ApiProperty({ format: 'date-time' }) invitedAt!: string;
}

export class CohostInvitationListResponse {
  @ApiProperty({ type: [CohostInvitationResponse] }) items!: CohostInvitationResponse[];
}

type CohostRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/cohosts', version: '1' })
export class CohostsController {
  constructor(private readonly cohosts: CohostService) {}

  @Get()
  @ApiOperation({ summary: 'Who co-hosts this event, pending and accepted (EVT-14).' })
  @ApiOkResponse({ type: CohostListResponse })
  @ApiNotFoundResponse({ description: 'No such event, or not yours to change.' })
  async list(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<CohostListResponse> {
    return translateEventError(async () => this.cohosts.list(principal.id, params.eventId));
  }

  @Post()
  @Requires('event.cohosts')
  @RequiresIdempotencyKey()
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Ask somebody to co-host (EVT-14).',
    description:
      'The creator only. A friend, a past guest or a fellow group member, never anybody blocked ' +
      'either way; pending and accepted together at most `event.max_cohosts`. They answer in the app.',
  })
  @ApiCreatedResponse({ type: CohostResponse })
  @ApiForbiddenResponse({ description: 'Not the creator, or not somebody you know.' })
  @ApiNotFoundResponse({
    description: 'No such event, not yours, or not a Meetup with co-hosts on.',
  })
  async invite(
    @CurrentUser() principal: Principal,
    @Req() request: CohostRequest,
    @Param() params: EventParamDto,
    @Body() body: CohostInviteDto,
  ): Promise<CohostResponse> {
    return translateEventError(async () =>
      this.cohosts.invite(
        { userId: principal.id, entitlement: buildEntitlementContext(request) },
        params.eventId,
        body.userId,
      ),
    );
  }

  @Post('me/accept')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresIdempotencyKey()
  @ApiOperation({ summary: 'Accept the invitation to co-host this event.' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No invitation waiting for you on this event.' })
  async accept(@CurrentUser() principal: Principal, @Param() params: EventParamDto): Promise<void> {
    await translateEventError(async () =>
      this.cohosts.answer(principal.id, params.eventId, 'accept'),
    );
  }

  @Post('me/decline')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresIdempotencyKey()
  @ApiOperation({ summary: 'Decline the invitation to co-host this event.' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No invitation waiting for you on this event.' })
  async decline(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<void> {
    await translateEventError(async () =>
      this.cohosts.answer(principal.id, params.eventId, 'decline'),
    );
  }

  @Delete('me')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Stop co-hosting this event.' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'You do not co-host this event.' })
  async leave(@CurrentUser() principal: Principal, @Param() params: EventParamDto): Promise<void> {
    await translateEventError(async () =>
      this.cohosts.remove(principal.id, params.eventId, principal.id),
    );
  }

  @Delete(':userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Requires('event.cohosts')
  @ApiOperation({ summary: 'Take a co-host off, or withdraw their invitation. The creator only.' })
  @ApiNoContentResponse()
  @ApiForbiddenResponse({ description: 'Not the creator.' })
  @ApiNotFoundResponse({ description: 'No such event, or nobody by that id co-hosts it.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: CohostParamDto,
  ): Promise<void> {
    await translateEventError(async () =>
      this.cohosts.remove(principal.id, params.eventId, params.userId),
    );
  }

  @Post(':userId/creator')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Requires('event.cohosts')
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Hand "creator" to an accepted co-host (EVT-14, PRD §12 q1271).',
    description:
      'The creator only, while the invitations have not gone out. The co-host becomes the ' +
      'organizer; the old creator becomes an accepted co-host.',
  })
  @ApiNoContentResponse()
  @ApiForbiddenResponse({ description: 'Not the creator.' })
  async handOver(
    @CurrentUser() principal: Principal,
    @Param() params: CohostParamDto,
  ): Promise<void> {
    await translateEventError(async () =>
      this.cohosts.handOver(principal.id, params.eventId, params.userId),
    );
  }
}

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'me/cohost-invitations', version: '1' })
export class MeCohostInvitationsController {
  constructor(private readonly cohosts: CohostService) {}

  @Get()
  @ApiOperation({ summary: 'Your unanswered invitations to co-host (EVT-14).' })
  @ApiOkResponse({ type: CohostInvitationListResponse })
  async list(@CurrentUser() principal: Principal): Promise<CohostInvitationListResponse> {
    return this.cohosts.invitationsFor(principal.id);
  }
}
