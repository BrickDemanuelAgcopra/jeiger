/**
 * An offer's priced extras — TASK-243d (`RST-6`, `RST-7`; PRD §12 q1350,
 * ADR-181 §5).
 *
 * `GET|PUT /businesses/:businessId/venue-extras/:venueTypeId`. The owner's
 * dashboard (`permission.business.edit`); the flag `venue_extras` is asked in
 * the service, and no `@Requires()` is carried: the offer was the `venue.book`
 * write, and an extra sells nothing more (waived `universal`).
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
import { IsArray, IsUUID } from 'class-validator';
import {
  fieldErrorsFromZod,
  VenueExtrasWriteSchema,
  type VenueExtrasView,
} from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { VenueExtrasService } from './venue-extras.service.js';
import { VenueRejectedError } from './venue-rejected.error.js';

const EDIT = 'permission.business.edit';

export class VenueExtrasParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  venueTypeId!: string;
}

/** Validated by `VenueExtrasWriteSchema`. */
export class SetVenueExtrasDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object' },
    description:
      '`{ id?, name, charge: per_item | per_person, priceMinor, personsPerItem, stock, active }` ' +
      'per extra, in order; an extra left out is deleted.',
  })
  @IsArray()
  extras!: unknown[];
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
@Controller({ path: 'businesses/:businessId/venue-extras/:venueTypeId', version: '1' })
export class BusinessVenueExtrasController {
  constructor(private readonly extras: VenueExtrasService) {}

  @Get()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'The extras an offer sells (carts, shoes, rental clubs).' })
  @ApiOkResponse({ description: '`VenueExtrasView`.' })
  async get(@Param() params: VenueExtrasParamDto): Promise<VenueExtrasView> {
    return translate(async () => this.extras.view(params.businessId, params.venueTypeId));
  }

  @Put()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Set the extras an offer sells.',
    description: 'Refused while the `venue_extras` flag is off.',
  })
  @ApiOkResponse({ description: '`VenueExtrasView`, as saved.' })
  async set(
    @CurrentUser() principal: Principal,
    @Param() params: VenueExtrasParamDto,
    @Body() body: SetVenueExtrasDto,
  ): Promise<VenueExtrasView> {
    const parsed = VenueExtrasWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translate(async () =>
      this.extras.put(params.businessId, params.venueTypeId, parsed.data, principal.id),
    );
  }
}
