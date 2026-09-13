/**
 * `/api/v1/groups/:groupId/organizers` — §10's Roles row (`GRP-3`).
 *
 * > "Roles: Primary Organizer, Co-Organizer, Assistant Organizer, Event
 * > Organizer, Event Host, Network Admin | — | Assign | RBAC permission matrix"
 *
 * The business-team shape exactly (`BusinessTeamController`), with three
 * differences that are all §10's.
 *
 * **An organizer is a `user_roles` row, not a second table.** The same person
 * can be Co-Organizer of one group and Event Host of another, which is what a
 * scoped grant says; a `group_organizers` table would have to re-key on the
 * same three columns to say it.
 *
 * **The permission is `permission.group.roles`, which P42 added to the
 * catalogue.** §10's Roles row gives the organizer column the verb "Assign" and
 * there was no cell for it: `permission.group.edit` is explicitly the group's
 * *content* and `permission.membership.manage` is explicitly its *members*.
 * Because `group.primary_organizer`'s permission list is derived from the whole
 * group set, adding the key granted it to the Primary Organizer and to nobody
 * else — so a Co-Organizer cannot promote themselves, which is the escalation
 * an "assign" verb invites.
 *
 * **`group.primary_organizer` may not be granted here.** There is exactly one,
 * and moving it is `POST /groups/:groupId/transfer` under
 * `permission.group.transfer` — a different decision, with a different audit
 * entry, that also moves `groups.primary_organizer_id`. A grant route that
 * could mint a second owner would make the transfer route decorative, so
 * `ASSIGNABLE_GROUP_ROLES` omits it and the DTO's `@IsIn` refuses it before any
 * code runs.
 *
 * **Nobody bootstraps the first organizer here**, and that is intentional:
 * granting requires holding `permission.group.roles` on this group already, so
 * the first grant comes from `GroupService.create` (the creator becomes Primary
 * Organizer) or from a Super Admin's force transfer. There is therefore no
 * route by which naming an arbitrary uuid gains anything.
 */

import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  isAssignableGroupRole,
  PRIMARY_ORGANIZER_ROLE,
  type RoleAssignment,
} from '@jeiger/contracts';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

import { RbacService } from '../config/rbac/rbac.service.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { RoleGrantRejectedError } from '../config/rbac/rbac.types.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { GrantOrganizerRoleDto, OrganizerAssignmentParamDto } from './dto/group-member.dto.js';
import { GroupParamDto } from './dto/group.dto.js';
import { GroupEvents } from './group.events.js';
import { GroupService } from './listing/group.service.js';

@ApiTags('groups')
@ApiBearerAuth()
@Controller({ path: 'groups/:groupId/organizers', version: '1' })
export class GroupOrganizersController {
  constructor(
    private readonly rbac: RbacService,
    private readonly groups: GroupService,
    private readonly events: GroupEvents,
  ) {}

  @Get()
  @RequiresPermission('permission.group.roles', { scopeParam: 'groupId' })
  @ApiOperation({ summary: 'Everyone holding an organizer role on this group.' })
  @ApiOkResponse({ description: 'The `user_roles` grants at this group.' })
  async list(@Param() params: GroupParamDto): Promise<RoleAssignment[]> {
    // The group has to exist: listing grants at an invented uuid would answer
    // an empty array, which reads as "this group has no organizers".
    await this.groups.get(params.groupId);
    return this.rbac.assignmentsAt(params.groupId);
  }

  @Post()
  @RequiresPermission('permission.group.roles', { scopeParam: 'groupId' })
  @ApiOperation({
    summary: 'Make somebody a Co-, Assistant or Event Organizer, or an Event Host.',
    description:
      '`group.primary_organizer` is refused here: there is exactly one, and moving it is ' +
      '`POST /groups/:groupId/transfer`. Written to `admin_audit` in the same transaction as ' +
      'the grant.',
  })
  @ApiCreatedResponse({ description: 'The grant.' })
  async grant(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
    @Body() body: GrantOrganizerRoleDto,
  ): Promise<RoleAssignment> {
    await this.groups.get(params.groupId);

    /*
     * `@IsIn(ASSIGNABLE_GROUP_ROLES)` on the DTO has already refused anything
     * outside the four, so this is the belt to that pair of braces — and it is
     * worth having, because the two would otherwise drift the day somebody adds
     * a fifth group role to the catalogue and not to the DTO.
     */
    if (!isAssignableGroupRole(body.role)) {
      throw new BadRequestException(
        body.role === PRIMARY_ORGANIZER_ROLE
          ? 'A group has one Primary Organizer. Use the transfer route to move it.'
          : 'That is not a role a group may assign.',
      );
    }

    try {
      const assignment = await this.rbac.grant(
        { userId: body.userId, role: body.role, scopeId: params.groupId },
        principal.id,
      );
      await this.events.updated({
        groupId: params.groupId,
        change: 'organizers',
        actorId: principal.id,
      });
      return assignment;
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete(':assignmentId')
  @RequiresPermission('permission.group.roles', { scopeParam: 'groupId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Take an organizer role back.',
    description:
      'The group id is a guard, not a lookup key: a grant belonging to another group is ' +
      'reported as not found rather than removed. Revoking a role does not remove the person ' +
      'from the group — that is `PUT /members/:userId/status`.',
  })
  @ApiNoContentResponse()
  async revoke(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizerAssignmentParamDto,
  ): Promise<void> {
    try {
      await this.rbac.revoke(params.assignmentId, principal.id, params.groupId);
    } catch (error) {
      throw asHttp(error);
    }
    await this.events.updated({
      groupId: params.groupId,
      change: 'organizers',
      actorId: principal.id,
    });
  }
}

/** `RoleGrantRejectedError`'s reasons, as statuses. */
function asHttp(error: unknown): unknown {
  if (!(error instanceof RoleGrantRejectedError)) return error;
  if (error.reason === 'not_found') return new NotFoundException(error.message);
  if (error.reason === 'already_granted') return new ConflictException(error.message);
  return new BadRequestException(error.message);
}
