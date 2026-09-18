/**
 * `/me/dating/travel` — Travel Mode, a virtual dating location (P70 ·
 * `GEO-3`; feature map §4 "Change city (premium)").
 *
 * - `PUT` carries `@Requires('geo.travel_mode')`: the `travel_mode` flag, the
 *   geo rules and the plan cell, in `can()`'s order, so a Free dater gets the
 *   upgrade prompt and a dater outside a launched market gets `geo`.
 * - `DELETE` carries no `@Requires()`, and the `@Requires` sweep waives it as
 *   `self-service`: coming home is never a paid capability, and a lapsed plan
 *   must not strand anybody in a city they left.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Put,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import type { MyTravel } from '@jeiger/contracts';

import { Requires } from '../../entitlement/can/requires.decorator.js';
import { TravelCityResponse } from '../../geo/travel/travel-cities.controller.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { NotADestinationError, TravelService } from './travel.service.js';

export class TravelSetDto {
  @ApiProperty({ format: 'uuid', description: 'A city from `GET /geo/travel-cities`.' })
  @IsUUID()
  locationId!: string;
}

export class MyTravelResponse {
  @ApiProperty() active!: boolean;
  @ApiPropertyOptional({ type: TravelCityResponse, nullable: true })
  city!: TravelCityResponse | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) startedAt!: string | null;
}

@ApiTags('dating')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/dating/travel', version: '1' })
export class MeDatingTravelController {
  constructor(private readonly travel: TravelService) {}

  @Get()
  @ApiOperation({ summary: 'Where Travel Mode has placed you, if anywhere (GEO-3).' })
  @ApiOkResponse({ type: MyTravelResponse })
  async current(@CurrentUser() principal: Principal): Promise<MyTravel> {
    return this.travel.current(principal.id);
  }

  @Put()
  @Requires('geo.travel_mode')
  @ApiOperation({
    summary: 'Travel: appear in, and see daters from, a catalogued city (GEO-3).',
    description:
      'Until you come home (`DELETE`). Your candidates are centred on the city and daters there ' +
      'see you. The rules that apply to you stay those of where you are.',
  })
  @ApiOkResponse({ type: MyTravelResponse })
  @ApiBadRequestResponse({ description: '`not_a_destination`: not in the catalogue.' })
  @ApiForbiddenResponse({ description: '`can()`’s reason: `flag`, `geo`, `mode` or `plan`.' })
  async set(@CurrentUser() principal: Principal, @Body() body: TravelSetDto): Promise<MyTravel> {
    try {
      return await this.travel.set(principal.id, body.locationId);
    } catch (error) {
      if (error instanceof NotADestinationError) {
        throw new BadRequestException({ message: error.message, reason: 'not_a_destination' });
      }
      throw error;
    }
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Come home: stop Travel Mode. Never gated.' })
  @ApiNoContentResponse({ description: 'Home, or never away.' })
  async clear(@CurrentUser() principal: Principal): Promise<void> {
    await this.travel.clear(principal.id);
  }
}
