/**
 * A venue offer's availability calendar — TASK-280 (`EVT-25`; PRD §12 q1493).
 *
 * `GET /businesses/:businessId/venue-availability?venueTypeId&from&days&durationMin&units&partySize`:
 * each local date's state (open, limited, full, closed, unavailable) and, for a
 * read of a week or less, its start times with the units free at each.
 * `@Public()`, like the tee times: a court's free hours are what a visitor
 * deciding where to play reads, and they name nobody.
 */

import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { VENUE_CALENDAR_DAYS_MAX, type VenueCalendarAvailability } from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { BusinessParamDto } from '../business/dto/business.dto.js';
import { VenueAvailabilityService } from './venue-availability.service.js';

export class VenueAvailabilityQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The venue type the venue offers (or name it by `venueTypeKey`).',
  })
  @ValidateIf((query: VenueAvailabilityQueryDto) => query.venueTypeKey === undefined)
  @IsUUID()
  venueTypeId?: string;

  @ApiPropertyOptional({
    example: 'pickleball-court',
    description: 'The venue type by its key, for a form that knows the sport only.',
  })
  @IsOptional()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  @MaxLength(60)
  venueTypeKey?: string;

  @ApiProperty({
    example: '2026-12-14',
    description: 'The first local date, in the listing’s zone.',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from!: string;

  @ApiPropertyOptional({ description: 'How many days, from `from`.', default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(VENUE_CALENDAR_DAYS_MAX)
  days?: number;

  @ApiPropertyOptional({ description: 'The booking’s length in minutes.', default: 60 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(15)
  @Max(1_440)
  durationMin?: number;

  @ApiPropertyOptional({ description: 'Courts, lanes or tables asked for.', default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  units?: number;

  @ApiPropertyOptional({ description: 'The party, where the venue caps people per unit.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  partySize?: number;
}

@ApiTags('venue-bookings')
@Controller({ path: 'businesses/:businessId/venue-availability', version: '1' })
export class VenueAvailabilityController {
  constructor(private readonly availability: VenueAvailabilityService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'A venue offer’s days and start times, free or taken (the availability calendar).',
  })
  @ApiOkResponse({ description: '`VenueCalendarAvailability`.' })
  async calendar(
    @Param() params: BusinessParamDto,
    @Query() query: VenueAvailabilityQueryDto,
  ): Promise<VenueCalendarAvailability> {
    const calendar = await this.availability.calendar(params.businessId, {
      ...(query.venueTypeId === undefined
        ? { venueTypeKey: query.venueTypeKey ?? '' }
        : { venueTypeId: query.venueTypeId }),
      from: query.from,
      days: query.days ?? 1,
      durationMin: query.durationMin ?? 60,
      units: query.units ?? 1,
      ...(query.partySize === undefined ? {} : { partySize: query.partySize }),
    });
    if (calendar === undefined) {
      throw new NotFoundException('This venue shows no availability for that type.');
    }
    return calendar;
  }
}
