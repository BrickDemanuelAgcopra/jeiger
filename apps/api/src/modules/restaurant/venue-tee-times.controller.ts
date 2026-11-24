/**
 * A golf course's tee times on one day — TASK-243c (`RST-7`; PRD §12 q1350,
 * ADR-181 §3).
 *
 * `GET /businesses/:businessId/tee-times?venueTypeId&date&players`: every tee
 * time of a local date in the listing's zone with the places still free at
 * each, narrowed to those `players` fit. `@Public()`: a course's tee sheet is
 * what a visitor deciding where to play reads, and it names nobody. A course
 * with no sheet (or `venue_tee_sheets` off) is a 404.
 */

import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiPropertyOptional,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';
import type { VenueTeeTimes } from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { BusinessParamDto } from '../business/dto/business.dto.js';
import { VenueTeeService } from './venue-tee.service.js';

export class TeeTimesQueryDto {
  @ApiProperty({ format: 'uuid', description: 'The golf venue type the course offers.' })
  @IsUUID()
  venueTypeId!: string;

  @ApiProperty({ example: '2026-12-05', description: 'A local date in the listing’s zone.' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date!: string;

  @ApiPropertyOptional({ description: 'Only tee times with this many places free.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(8)
  players?: number;
}

@ApiTags('venue-bookings')
@Controller({ path: 'businesses/:businessId/tee-times', version: '1' })
export class VenueTeeTimesController {
  constructor(private readonly tee: VenueTeeService) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'A golf course’s tee times on one day, with the places free at each.' })
  @ApiOkResponse({ description: '`VenueTeeTimes`.' })
  async list(
    @Param() params: BusinessParamDto,
    @Query() query: TeeTimesQueryDto,
  ): Promise<VenueTeeTimes> {
    const times = await this.tee.publicTeeTimes(
      params.businessId,
      query.venueTypeId,
      query.date,
      query.players,
    );
    if (times === undefined) throw new NotFoundException('This course has no tee sheet.');
    return times;
  }
}
