/**
 * A listing's venue mode — TASK-241f (`BIZ-10`; PRD §12 q1348, ADR-180 §6).
 *
 * `bookable` (a venue that takes requests, holds and payments) or
 * `location_only` (a place an event is only held at). The owner marks it from
 * the dashboard (`permission.business.edit`); an administrator from the console
 * (`permission.business.verify`); both audited `business.venue_mode.set`.
 *
 * No `@Requires()` on the owner's write: marking a listing *not* bookable takes
 * nothing a plan sells (waived `universal`). The flag `venue_location_only` is
 * asked in the service.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { VENUE_MODES, type VenueMode } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { BusinessParamDto } from '../dto/business.dto.js';
import { VenueRejectedError } from './venue-rejected.error.js';
import { VenueService } from './venue.service.js';

export class SetVenueModeDto {
  @ApiProperty({ enum: VENUE_MODES })
  @IsIn(VENUE_MODES)
  mode!: VenueMode;
}

async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof VenueRejectedError) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      throw new BadRequestException({ message: error.message, reason: error.reason });
    }
    throw error;
  }
}

@ApiTags('businesses')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/venue-mode', version: '1' })
export class BusinessVenueModeController {
  constructor(private readonly venues: VenueService) {}

  @Get()
  @RequiresPermission('permission.business.edit', { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Whether the listing is a bookable venue or a location-only place.' })
  @ApiOkResponse({ description: '`{ mode }`.' })
  async get(@Param() params: BusinessParamDto): Promise<{ mode: VenueMode }> {
    return { mode: await this.venues.modeOf(params.businessId) };
  }

  @Put()
  @RequiresPermission('permission.business.edit', { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Mark the listing a bookable venue or a location-only place.',
    description: 'Refused while the `venue_location_only` flag is off.',
  })
  @ApiOkResponse({ description: '`{ mode }`, as saved.' })
  async set(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: SetVenueModeDto,
  ): Promise<{ mode: VenueMode }> {
    return translate(async () => ({
      mode: await this.venues.setMode(params.businessId, body.mode, principal.id),
    }));
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/businesses/:businessId/venue-mode', version: '1' })
export class AdminVenueModeController {
  constructor(private readonly venues: VenueService) {}

  @Put()
  @RequiresPermission('permission.business.verify')
  @ApiOperation({ summary: 'Mark any listing a bookable venue or a location-only place.' })
  @ApiOkResponse({ description: '`{ mode }`, as saved; audited.' })
  async set(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: SetVenueModeDto,
  ): Promise<{ mode: VenueMode }> {
    return translate(async () => ({
      mode: await this.venues.setMode(params.businessId, body.mode, principal.id),
    }));
  }
}
