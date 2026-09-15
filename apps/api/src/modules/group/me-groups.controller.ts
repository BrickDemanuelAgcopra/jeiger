/**
 * `GET /api/v1/me/groups` — the groups the caller runs (P51 · `GRP-3`, feature
 * map §10 Business/Organizer column).
 *
 * ## The group twin of `GET /me/businesses`, for the same reason
 *
 * `apps/business` gained an organizer console in P51, and its first question is
 * the one `MeBusinessesController` answers for listings: *which* groups, and
 * what may this account do **at each**. `GET /me/roles` flattens scope on
 * purpose, so a Co-Organizer of one group and an Event Host of another would get
 * one undifferentiated permission list — which cannot decide whether *this*
 * group's member queue is reachable.
 *
 * ## One source, unlike businesses
 *
 * `MeBusinessesController` unions `owner_user_id` into the grants because a
 * business ownership transfer moves the column before the grant. A group's
 * transfer runs the other way — `GroupService.transfer` grants the new Primary
 * Organizer **first** and moves `primary_organizer_id` after — and erasure
 * nulls the column rather than moving it. So at every instant the grant is
 * already where the column is going, and it is the whole answer.
 *
 * ## Group-scoped grants with a scope, and nothing else
 *
 * A `scope_id NULL` internal grant means "every scope"; reading that as "every
 * group" would hand a Super Admin every group on the platform as their console.
 * A `deleted` group is left out: it is terminal and nothing in the console can
 * act on it.
 *
 * ## No privilege and no `@Requires()`
 *
 * It is about yourself, like `GET /me/roles`. Every group route re-asks
 * `RbacService.can(userId, permission, groupId)`; this is the console's drawing
 * decision and never an authorisation.
 */

import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  permissionsForGrants,
  roleDefinition,
  type MyGroup,
  type MyGroups,
  type RoleGrant,
} from '@jeiger/contracts';

import { RbacService } from '../config/rbac/rbac.service.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { MyGroupsResponse } from './dto/group-response.dto.js';
import type { GroupRow } from './entities/group.entity.js';
import { GroupStore } from './group.store.js';

@ApiTags('me')
@ApiBearerAuth()
@Controller({ path: 'me', version: '1' })
export class MeGroupsController {
  constructor(
    private readonly rbac: RbacService,
    private readonly store: GroupStore,
  ) {}

  @Get('groups')
  @ApiOperation({
    summary: 'Every group this account holds an organizer role at (GRP-3).',
    description:
      'The organizer console’s source. `permissions` is resolved **at each group**. An account ' +
      'holding no group role answers an empty list.',
  })
  @ApiOkResponse({ type: MyGroupsResponse })
  async mine(@CurrentUser() principal: Principal): Promise<MyGroups> {
    const byGroup = new Map<string, RoleGrant[]>();
    for (const grant of await this.rbac.grantsOf(principal.id)) {
      if (roleDefinition(grant.role)?.scope !== 'group') continue;
      if (grant.scopeId === null) continue;
      const existing = byGroup.get(grant.scopeId);
      if (existing === undefined) byGroup.set(grant.scopeId, [grant]);
      else existing.push(grant);
    }

    if (byGroup.size === 0) return { items: [] };

    const rows = await this.store.findMany([...byGroup.keys()]);
    const items: MyGroup[] = [];
    for (const [id, grants] of byGroup) {
      const row = rows.get(id);
      // A grant outliving its group, or a deleted group, is not a console entry.
      if (row === undefined || row.status === 'deleted') continue;
      items.push(toMyGroup(row, grants));
    }

    items.sort((left, right) => left.name.localeCompare(right.name));
    return { items };
  }
}

export function toMyGroup(row: GroupRow, grants: readonly RoleGrant[]): MyGroup {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    status: row.status,
    visibility: row.visibility,
    memberCount: row.memberCount,
    roles: [...new Set(grants.map((grant) => grant.role))],
    // Derived from the catalogue, as `GET /me/businesses` derives it.
    permissions: [...permissionsForGrants(grants)],
  };
}
