/**
 * `/api/v1/events/:eventId/venue-setup` — TASK-240 (`EVT-21`, PRD §12 q1347).
 *
 * The venue type the event is held as and the organizer's answers to its event
 * fields. Reading is for anybody who may see the event; writing is the
 * organizer's (and an accepted co-host's) and, like every other edit of an
 * event already made, is not sold separately: no `@Requires()` on the write
 * (waived `universal` in the sweep); the `venue_types` flag is asked in the
 * service.
 */

import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsObject, IsOptional, IsUUID, ValidateIf } from 'class-validator';
import {
  EventVenueSetupWriteSchema,
  fieldErrorsFromZod,
  type EventVenueSetup,
} from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { EventParamDto } from '../dto/event.dto.js';
import { translateEventError } from '../event-errors.js';
import { EventVenueSetupService, VenueSetupProblemsError } from './event-venue-setup.service.js';

export class EventVenueSetupBodyDto {
  @ApiProperty({ format: 'uuid', nullable: true, type: String, description: 'null clears it.' })
  @ValidateIf((_, value) => value !== null)
  @IsUUID('all')
  venueTypeId!: string | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: 'Answers keyed by field.',
  })
  @IsOptional()
  @IsObject()
  details?: Record<string, unknown>;
}

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/venue-setup', version: '1' })
export class EventVenueSetupController {
  constructor(private readonly setups: EventVenueSetupService) {}

  @Get()
  @ApiOperation({
    summary: 'The venue type the event is held as, its answers, and the types it may choose.',
  })
  @ApiOkResponse({ description: '`EventVenueSetup`.' })
  async read(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<EventVenueSetup> {
    return translateEventError(async () => this.setups.read(principal.id, params.eventId));
  }

  @Put()
  @ApiOperation({
    summary: 'Set the venue type and answer its event fields.',
    description:
      'With a venue, the type must be one it offers; with an address, any active type. Every ' +
      'problem comes back as a field error (`details.players_per_side`).',
  })
  @ApiOkResponse({ description: '`EventVenueSetup`, as saved.' })
  async write(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
    @Body() body: EventVenueSetupBodyDto,
  ): Promise<EventVenueSetup> {
    const parsed = EventVenueSetupWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateEventError(async () => {
      try {
        return await this.setups.write(principal.id, params.eventId, parsed.data);
      } catch (error) {
        if (error instanceof VenueSetupProblemsError) {
          throw new ValidationFailedException(error.fieldErrors);
        }
        throw error;
      }
    });
  }
}
