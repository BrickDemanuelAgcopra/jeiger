/**
 * `/api/v1/businesses/:businessId/service-area` — feature map §7's service-area
 * row, the **Business** column (`BIZ-1`, `GEO-2`).
 *
 * §7 puts "Address, map pin, service area" in the Business/Organizer column
 * with "Edit" beside it, and until `TASK-033` only `/admin/service-areas`
 * existed — gated at `permission.location.edit`, an internal permission no shop
 * owner holds. The dashboard's listing editor is the surface that row is about,
 * so this is the route it writes through.
 *
 * ## It lives in `modules/geo`, not `modules/business`
 *
 * `service_areas` is this module's table and `ServiceAreaService` is its
 * service, including the `geo.max_polygon_points` check and the
 * exactly-one-shape rule. A controller in `modules/business` would either
 * import that service across a module boundary or re-implement the rule —
 * CLAUDE.md forbids the second and the first is what this file is. The *path*
 * is scoped to a business because that is what the permission is scoped to;
 * where a controller sits and what its URL says are separate questions.
 *
 * ## One service area per business, and why this reads as "the" service area
 *
 * `ServiceAreaService` supports many per owner and this route exposes one:
 * `PUT` replaces whatever is there. Feature map §7 writes "service area"
 * singular, a listing editor has one control for it, and a business that could
 * accumulate overlapping areas would need a precedence rule that nobody has
 * asked for — the same argument `ServiceAreaInputSchema` makes for refusing two
 * *shapes* at once. The platform-side console keeps the plural view.
 *
 * ## `permission.business.edit`, scoped
 *
 * The same permission the rest of the listing editor carries, so a Manager who
 * may change the address may change where the van goes, and a Billing Only
 * member may do neither. `RolesGuard` asks `RbacService.can(userId, permission,
 * businessId)`, so holding it at one listing confers nothing at another.
 *
 * **No `@Requires()`.** Stating where you trade is part of having a listing,
 * not a capability a plan sells.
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
  Put,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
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
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import {
  BusinessIdParamDto,
  BusinessServiceAreaBodyDto,
  ServiceAreaResponse,
} from '../dto/geo.dto.js';
import { BoundaryTooLargeError } from '../locations/location.service.js';
import { ServiceAreaNotFoundError, ServiceAreaService } from './service-area.service.js';

const EDIT = 'permission.business.edit';

@ApiTags('business-service-area')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/service-area', version: '1' })
export class BusinessServiceAreasController {
  constructor(private readonly areas: ServiceAreaService) {}

  @Get()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Where this listing will travel, if it has said.',
    description: '`null` when nothing has been set — which is not the same as "nowhere".',
  })
  @ApiOkResponse({ type: ServiceAreaResponse, description: 'Null when none is set.' })
  async get(@Param() params: BusinessIdParamDto): Promise<ServiceArea | null> {
    const areas = await this.areas.listFor('business', params.businessId);
    return areas[0] ?? null;
  }

  /**
   * Replace it.
   *
   * `PUT` rather than `POST`, because the resource is "this listing's service
   * area" and there is one of it. A second write replaces the first in the same
   * transaction the service already uses, so a listing never briefly has two.
   */
  @Put()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Set or replace the service area.',
    description:
      'Exactly one of a named location, a centre with a radius, or a GeoJSON boundary — two at ' +
      'once is refused rather than given a precedence rule.',
  })
  @ApiOkResponse({ type: ServiceAreaResponse })
  @ApiUnprocessableEntityResponse({ description: 'The boundary exceeds geo.max_polygon_points.' })
  async put(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessIdParamDto,
    @Body() body: BusinessServiceAreaBodyDto,
  ): Promise<ServiceArea> {
    const input = parseArea(params.businessId, body);
    const existing = await this.areas.listFor('business', params.businessId);

    try {
      const first = existing[0];
      if (first === undefined) return await this.areas.create(input, principal.id);

      /*
       * Any extras are removed, so "one per business" holds even for a listing
       * that acquired several through the platform-side console. Done after the
       * update rather than before, so a rejected boundary leaves the listing
       * with what it had.
       */
      const updated = await this.areas.update(first.id, input, principal.id);
      await Promise.all(
        existing.slice(1).map(async (extra) => this.areas.remove(extra.id, principal.id)),
      );
      return updated;
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Stop declaring a service area.' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'This listing has no service area.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessIdParamDto,
  ): Promise<void> {
    const existing = await this.areas.listFor('business', params.businessId);
    if (existing.length === 0) throw new NotFoundException('This listing has no service area.');

    try {
      await Promise.all(existing.map(async (area) => this.areas.remove(area.id, principal.id)));
    } catch (error) {
      throw asHttp(error);
    }
  }
}

/**
 * The owner comes from the path, never from the body.
 *
 * `ServiceAreaInputSchema` is `.strict()` and carries the exactly-one-shape
 * refinement, so this is where a request with both a radius and a boundary is
 * refused — with the schema's own message on the right field rather than a
 * generic 422.
 */
function parseArea(businessId: string, body: BusinessServiceAreaBodyDto): ServiceAreaInput {
  const parsed = ServiceAreaInputSchema.safeParse({
    ...body,
    ownerType: 'business',
    ownerId: businessId,
  });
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
