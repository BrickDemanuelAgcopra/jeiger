/**
 * `/api/v1/events/:eventId/occasion` — TASK-251 (`HOME-3`, `EVT-23`; PRD §12
 * q1479): a party's or a friendly game's details.
 *
 * Reading is for anybody who may see the event; writing is the organizer's
 * (and an accepted co-host's) and, like every other edit of an event already
 * made, is not sold separately: creating the Meetup was the gated step
 * (`event.create.meetup`), so the write carries no `@Requires()` (waived
 * `universal` in the sweep, as the venue set-up's is).
 */

import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn, IsObject } from 'class-validator';
import {
  EVENT_OCCASIONS,
  EventOccasionWriteSchema,
  fieldErrorsFromZod,
  type EventOccasion,
  type EventOccasionView,
} from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { EventParamDto } from '../dto/event.dto.js';
import { translateEventError } from '../event-errors.js';
import { EventOccasionService } from './event-occasion.service.js';

export class EventOccasionBodyDto {
  @ApiProperty({ enum: EVENT_OCCASIONS })
  @IsIn(EVENT_OCCASIONS)
  occasion!: EventOccasion;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: '`PartyDetails` or `GameDetails`, by `occasion`.',
  })
  @IsObject()
  details!: Record<string, unknown>;
}

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/occasion', version: '1' })
export class EventOccasionController {
  constructor(private readonly occasions: EventOccasionService) {}

  @Get()
  @ApiOperation({ summary: 'The party or game details, or null for a plain event.' })
  @ApiOkResponse({ description: '`EventOccasionView`.' })
  async read(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<EventOccasionView> {
    return translateEventError(async () => this.occasions.read(principal.id, params.eventId));
  }

  @Put()
  @ApiOperation({
    summary: 'Set the party or game details of a Meetup.',
    description:
      'Every problem comes back as a field error (`details.playersMax`, `details.golf.holes`).',
  })
  @ApiOkResponse({ description: '`EventOccasionView`, as saved.' })
  async write(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
    @Body() body: EventOccasionBodyDto,
  ): Promise<EventOccasionView> {
    const parsed = EventOccasionWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateEventError(async () =>
      this.occasions.write(principal.id, params.eventId, parsed.data),
    );
  }
}
