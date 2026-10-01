/**
 * `/api/v1/businesses/:businessId/team` — feature map §38's "team
 * invite/remove, location access, job title, per-module access" (`CFG-2`).
 *
 * **The whole route is one permission, checked at a scope.**
 * `@RequiresPermission('permission.team.manage', { scopeParam: 'businessId' })`
 * makes `RolesGuard` ask `RbacService.can(userId, permission, businessId)`, so
 * an Owner of one business cannot touch another's team — the platform-wide
 * derivation that would let them is exactly what the guard's scoped form
 * exists to avoid. A Super Admin passes because their grant is `scope_id NULL`,
 * with no special case anywhere.
 *
 * **A team member is a `user_roles` row, not a second table.** §38's three
 * columns describe *this grant* — the same person can be Manager of one
 * business with two locations and Analyst of another — and a
 * `business_team_members` table would have to re-key on the same three columns
 * to say so.
 *
 * **Nobody can bootstrap the first Owner here, and that is intentional.**
 * Granting requires holding `permission.team.manage` on this business already,
 * so the first grant comes from a Super Admin (`permission.role.assign`) or, at
 * P19, from the claim flow that creates the business. There is therefore no
 * route by which naming an arbitrary uuid gains anything.
 *
 * **`businesses` does not exist yet — P19 · TASK-019 builds it.** So this
 * controller cannot check that the id names a real business, and it does not
 * pretend to: `user_roles.scope_id` carries no foreign key (see the entity), and
 * P19 adds the existence check when there is a table to check against. What is
 * enforced today is the part that matters — who may make the grant.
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
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { roleDefinition, type RoleAssignment } from '@jeiger/contracts';

import { RbacService } from '../config/rbac/rbac.service.js';
import { BusinessStore } from './business.store.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { RoleGrantRejectedError } from '../config/rbac/rbac.types.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  BusinessTeamMemberParamDto,
  BusinessTeamMemberResponse,
  BusinessTeamParamDto,
  InviteTeamMemberDto,
} from './dto/business-team.dto.js';

@ApiTags('businesses')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/team', version: '1' })
export class BusinessTeamController {
  constructor(
    private readonly rbac: RbacService,
    private readonly businesses: BusinessStore,
  ) {}

  /**
   * P101a · ADR-141: a business role may now be granted at an enterprise
   * organization or a location group, and `team.manage` there answers through
   * the exact match on that id. This route is a **listing's** team, so an id
   * that is not a listing is a 404 — an organization's grants go through
   * `/organizations/:id/team`, which keeps its last Owner and its groups.
   */
  private async assertListing(businessId: string): Promise<void> {
    if ((await this.businesses.findById(businessId)) === undefined) {
      throw new NotFoundException('No such business.');
    }
  }

  @Get()
  @RequiresPermission('permission.team.manage', { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Everyone with a role on this business.' })
  @ApiOkResponse({ type: [BusinessTeamMemberResponse] })
  async list(@Param() params: BusinessTeamParamDto): Promise<RoleAssignment[]> {
    await this.assertListing(params.businessId);
    return this.rbac.assignmentsAt(params.businessId);
  }

  @Post()
  @RequiresPermission('permission.team.manage', { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Add a team member (feature map §38).',
    description:
      'The role grants; `modules` only ever takes away, and `locationIds` empty means every ' +
      'location. Written to admin_audit in the same transaction as the grant.',
  })
  @ApiCreatedResponse({ type: BusinessTeamMemberResponse })
  async invite(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessTeamParamDto,
    @Body() body: InviteTeamMemberDto,
  ): Promise<RoleAssignment> {
    // A business team holds business roles. Refusing anything else here rather
    // than letting `RbacService.grant` refuse it on scope keeps the message
    // useful: "that is not a business role" is a different mistake from "that
    // role needs a subject".
    if (roleDefinition(body.role)?.scope !== 'business') {
      throw new BadRequestException('A business team member must hold a business role.');
    }
    await this.assertListing(params.businessId);

    try {
      return await this.rbac.grant(
        {
          userId: body.userId,
          role: body.role,
          scopeId: params.businessId,
          jobTitle: body.jobTitle,
          locationIds: body.locationIds,
          modules: body.modules,
        },
        principal.id,
      );
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete(':assignmentId')
  @RequiresPermission('permission.team.manage', { scopeParam: 'businessId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove a team member.',
    description:
      'The business id is a guard, not a lookup key: a grant belonging to another business is ' +
      'reported as not found rather than removed.',
  })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessTeamMemberParamDto,
  ): Promise<void> {
    await this.assertListing(params.businessId);
    try {
      await this.rbac.revoke(params.assignmentId, principal.id, params.businessId);
    } catch (error) {
      throw asHttp(error);
    }
  }
}

function asHttp(error: unknown): Error {
  if (!(error instanceof RoleGrantRejectedError)) return error as Error;

  switch (error.reason) {
    case 'not_found':
      return new NotFoundException(error.message);
    case 'already_granted':
      return new ConflictException(error.message);
    default:
      return new BadRequestException(error.message);
  }
}
