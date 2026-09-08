/**
 * `/api/v1/admin/locations` — feature map §4's "Geo database CRUD, neighborhood
 * polygons, featured cities, unsupported locations, overrides" (`GEO-1`).
 *
 * Full CRUD, like `/admin/eligibility-rules` and unlike `/admin/config` and
 * `/admin/roles`: a location is not a value against a catalogued key, it is a
 * *place*, and the set of them is not knowable in advance.
 *
 * Every route carries `@AdminOnly()` **and** names its permission —
 * `test/admin-routes.e2e.test.ts` sweeps the shipped router and fails one that
 * forgot either — and every mutation writes `admin_audit` inside its own
 * transaction.
 *
 * **The body is validated twice, on purpose.** `LocationBodyDto` checks the
 * envelope at the Nest boundary; `LocationInputSchema` checks the parts that
 * are a *rule* — "only a country may have no parent", "a country has no parent"
 * — which no decorator expresses and which the console has to apply identically
 * before it offers to save.
 *
 * **The boundary has its own endpoint**, because a 5MB GeoJSON body and a
 * 200-byte one do not belong on the same route: the polygon is capped by
 * `geo.max_polygon_points`, and putting it on the update route would make every
 * rename carry the cap's failure mode.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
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
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  LocationBoundarySchema,
  LocationInputSchema,
  fieldErrorsFromZod,
  type Location,
  type LocationBoundary,
  type LocationInput,
} from '@jeiger/contracts';

import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import {
  ListLocationsQueryDto,
  LocationBodyDto,
  LocationBoundaryBodyDto,
  LocationIdParamDto,
  LocationImportAcceptedResponse,
  LocationImportBodyDto,
  LocationPageResponse,
  LocationResponse,
} from '../dto/geo.dto.js';
import { LocationImportEnqueuer } from '../import/location-import.enqueuer.js';
import {
  BoundaryTooLargeError,
  LocationConflictError,
  LocationHasChildrenError,
  LocationHierarchyError,
  LocationNotFoundError,
  LocationService,
} from './location.service.js';

const DEFAULT_PAGE = 50;

@ApiTags('admin/locations')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/locations', version: '1' })
export class AdminLocationsController {
  constructor(
    private readonly locations: LocationService,
    private readonly imports: LocationImportEnqueuer,
  ) {}

  @Get()
  @RequiresPermission('permission.location.read')
  @ApiOperation({
    summary: 'Browse the hierarchy, including unsupported locations.',
    description: 'The table ships empty; rows arrive from the import or by hand.',
  })
  @ApiOkResponse({ type: LocationPageResponse })
  async list(@Query() query: ListLocationsQueryDto): Promise<{ items: Location[]; total: number }> {
    return this.locations.list({
      kind: query.kind,
      parentId: query.roots === true ? null : query.parentId,
      featured: query.featured,
      supported: query.supported,
      query: query.q,
      limit: query.limit ?? DEFAULT_PAGE,
      offset: query.offset ?? 0,
    });
  }

  @Get(':id')
  @RequiresPermission('permission.location.read')
  @ApiOperation({ summary: 'One location.' })
  @ApiOkResponse({ type: LocationResponse })
  @ApiNotFoundResponse({ description: 'No such location.' })
  async get(@Param() params: LocationIdParamDto): Promise<Location> {
    try {
      return await this.locations.get(params.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Post()
  @RequiresPermission('permission.location.edit')
  @ApiOperation({ summary: 'Add a location.' })
  @ApiCreatedResponse({ type: LocationResponse })
  @ApiConflictResponse({ description: 'That slug is taken under the same parent.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: LocationBodyDto,
  ): Promise<Location> {
    try {
      return await this.locations.create(parseLocation(body), principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Put(':id')
  @RequiresPermission('permission.location.edit')
  @ApiOperation({
    summary: 'Replace a location.',
    description:
      'A replace rather than a patch: a location is read as a whole — this parent, this name, ' +
      'these regional settings — and a partial update of one dimension is how a hierarchy comes ' +
      'to mean something nobody intended. Marking a city featured or a location unsupported is ' +
      'this route, with the flag flipped.',
  })
  @ApiOkResponse({ type: LocationResponse })
  @ApiNotFoundResponse({ description: 'No such location.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: LocationIdParamDto,
    @Body() body: LocationBodyDto,
  ): Promise<Location> {
    try {
      return await this.locations.update(params.id, parseLocation(body), principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Put(':id/boundary')
  @RequiresPermission('permission.location.edit')
  @ApiOperation({
    summary: 'Upload, replace or clear a boundary (feature map §4 "neighborhood polygons").',
    description:
      'Accepts a GeoJSON `Polygon` or `MultiPolygon` — a `Feature` wrapper is refused rather ' +
      'than unwrapped, because that is a file exported from the wrong menu. The geometry is ' +
      'repaired with `ST_MakeValid` and the centroid is filled in with `ST_PointOnSurface` when ' +
      'the row has none. `null` clears it.',
  })
  @ApiOkResponse({ type: LocationResponse })
  @ApiNotFoundResponse({ description: 'No such location.' })
  async setBoundary(
    @CurrentUser() principal: Principal,
    @Param() params: LocationIdParamDto,
    @Body() body: LocationBoundaryBodyDto,
  ): Promise<Location> {
    try {
      return await this.locations.setBoundary(params.id, parseBoundary(body), principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete(':id')
  @RequiresPermission('permission.location.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove a location.',
    description:
      'Refused while it has children. Prefer `supported: false` when JEIGER simply does not ' +
      'operate somewhere — the row stays, so an address still resolves and a report still says ' +
      'where it came from.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No such location.' })
  @ApiConflictResponse({ description: 'It still has children.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: LocationIdParamDto,
  ): Promise<void> {
    try {
      await this.locations.remove(params.id, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Post('import')
  @RequiresPermission('permission.location.edit')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Build or refresh the hierarchy from a GeoNames dump (`GEO-1`).',
    description:
      'Enqueues; `api-worker` runs it. Idempotent on `external_ref`, so re-running after a ' +
      'partial failure writes only what is missing, and an administrator’s `featured`, ' +
      '`supported` and override edits are never overwritten. Source and licence: ' +
      'GeoNames, CC BY 4.0 — see docs/geo/LOCATION_DATASET.md.',
  })
  @ApiAcceptedResponse({ type: LocationImportAcceptedResponse })
  async import(
    @CurrentUser() principal: Principal,
    @Body() body: LocationImportBodyDto,
  ): Promise<{ jobId: string; source: string }> {
    return this.imports.enqueue(body, principal.id);
  }
}

/** The shared schema's view of the body — see the header for why there are two. */
function parseLocation(body: LocationBodyDto): LocationInput {
  const parsed = LocationInputSchema.safeParse(body);
  if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
  return parsed.data;
}

function parseBoundary(body: LocationBoundaryBodyDto): LocationBoundary | null {
  if (body.boundary === null || body.boundary === undefined) return null;

  const parsed = LocationBoundarySchema.safeParse(body.boundary);
  if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
  return parsed.data;
}

function asHttp(error: unknown): Error {
  if (error instanceof LocationNotFoundError) return new NotFoundException(error.message);
  if (error instanceof LocationHasChildrenError) return new ConflictException(error.message);
  if (error instanceof LocationConflictError) return new ConflictException(error.message);
  // A boundary that is legal GeoJSON but too big is a well-formed request the
  // server will not act on — 422, not 400.
  if (error instanceof BoundaryTooLargeError) {
    return new UnprocessableEntityException(error.message);
  }
  if (error instanceof LocationHierarchyError) return new BadRequestException(error.message);
  return error as Error;
}
