/**
 * `GET /api/v1/events/:eventId/invitee-suggestions` — the invitee picker
 * (TASK-170 · `EVT-11`; PRD §12 q1266, PDD §8.13).
 *
 * A read for an editor of the event (`EventAccess.loadEditable`, a 404 to
 * anybody else), so no `@Requires()`: the flag `event_invitee_picker` is
 * asked in the service and answers `open: false` when off. Its own path under
 * `/events/:eventId`, a segment no other controller declares.
 */

import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { INVITEE_QUERY_MAX_LENGTH, INVITEE_SOURCES, type InviteeSource } from '@jeiger/contracts';
import { IsOptional, IsString, MaxLength } from 'class-validator';

import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { EventParamDto } from '../dto/event.dto.js';
import { translateEventError } from '../event-errors.js';
import { InviteeSuggestionsService } from './invitee-suggestions.service.js';

export class InviteeSuggestionQueryDto {
  @ApiPropertyOptional({
    description: 'Words in the person’s display name; empty suggests everybody.',
    maxLength: INVITEE_QUERY_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(INVITEE_QUERY_MAX_LENGTH)
  q?: string;
}

export class InviteeSuggestionResponse {
  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty()
  displayName!: string;

  @ApiProperty({ enum: INVITEE_SOURCES, isArray: true })
  sources!: InviteeSource[];
}

export class InviteeSuggestionListResponse {
  @ApiProperty({
    description: 'Whether the picker is open for this caller (`event_invitee_picker`).',
  })
  open!: boolean;

  @ApiProperty({ type: [InviteeSuggestionResponse] })
  items!: InviteeSuggestionResponse[];
}

type SuggestionRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/invitee-suggestions', version: '1' })
export class InviteeSuggestionsController {
  constructor(private readonly suggestions: InviteeSuggestionsService) {}

  @Get()
  @ApiOperation({
    summary: 'People the organizer may invite by account (EVT-11).',
    description:
      'Accepted friends, past guests of the organizer’s events and members of their groups — ' +
      'never a contact, never anybody blocked either way or already on the list. ' +
      '`open: false` while `event_invitee_picker` is off, and always for a Date Event.',
  })
  @ApiOkResponse({ type: InviteeSuggestionListResponse })
  @ApiNotFoundResponse({ description: 'No such event, or not yours to change.' })
  async list(
    @CurrentUser() principal: Principal,
    @Req() request: SuggestionRequest,
    @Param() params: EventParamDto,
    @Query() query: InviteeSuggestionQueryDto,
  ): Promise<InviteeSuggestionListResponse> {
    return translateEventError(async () =>
      this.suggestions.suggest({
        userId: principal.id,
        eventId: params.eventId,
        query: query.q,
        entitlement: buildEntitlementContext(request),
      }),
    );
  }
}
