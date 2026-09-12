/**
 * `GET /api/v1/me/roles` — what the caller holds (`CFG-2`, feature map §38).
 *
 * ## The one question no route could answer
 *
 * `Principal.roles` is assembled per request by `JwtAuthGuard` from
 * `RbacService`, deliberately **not** stamped into the access token: a revoked
 * role has to take effect on the next request rather than when a token happens
 * to lapse. It is also not on `AuthenticatedUser`, the login response's user
 * object — so until P31 nothing on the wire could tell a client whether it was
 * staff.
 *
 * An admin console needs that before it renders anything, and probing an admin
 * route for a 403 answers a narrower question badly: it says whether you may do
 * *one* thing, not which of sixty permissions you hold.
 *
 * ## No privilege, because it is about yourself
 *
 * Not `@AdminOnly()`, and no `@RequiresPermission`. The same posture
 * `GET /me/profile` and `GET /me/mfa` take: a caller learns their own grants and
 * nothing about anybody else's. `GET /admin/users/:id/roles` reads somebody
 * else's and is gated at `permission.role.read`.
 *
 * A consumer who has never held a role gets `{ roles: [], permissions: [],
 * internal: false }`, which is the honest answer and the one the console turns
 * into "you are not staff".
 *
 * ## `permissions` is derived, never stored
 *
 * `permissionsForGrants` walks the catalogue, so a permission added to a role
 * definition tomorrow appears here with no migration — and the Read-only
 * Auditor, which `rbac.ts` derives as every non-mutating internal permission,
 * is correct by construction. A console asks "do I hold
 * `permission.config.edit`?" and renders an editor or a value; it never
 * branches on a role name, which is the same rule CLAUDE.md applies to plans.
 *
 * **Scope is flattened deliberately.** `permissionsForGrants` already applies
 * each grant's own scope when deciding what it confers, and the answer here is
 * "what may this person do at all". *Where* is a question the API re-asks on
 * every call — `RbacService.can(userId, permission, scopeId)` — because a
 * console's opinion about scope is not an authorisation.
 */

import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { hasInternalRole, permissionsForGrants, type MyRoles } from '@jeiger/contracts';

import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { MyRolesResponse } from './dto/rbac.dto.js';
import { RbacService } from './rbac.service.js';

@ApiTags('me')
@ApiBearerAuth()
@Controller({ path: 'me', version: '1' })
export class MeRolesController {
  constructor(private readonly rbac: RbacService) {}

  @Get('roles')
  @ApiOperation({
    summary: 'The roles and permissions this account holds (CFG-2).',
    description:
      'About yourself, so it needs no privilege — the posture `GET /me/profile` takes. An account ' +
      'holding no role answers empty, which is what a console turns into "you are not staff". ' +
      '`permissions` is derived from the role catalogue rather than stored, so a console renders ' +
      'a control by asking for a permission and never by naming a role. `impersonatedBy` is here ' +
      'because an impersonated session reaches no gated route, and a client that did not know ' +
      'would draw controls that always refuse.',
  })
  @ApiOkResponse({ type: MyRolesResponse })
  async mine(@CurrentUser() principal: Principal): Promise<MyRoles> {
    /*
     * The grants rather than `principal.roles`, because a grant carries its
     * scope and `permissionsForGrants` needs it: a business-scoped role confers
     * its permissions at that business, and the platform-wide list is what
     * falls out of applying each grant's own scope.
     *
     * This is the same cached read the guard already made for this request —
     * `RbacService` answers from Redis for the overwhelming majority of
     * accounts, which hold nothing.
     */
    const grants = await this.rbac.grantsOf(principal.id);
    const roles = grants.map((grant) => grant.role);

    return {
      userId: principal.id,
      roles: [...new Set(roles)],
      permissions: [...permissionsForGrants(grants)],
      internal: hasInternalRole(roles),
      impersonatedBy: principal.impersonatedBy,
    };
  }
}
