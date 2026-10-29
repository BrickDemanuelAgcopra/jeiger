/**
 * An organization's lead routing (P101b · `ADS-3`; feature map §27 row 1 "lead
 * routing"; ADR-142 §1).
 *
 * | Route | Gate |
 * |---|---|
 * | `GET /organizations/:id/lead-routing` | `permission.team.manage` at the organization |
 * | `PUT /organizations/:id/lead-routing` | `@Requires('enterprise.routing')` (flag `enterprise_lead_routing`) **and** `permission.team.manage` at the organization |
 * | `GET /organizations/:id/lead-routes` | `permission.team.manage` at the organization |
 *
 * Who handles which leads is the organization's structure, so it is the verb
 * that runs its team and its locations. Reading is never gated by the plan:
 * a lapsed plan stops routing, it does not hide what was routed.
 */

import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { LeadRoutingInputSchema, type LeadRouteList, type LeadRouting } from '@jeiger/contracts';

import { RequiresPermission } from '../../../config/rbac/roles.guard.js';
import { Requires } from '../../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../../identity/current-user.decorator.js';
import type { Principal } from '../../../identity/identity.types.js';
import { ORGANIZATION_TEAM } from '../organization.constants.js';
import { OrganizationParamDto } from '../organization.dto.js';
import { translateOrganizationError } from '../organization.errors.js';
import { LeadRoutesQueryDto, LeadRoutingDto } from './lead-routing.dto.js';
import { LeadRoutingService } from './lead-routing.service.js';
import { WithOrganizationContext } from '../organization-context.guard.js';

const AT_ORGANIZATION = { scopeParam: 'organizationId' } as const;
const DEFAULT_LIMIT = 50;

@ApiTags('organizations')
@ApiBearerAuth()
@WithOrganizationContext()
@Controller({ path: 'organizations', version: '1' })
export class OrganizationLeadRoutingController {
  constructor(private readonly routing: LeadRoutingService) {}

  @Get(':organizationId/lead-routing')
  @RequiresPermission(ORGANIZATION_TEAM, AT_ORGANIZATION)
  @ApiOperation({ summary: 'The rule set deciding who handles each lead at the locations.' })
  @ApiOkResponse({ description: 'The rules and the fallback; `updatedAt` null before any save.' })
  async read(@Param() params: OrganizationParamDto): Promise<LeadRouting> {
    return translateOrganizationError(async () => this.routing.read(params.organizationId));
  }

  @Put(':organizationId/lead-routing')
  @Requires('enterprise.routing')
  @RequiresPermission(ORGANIZATION_TEAM, AT_ORGANIZATION)
  @ApiOperation({
    summary: 'Replace the rule set. Every round-robin starts again.',
    description:
      'A refusal is `invalid` with `fieldErrors` at each path (`rules.1.when.0.businessIds.2`): ' +
      'a location or group not the organization’s, a person who does not handle leads at the ' +
      'organization or one of its groups, more than `enterprise.routing_max_rules` rules.',
  })
  @ApiOkResponse({ description: 'The rule set as saved.' })
  async save(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationParamDto,
    @Body() body: LeadRoutingDto,
  ): Promise<LeadRouting> {
    const input = LeadRoutingInputSchema.parse({ rules: body.rules, fallback: body.fallback });
    return translateOrganizationError(async () =>
      this.routing.save(params.organizationId, input, principal.id),
    );
  }

  @Get(':organizationId/lead-routes')
  @RequiresPermission(ORGANIZATION_TEAM, AT_ORGANIZATION)
  @ApiOperation({ summary: 'The leads routed at the locations, newest first.' })
  @ApiOkResponse({ description: 'A keyset page.' })
  async routes(
    @Param() params: OrganizationParamDto,
    @Query() query: LeadRoutesQueryDto,
  ): Promise<LeadRouteList> {
    return translateOrganizationError(async () =>
      this.routing.routes(params.organizationId, query.cursor, query.limit ?? DEFAULT_LIMIT),
    );
  }
}
