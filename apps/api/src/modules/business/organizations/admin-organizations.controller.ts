/**
 * §27 row 1's Super Admin column — "Parent-child hierarchy" (P101a · `ADS-3`).
 * Reading is `permission.enterprise.read` (non-mutating, so the Read-only
 * Auditor sees it); suspending and reinstating are `permission.enterprise.manage`,
 * audited inside the decision's transaction. Suspension removes every grant's
 * reach into the locations at once (ADR-141 §1). The console is TASK-101f's.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  AdminOrganizationList,
  AdminOrganizationListItem,
  LeadRouteList,
  OrganizationImportList,
  OrganizationLocationList,
  LeadRouting,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AdminOrganizationListQueryDto,
  OrganizationDecisionDto,
  OrganizationParamDto,
} from './organization.dto.js';
import { translateOrganizationError } from './organization.errors.js';
import { OrganizationImportService } from './organization-import.service.js';
import { OrganizationService } from './organization.service.js';
import { LeadRoutesQueryDto } from './routing/lead-routing.dto.js';
import { LeadRoutingService } from './routing/lead-routing.service.js';

const READ = 'permission.enterprise.read';
const MANAGE = 'permission.enterprise.manage';
const DEFAULT_LIMIT = 25;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/organizations', version: '1' })
export class AdminOrganizationsController {
  constructor(
    private readonly organizations: OrganizationService,
    private readonly routing: LeadRoutingService,
    private readonly importService: OrganizationImportService,
  ) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every enterprise organization, newest first, optionally one status.' })
  @ApiOkResponse({ description: 'A keyset page.' })
  async list(@Query() query: AdminOrganizationListQueryDto): Promise<AdminOrganizationList> {
    return translateOrganizationError(async () =>
      this.organizations.adminList(query.status, query.cursor, query.limit ?? DEFAULT_LIMIT),
    );
  }

  @Get(':organizationId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One organization, with who founded it and the last decision’s note.' })
  @ApiOkResponse({ description: 'The organization.' })
  async read(@Param() params: OrganizationParamDto): Promise<AdminOrganizationListItem> {
    return translateOrganizationError(async () =>
      this.organizations.adminRead(params.organizationId),
    );
  }

  /** P101f: §40 ▸ Locations — every location it has had, read-only (its team manages them). */
  @Get(':organizationId/locations')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'An organization’s locations, current and former.' })
  @ApiOkResponse({ description: 'The locations.' })
  async locations(@Param() params: OrganizationParamDto): Promise<OrganizationLocationList> {
    return translateOrganizationError(async () =>
      this.organizations.adminLocations(params.organizationId),
    );
  }

  /** P101f: §40 ▸ Bulk — its uploads and their counts, read-only (its team applies them). */
  @Get(':organizationId/imports')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'An organization’s bulk uploads, newest first, with their counts.' })
  @ApiOkResponse({ description: 'The uploads.' })
  async imports(@Param() params: OrganizationParamDto): Promise<OrganizationImportList> {
    return translateOrganizationError(async () =>
      this.importService.adminList(params.organizationId),
    );
  }

  /** P101b: §27's "routing engine", read-only — the owners write the rules. */
  @Get(':organizationId/lead-routing')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'An organization’s lead-routing rules, as its owners saved them.' })
  @ApiOkResponse({ description: 'The rules and the fallback.' })
  async leadRouting(@Param() params: OrganizationParamDto): Promise<LeadRouting> {
    return translateOrganizationError(async () => this.routing.read(params.organizationId));
  }

  @Get(':organizationId/lead-routes')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'The leads routed at its locations, newest first.' })
  @ApiOkResponse({ description: 'A keyset page.' })
  async leadRoutes(
    @Param() params: OrganizationParamDto,
    @Query() query: LeadRoutesQueryDto,
  ): Promise<LeadRouteList> {
    return translateOrganizationError(async () =>
      this.routing.routes(params.organizationId, query.cursor, query.limit ?? 50),
    );
  }

  @Post(':organizationId/decision')
  @RequiresPermission(MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Suspend or reinstate. A suspended organization’s team reaches no location.',
  })
  @ApiOkResponse({ description: 'The organization as decided.' })
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationParamDto,
    @Body() body: OrganizationDecisionDto,
  ): Promise<AdminOrganizationListItem> {
    return translateOrganizationError(async () =>
      this.organizations.decide(params.organizationId, body.decision, body.note, principal.id),
    );
  }
}
