/**
 * An offer's day-and-time rates and demand tiers — TASK-243p (`RST-6`,
 * `RST-7`, `MON-3`; PRD §12 q1465–q1469).
 *
 * `GET|PUT /businesses/:businessId/venue-pricing/:venueTypeId`. The owner's
 * dashboard (`permission.business.edit`); the flag `venue_dynamic_pricing` is
 * asked in the service, and no `@Requires()` is carried: the offer was the
 * `venue.book` write, and a rate sells nothing more (waived `universal`).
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
import { IsArray, IsObject, IsOptional, IsUUID } from 'class-validator';
import {
  fieldErrorsFromZod,
  VenueOfferPricingWriteSchema,
  type VenueOfferPricing,
} from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { VenueOfferProblemsError } from './venue-offers.service.js';
import { VenuePricingService } from './venue-pricing.service.js';
import { VenueRejectedError } from './venue-rejected.error.js';

const EDIT = 'permission.business.edit';

export class VenuePricingParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  venueTypeId!: string;
}

/** Validated by `VenueOfferPricingWriteSchema`. */
export class SetVenuePricingDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object' },
    description:
      '`{ days: [1..7], from: "HH:mm", to: "HH:mm", priceMinor }` per rate — one unit for one ' +
      'hour, in the listing’s zone; rates never overlap on a shared day.',
  })
  @IsArray()
  rates!: unknown[];

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    description:
      '`{ tiers: [{ fromOccupancyPct, multiplierBp }] }` to price by demand, or `null` for none.',
  })
  @IsOptional()
  @IsObject()
  demand!: unknown;
}

async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof VenueOfferProblemsError) {
      throw new ValidationFailedException(error.fieldErrors);
    }
    if (error instanceof VenueRejectedError) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      throw new BadRequestException({ message: error.message, reason: error.reason });
    }
    throw error;
  }
}

@ApiTags('businesses')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/venue-pricing/:venueTypeId', version: '1' })
export class BusinessVenuePricingController {
  constructor(private readonly pricing: VenuePricingService) {}

  @Get()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'An offer’s day-and-time rates and demand tiers.' })
  @ApiOkResponse({ description: '`VenueOfferPricing`.' })
  async get(@Param() params: VenuePricingParamDto): Promise<VenueOfferPricing> {
    return translate(async () => this.pricing.view(params.businessId, params.venueTypeId));
  }

  @Put()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Set an offer’s day-and-time rates and demand tiers.',
    description: 'Refused while the `venue_dynamic_pricing` flag is off.',
  })
  @ApiOkResponse({ description: '`VenueOfferPricing`, as saved.' })
  async set(
    @CurrentUser() principal: Principal,
    @Param() params: VenuePricingParamDto,
    @Body() body: SetVenuePricingDto,
  ): Promise<VenueOfferPricing> {
    const parsed = VenueOfferPricingWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translate(async () =>
      this.pricing.put(params.businessId, params.venueTypeId, parsed.data, principal.id),
    );
  }
}
