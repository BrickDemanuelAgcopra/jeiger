/**
 * The Travel Mode catalogue over HTTP (P70 · `GEO-3`; feature map §4).
 *
 * - `GET /geo/travel-cities` — what a dater may travel to. `@Public()` like
 *   every other `/geo` read: the list is not personal and a logged-out
 *   visitor deciding whether to subscribe may see where Travel Mode goes.
 * - `/admin/geo/travel-cities` — §4's "Virtual location manager, city
 *   catalog": list everything, add or pause a city, remove one. `@AdminOnly()`
 *   plus `permission.location.read`/`.edit` — the permissions the rest of the
 *   geo database already asks — and audited in the write's own transaction.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Put,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsBoolean, IsUUID } from 'class-validator';
import type { TravelCity, TravelCityList } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { LocationNotFoundError } from '../locations/location.service.js';
import { NotACityError, TravelCatalogService } from './travel-catalog.service.js';

class CentroidResponse {
  @ApiProperty() latitude!: number;
  @ApiProperty() longitude!: number;
}

export class TravelCityResponse {
  @ApiProperty({ format: 'uuid' }) locationId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) countryCode!: string | null;
  @ApiPropertyOptional({ type: CentroidResponse, nullable: true })
  centroid!: CentroidResponse | null;
  @ApiProperty() enabled!: boolean;
}

export class TravelCityListResponse {
  @ApiProperty({ type: [TravelCityResponse] }) items!: TravelCityResponse[];
}

export class TravelCityParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  locationId!: string;
}

export class TravelCityUpsertDto {
  @ApiProperty({ description: 'False keeps the entry but stops offering it.' })
  @IsBoolean()
  enabled!: boolean;
}

@ApiTags('geo')
@Controller({ path: 'geo/travel-cities', version: '1' })
export class TravelCitiesController {
  constructor(private readonly catalog: TravelCatalogService) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'Where Travel Mode can take you (GEO-3).' })
  @ApiOkResponse({ type: TravelCityListResponse })
  async list(): Promise<TravelCityList> {
    return { items: await this.catalog.list(true) };
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/geo/travel-cities', version: '1' })
export class AdminTravelCitiesController {
  constructor(private readonly catalog: TravelCatalogService) {}

  @Get()
  @RequiresPermission('permission.location.read')
  @ApiOperation({ summary: 'The whole Travel Mode catalogue, paused cities included.' })
  @ApiOkResponse({ type: TravelCityListResponse })
  async list(): Promise<TravelCityList> {
    return { items: await this.catalog.list(false) };
  }

  @Put(':locationId')
  @RequiresPermission('permission.location.edit')
  @ApiOperation({
    summary: 'Offer a city as a Travel Mode destination, or pause it (GEO-3).',
    description: 'The location must be a `city`. Audited.',
  })
  @ApiOkResponse({ type: TravelCityResponse })
  @ApiBadRequestResponse({ description: '`not_a_city`.' })
  @ApiNotFoundResponse({ description: 'No such location.' })
  async upsert(
    @CurrentUser() principal: Principal,
    @Param() params: TravelCityParamDto,
    @Body() body: TravelCityUpsertDto,
  ): Promise<TravelCity> {
    try {
      return await this.catalog.upsert(params.locationId, body.enabled, principal.id);
    } catch (error) {
      if (error instanceof NotACityError) {
        throw new BadRequestException({ message: error.message, reason: 'not_a_city' });
      }
      if (error instanceof LocationNotFoundError) throw new NotFoundException(error.message);
      throw error;
    }
  }

  @Delete(':locationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission('permission.location.edit')
  @ApiOperation({
    summary: 'Take a city out of the catalogue.',
    description:
      'Daters already travelling there read as home again at their next request. Audited.',
  })
  @ApiNoContentResponse({ description: 'Removed.' })
  @ApiNotFoundResponse({ description: 'Not in the catalogue.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: TravelCityParamDto,
  ): Promise<void> {
    if (!(await this.catalog.remove(params.locationId, principal.id))) {
      throw new NotFoundException('That city is not in the catalogue.');
    }
  }
}
