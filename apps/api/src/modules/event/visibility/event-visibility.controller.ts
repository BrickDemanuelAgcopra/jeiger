/**
 * `/api/v1/events/:eventId/visibility` — TASK-258b (`EVT-24`, PRD §12 q1486):
 * public, unlisted or private.
 *
 * Reading is for anybody who may see the event; writing is its editors'. Like
 * every other edit of an event already made it is not sold separately —
 * creating the event was the gated step — so the write carries no
 * `@Requires()` (waived `universal` in the sweep, as the occasion's is).
 */

import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import {
  EVENT_VISIBILITIES,
  EventVisibilityWriteSchema,
  fieldErrorsFromZod,
  type EventVisibility,
  type EventVisibilityView,
} from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { EventParamDto } from '../dto/event.dto.js';
import { translateEventError } from '../event-errors.js';
import { EventVisibilityService } from './event-visibility.service.js';

export class EventVisibilityBodyDto {
  @ApiProperty({ enum: EVENT_VISIBILITIES })
  @IsIn(EVENT_VISIBILITIES)
  visibility!: EventVisibility;
}

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/visibility', version: '1' })
export class EventVisibilityController {
  constructor(private readonly visibility: EventVisibilityService) {}

  @Get()
  @ApiOperation({ summary: 'Whether the event is public, unlisted or private.' })
  @ApiOkResponse({ description: '`EventVisibilityView`.' })
  async read(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<EventVisibilityView> {
    return translateEventError(async () => this.visibility.read(principal.id, params.eventId));
  }

  @Put()
  @ApiOperation({
    summary: 'Make the event public, unlisted or private.',
    description:
      'Unlisted leaves it out of every list; private also closes it to anybody not invited.',
  })
  @ApiOkResponse({ description: '`EventVisibilityView`, as saved.' })
  async write(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
    @Body() body: EventVisibilityBodyDto,
  ): Promise<EventVisibilityView> {
    const parsed = EventVisibilityWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateEventError(async () =>
      this.visibility.write(principal.id, params.eventId, parsed.data),
    );
  }
}
