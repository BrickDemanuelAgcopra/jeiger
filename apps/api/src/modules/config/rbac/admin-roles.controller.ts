/**
 * `/api/v1/admin/roles` and `/api/v1/admin/users/:userId/roles` — feature map
 * §38's "Roles & permissions" console (`CFG-2`).
 *
 * **The matrix is read-only and the grants are not.** `GET /admin/roles`
 * returns the catalogue — every role, every permission, and which roles hold
 * which — and there is no route that changes it. That is the same posture
 * `/admin/config` takes towards the *set of keys*: a permission exists because
 * a route asks for it, so it ships with that route, and a console able to give
 * the Read-only Auditor a mutation at three in the morning would make the
 * acceptance criterion untestable.
 *
 * What an administrator *does* change is who holds a role, and that is the
 * decision worth auditing: `POST` and `DELETE` on a user's grants, both writing
 * `admin_audit` in the same transaction as the change (`RbacService`).
 *
 * **`permission.role.assign` is held by the Super Admin alone**, asserted in
 * the matrix test. It is the permission that reaches every other permission, so
 * spreading it across roles would make the other fifteen roles decorative.
 *
 * **No `@Requires()` here.** PDD §6's `can()` gates *user entitlements* — plans,
 * quotas, geo — and arrives with its decorator in P14. Admin routes are gated by
 * internal RBAC, which as of this prompt is the real thing.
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
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { PERMISSIONS, ROLES, type RoleAssignment } from '@jeiger/contracts';

import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  GrantRoleDto,
  PermissionResponse,
  RoleAssignmentResponse,
  RoleCatalogueResponse,
  UserIdParamDto,
  UserRoleParamDto,
} from './dto/rbac.dto.js';
import { RbacService } from './rbac.service.js';
import { RoleGrantRejectedError } from './rbac.types.js';
import { AdminOnly, RequiresPermission } from './roles.guard.js';

@ApiTags('admin/roles')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin', version: '1' })
export class AdminRolesController {
  constructor(private readonly rbac: RbacService) {}

  @Get('roles')
  @RequiresPermission('permission.role.read')
  @ApiOperation({
    summary: 'The role catalogue and the permission matrix (feature map §38).',
    description:
      'Read-only: roles and permissions are catalogued in code and seeded, so this reports what ' +
      'the platform ships with. `seeded` says whether the row also exists in the database, which ' +
      'is how a migration that has not run yet is visible rather than silent.',
  })
  @ApiOkResponse({ type: RoleCatalogueResponse })
  async catalogue(): Promise<RoleCatalogueResponse> {
    const stored = new Set((await this.rbac.storedRoles()).map((row) => row.key));

    return {
      roles: ROLES.map((role) => ({
        key: role.key,
        scope: role.scope,
        label: role.label,
        description: role.description,
        permissions: [...role.permissions],
        seeded: stored.has(role.key),
      })),
      permissions: PERMISSIONS.map((entry) => toPermissionResponse(entry)),
    };
  }

  @Get('users/:userId/roles')
  @RequiresPermission('permission.role.read')
  @ApiOperation({ summary: 'Every role one account holds, at every scope.' })
  @ApiOkResponse({ type: [RoleAssignmentResponse] })
  async assignments(@Param() params: UserIdParamDto): Promise<RoleAssignment[]> {
    return this.rbac.assignmentsFor(params.userId);
  }

  @Post('users/:userId/roles')
  @RequiresPermission('permission.role.assign')
  @ApiOperation({
    summary: 'Grant a role.',
    description:
      'An internal role is granted platform-wide and must name no subject; a business, group or ' +
      'network role must name one. Written to admin_audit in the same transaction.',
  })
  @ApiCreatedResponse({ type: RoleAssignmentResponse })
  async grant(
    @CurrentUser() principal: Principal,
    @Param() params: UserIdParamDto,
    @Body() body: GrantRoleDto,
  ): Promise<RoleAssignment> {
    try {
      return await this.rbac.grant(
        {
          userId: params.userId,
          role: body.role,
          scopeId: body.scopeId,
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

  @Delete('users/:userId/roles/:assignmentId')
  @RequiresPermission('permission.role.assign')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Revoke a role.',
    description: 'Audited, and the account’s cached roles are dropped so it takes effect at once.',
  })
  @ApiNoContentResponse()
  async revoke(
    @CurrentUser() principal: Principal,
    @Param() params: UserRoleParamDto,
  ): Promise<void> {
    try {
      await this.rbac.revoke(params.assignmentId, principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }
}

/**
 * Domain error → HTTP status, for this console only.
 *
 * Every reason reaches the operator, unlike the authentication errors
 * `auth-error.mapper.ts` deliberately flattens: the caller here is a member of
 * staff acting on a console that already lists the roles, so "that account
 * already holds this role" tells them nothing they could not see, and hiding it
 * would produce a screen that can only say "something went wrong".
 */
/**
 * One catalogue entry, as the console renders it.
 *
 * `module` is *omitted* rather than sent as null for an internal or group
 * permission: there is no dashboard section to tick, and a null would render as
 * an empty checkbox list rather than as no list at all.
 */
function toPermissionResponse(entry: (typeof PERMISSIONS)[number]): PermissionResponse {
  const response: PermissionResponse = {
    key: entry.key,
    label: entry.label,
    description: entry.description,
    mutating: entry.mutating,
    scopes: [...entry.scopes],
  };
  if (entry.module !== undefined) response.module = entry.module;
  return response;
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
