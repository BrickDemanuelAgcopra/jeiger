/**
 * `/api/v1/admin/service-areas` — feature map §4's "Service areas" (`GEO-2`).
 *
 * The administrative surface. The business-facing one is
 * `business-service-areas.controller.ts` next door — P33's dashboard route,
 * scoped to `permission.business.edit` at a `businessId`. (This header used to
 * say P19 would build it; P19 built `businesses` and the permission and left
 * the route, which is why the dashboard's listing editor is where it landed.)
 *
 * The two differ in what they can say. Here `ownerType` and `ownerId` are body
 * and query fields and a listing may hold several areas, because the platform
 * view is over every owner; there the owner comes from the path and there is
 * exactly one area, because feature map §7 writes "service area" singular and a
 * listing editor has one control for it.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  ServiceAreaInputSchema,
  fieldErrorsFromZod,
  type ServiceArea,
  type ServiceAreaInput,
} from '@jeiger/contracts';

import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import {
  ListServiceAreasQueryDto,
  LocationIdParamDto,
  ServiceAreaBodyDto,
  ServiceAreaResponse,
} from '../dto/geo.dto.js';
import { BoundaryTooLargeError } from '../locations/location.service.js';
import { ServiceAreaNotFoundError, ServiceAreaService } from './service-area.service.js';

@ApiTags('admin/service-areas')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/service-areas', version: '1' })
export class AdminServiceAreasController {
  constructor(private readonly areas: ServiceAreaService) {}

  @Get()
  @RequiresPermission('permission.location.read')
  @ApiOperation({ summary: 'Every service area belonging to one owner.' })
  @ApiOkResponse({ type: [ServiceAreaResponse] })
  async list(@Query() query: ListServiceAreasQueryDto): Promise<ServiceArea[]> {
    return this.areas.listFor(query.ownerType, query.ownerId);
  }

  @Get(':id')
  @RequiresPermission('permission.location.read')
  @ApiOperation({ summary: 'One service area.' })
  @ApiOkResponse({ type: ServiceAreaResponse })
  @ApiNotFoundResponse({ description: 'No such service area.' })
  async get(@Param() params: LocationIdParamDto): Promise<ServiceArea> {
    try {
      return await this.areas.get(params.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Post()
  @RequiresPermission('permission.location.edit')
  @ApiOperation({
    summary: 'Add a service area.',
    description:
      'Exactly one of a named location, a centre with a radius, or a GeoJSON boundary. Two at ' +
      'once is refused rather than given a precedence rule, because the honest answer to "which ' +
      'wins" is that nobody meant to set both.',
  })
  @ApiCreatedResponse({ type: ServiceAreaResponse })
  @ApiUnprocessableEntityResponse({ description: 'The boundary exceeds geo.max_polygon_points.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: ServiceAreaBodyDto,
  ): Promise<ServiceArea> {
    try {
      return await this.areas.create(parseArea(body), principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Put(':id')
  @RequiresPermission('permission.location.edit')
  @ApiOperation({ summary: 'Replace a service area.' })
  @ApiOkResponse({ type: ServiceAreaResponse })
  @ApiNotFoundResponse({ description: 'No such service area.' })
  @ApiUnprocessableEntityResponse({ description: 'The boundary exceeds geo.max_polygon_points.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: LocationIdParamDto,
    @Body() body: ServiceAreaBodyDto,
  ): Promise<ServiceArea> {
    try {
      return await this.areas.update(params.id, parseArea(body), principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete(':id')
  @RequiresPermission('permission.location.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a service area.' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No such service area.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: LocationIdParamDto,
  ): Promise<void> {
    try {
      await this.areas.remove(params.id, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }
}

function parseArea(body: ServiceAreaBodyDto): ServiceAreaInput {
  const parsed = ServiceAreaInputSchema.safeParse(body);
  if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
  return parsed.data;
}

function asHttp(error: unknown): Error {
  if (error instanceof ServiceAreaNotFoundError) return new NotFoundException(error.message);
  if (error instanceof BoundaryTooLargeError) {
    return new UnprocessableEntityException(error.message);
  }
  return error as Error;
}
