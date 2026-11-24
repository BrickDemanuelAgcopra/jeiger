/**
 * `/api/v1/events/:eventId/venue-hold` — instant booking's short hold, TASK-241c
 * (`EVT-22`; PRD §12 q1348, ADR-180 §3–4).
 *
 * `GET` answers whether the event may hold its venue's units now and which are
 * free for its slot; `POST` holds them for `venue.hold_minutes`; `DELETE` gives
 * them back. Send confirms the hold. The organizer's alone (anybody else gets
 * the 404 a missing event gets).
 *
 * No `@Requires()`: holding is how an event already made uses the venue it
 * chose, and `venue.book` was asked when the organizer bound the venue
 * (`EventCapabilities.assertVenueBooking`) — waived `universal` in the sweep.
 * The `venue_instant_book` flag and the venue's own offer are asked in the
 * service.
 */

import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { VENUE_TEE_HOLES, type VenueHoldOptions, type VenueHoldWrite } from '@jeiger/contracts';

import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { EventVenueBookingParamDto } from './dto/venue-booking.dto.js';
import { translateVenueBookingError } from './venue-booking-errors.js';
import { VenueHoldRefusedError, VenueHoldService } from './venue-hold.service.js';

export class VenueHoldDto {
  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'The units to hold; the venue’s first free ones when absent.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  unitIds?: string[];

  @ApiPropertyOptional({ description: 'TASK-243c: places at the tee time (a golf course).' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(8)
  places?: number;

  @ApiPropertyOptional({
    description: 'TASK-243c: take the whole tee time, where the course offers it.',
  })
  @IsOptional()
  @IsBoolean()
  exclusive?: boolean;

  @ApiPropertyOptional({ enum: VENUE_TEE_HOLES, description: 'TASK-243c: the round.' })
  @IsOptional()
  @IsIn(VENUE_TEE_HOLES)
  holes?: 9 | 18;
}

/** The fields that were sent, and only those (a DTO carries every field, `undefined`). */
function holdWriteOf(body: VenueHoldDto): VenueHoldWrite {
  return {
    ...(body.unitIds === undefined ? {} : { unitIds: body.unitIds }),
    ...(body.places === undefined ? {} : { places: body.places }),
    ...(body.exclusive === undefined ? {} : { exclusive: body.exclusive }),
    ...(body.holes === undefined ? {} : { holes: body.holes }),
  };
}

/** A refused hold is a 409 carrying the reason the form words. */
async function translateHold<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await translateVenueBookingError(run);
  } catch (error) {
    if (error instanceof VenueHoldRefusedError) {
      throw new ConflictException({ message: error.message, reason: error.refusal });
    }
    throw error;
  }
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/venue-hold', version: '1' })
export class EventVenueHoldController {
  constructor(private readonly holds: VenueHoldService) {}

  @Get()
  @ApiOperation({ summary: 'May this event hold its venue’s units now, and which are free.' })
  @ApiOkResponse({ description: '`VenueHoldOptions`.' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async options(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueHoldOptions> {
    return translateHold(async () => this.holds.options(principal.id, params.eventId));
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Hold the venue’s units for the event’s slot until Send confirms them.',
  })
  @ApiOkResponse({ description: '`VenueHoldOptions`, with the hold.' })
  @ApiConflictResponse({ description: 'A `VenueHoldRefusal` in `reason`.' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async hold(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
    @Body() body: VenueHoldDto,
  ): Promise<VenueHoldOptions> {
    return translateHold(async () =>
      this.holds.hold(principal.id, params.eventId, holdWriteOf(body)),
    );
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Give the hold back.' })
  @ApiNoContentResponse({ description: 'Given back, or there was nothing to give back.' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async release(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<void> {
    await translateHold(async () => this.holds.release(principal.id, params.eventId));
  }
}
