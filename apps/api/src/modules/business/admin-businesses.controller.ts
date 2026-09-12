/**
 * `/admin/businesses` — feature map §40's *Businesses ├ All/Pending/Claimed*,
 * plus its closure and report queues (`BIZ-1`, `BIZ-7`).
 *
 * **Every route carries `@AdminOnly()` *and* names a permission**, which is the
 * rule `admin-routes.e2e.test.ts` sweeps the shipped router for. Reads take
 * `permission.business.read`, which is non-mutating and therefore in the
 * Read-only Auditor's derived grant; writes take `permission.business.verify`,
 * which is not. `@AdminOnly()` alone is sixteen roles wide and would put the
 * claim queue in front of the Advertising console.
 *
 * **Every mutation is audited inside its own transaction.** The services do it
 * — `BusinessService.setStatus`, `HoursService.decideClosure`,
 * `BusinessReportService.resolve` — because `admin_audit` and the change it
 * describes have to commit or roll back together, and a controller that wrote
 * the audit row afterwards would produce a record of a change that failed.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { reportQueueOf, type BusinessReportKind } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  BusinessListQueryDto,
  BusinessPageResponse,
  BusinessParamDto,
  SetStatusDto,
  UpdateBusinessDto,
} from './dto/business.dto.js';
import { ClosureQueryDto, ClosureResponse, DecideClosureDto } from './dto/hours.dto.js';
import {
  ReportPageResponse,
  ReportParamDto,
  ReportQueryDto,
  ReportResponse,
  ResolveReportDto,
} from './dto/submission.dto.js';
import { HoursRejectedError, HoursService } from './hours/hours.service.js';
import { BusinessRejectedError, BusinessService } from './listing/business.service.js';
import { BusinessReportService, ReportRejectedError } from './reports/business-report.service.js';
import { BusinessStore } from './business.store.js';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/businesses', version: '1' })
export class AdminBusinessesController {
  constructor(
    private readonly businesses: BusinessService,
    private readonly store: BusinessStore,
    private readonly hours: HoursService,
    private readonly reports: BusinessReportService,
  ) {}

  /*
   * ------------------------------------------------------- closures (§7)
   *
   * Declared before `:businessId`, because `path-to-regexp` matches in
   * declaration order and `closures` would otherwise be read as a uuid — which
   * the DTO would then refuse with a confusing 400.
   */

  @Get('closures')
  @RequiresPermission('permission.business.read')
  @ApiOperation({ summary: 'The closure/reopen approval queue (feature map §7).' })
  @ApiOkResponse({ type: [ClosureResponse] })
  async closures(@Query() query: ClosureQueryDto): Promise<{ items: unknown[]; total: number }> {
    return this.store.listClosures(query.status, query.limit ?? 20, query.offset ?? 0);
  }

  @Post('closures/:closureId/decision')
  @RequiresPermission('permission.business.verify')
  @ApiOperation({
    summary: 'Approve, reject or reopen a closure.',
    description:
      'Only an approved closure reaches the hours engine, which is the whole content of this ' +
      'step: a requested closure changes nothing about whether the listing is open.',
  })
  @ApiOkResponse({ type: ClosureResponse })
  async decideClosure(
    @CurrentUser() principal: Principal,
    @Param('closureId') closureId: string,
    @Body() body: DecideClosureDto,
  ): Promise<unknown> {
    return translate(async () => this.hours.decideClosure(closureId, body.decision, principal.id));
  }

  /*
   * -------------------------------------------------------- reports (§8)
   */

  @Get('reports')
  @RequiresPermission('permission.business.read')
  @ApiOperation({
    summary: 'The edit-review and investigation queues (`BIZ-7`).',
    description:
      'Filter by `kind`: `suggested_edit` is §8’s edit-review queue, `duplicate` and `fraud` ' +
      'its investigation queue.',
  })
  @ApiOkResponse({ type: ReportPageResponse })
  async listReports(@Query() query: ReportQueryDto): Promise<ReportPageResponse> {
    const page = await this.reports.list({
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.kind === undefined ? {} : { kind: query.kind }),
      ...(query.businessId === undefined ? {} : { businessId: query.businessId }),
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    });
    return { items: page.items.map((row) => projectReport(row)), total: page.total };
  }

  @Post('reports/:reportId/apply')
  @RequiresPermission('permission.business.verify')
  @ApiOperation({
    summary: 'Apply a suggested edit to the listing it proposes changing.',
    description:
      'Runs through the same `BusinessService.update` an owner uses, so a stranger’s proposal is ' +
      'held to the same lengths, limits and coordinate checks.',
  })
  @ApiOkResponse({ type: ReportResponse })
  async applyEdit(
    @CurrentUser() principal: Principal,
    @Param() params: ReportParamDto,
  ): Promise<ReportResponse> {
    return translate(async () =>
      projectReport(await this.reports.applyEdit(params.reportId, principal.id)),
    );
  }

  @Post('reports/:reportId/resolution')
  @RequiresPermission('permission.business.verify')
  @ApiOperation({ summary: 'Pick a report up, action it, or dismiss it.' })
  @ApiOkResponse({ type: ReportResponse })
  async resolveReport(
    @CurrentUser() principal: Principal,
    @Param() params: ReportParamDto,
    @Body() body: ResolveReportDto,
  ): Promise<ReportResponse> {
    return translate(async () =>
      projectReport(
        await this.reports.resolve(
          params.reportId,
          body.status,
          body.resolution ?? null,
          principal.id,
        ),
      ),
    );
  }

  /*
   * ------------------------------------------------------------- listings
   */

  @Get()
  @RequiresPermission('permission.business.read')
  @ApiOperation({ summary: 'Every listing, filtered — §40’s All/Pending/Claimed.' })
  @ApiOkResponse({ type: BusinessPageResponse })
  async list(@Query() query: BusinessListQueryDto): Promise<{ items: unknown[]; total: number }> {
    return this.store.list({
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.ownerUserId === undefined ? {} : { ownerUserId: query.ownerUserId }),
      ...(query.locationId === undefined ? {} : { locationId: query.locationId }),
      ...(query.categoryId === undefined ? {} : { categoryId: query.categoryId }),
      ...(query.venueCapable === undefined ? {} : { venueCapable: query.venueCapable }),
      ...(query.claimed === undefined ? {} : { claimed: query.claimed }),
      ...(query.q === undefined ? {} : { query: query.q }),
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    });
  }

  @Get(':businessId')
  @RequiresPermission('permission.business.read')
  @ApiOperation({ summary: 'One listing, in whatever state it is in.' })
  @ApiOkResponse({
    description:
      'The listing’s own columns merged with its aggregate — coordinates, categories and ' +
      'attributes. Wider than `BusinessResponse`, which is the public projection.',
  })
  async get(@Param() params: BusinessParamDto): Promise<unknown> {
    return translate(async () => {
      const row = await this.businesses.get(params.businessId);
      const aggregate = await this.businesses.aggregate(row);
      return { ...row, ...aggregate, row: undefined };
    });
  }

  @Patch(':businessId')
  @RequiresPermission('permission.business.verify')
  @ApiOperation({
    summary: 'Edit any listing (feature map §7’s “Moderate”).',
    description: 'Written to `admin_audit` with a before-and-after of the moderated fields.',
  })
  @ApiOkResponse({ description: 'The edited listing’s id and slug.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: UpdateBusinessDto,
  ): Promise<{ id: string; slug: string }> {
    return translate(async () => {
      const row = await this.businesses.updateAsAdmin(
        params.businessId,
        body as never,
        principal.id,
      );
      return { id: row.id, slug: row.slug };
    });
  }

  @Patch(':businessId/status')
  @RequiresPermission('permission.business.verify')
  @ApiOperation({
    summary: 'Publish, suspend or remove a listing.',
    description:
      'Never deletes the row: the reviews, products and bookings later prompts hang off it have ' +
      'to keep resolving.',
  })
  @ApiOkResponse({ description: 'The listing’s id and the status it now holds.' })
  async setStatus(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: SetStatusDto,
  ): Promise<{ id: string; status: string }> {
    return translate(async () => {
      const row = await this.businesses.setStatus(
        params.businessId,
        body.status,
        principal.id,
        body.note,
      );
      return { id: row.id, status: row.status };
    });
  }
}

function projectReport(row: {
  id: string;
  businessId: string;
  kind: string;
  reporterUserId: string | null;
  status: string;
  payload: unknown;
  resolution: string | null;
  caseId: string | null;
  decidedAt: Date | null;
  createdAt: Date;
}): ReportResponse {
  return {
    id: row.id,
    businessId: row.businessId,
    kind: row.kind,
    queue: reportQueueOf(row.kind as BusinessReportKind),
    reporterUserId: row.reporterUserId,
    status: row.status,
    payload: row.payload,
    resolution: row.resolution,
    caseId: row.caseId,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Domain refusals to HTTP, mapped by reason. */
async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof BusinessRejectedError ||
      error instanceof HoursRejectedError ||
      error instanceof ReportRejectedError
    ) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      if (error.reason === 'decided') throw new ConflictException(error.message);
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}
