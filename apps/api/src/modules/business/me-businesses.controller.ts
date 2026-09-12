/**
 * `GET /api/v1/me/businesses` — the listings the caller works at (`CFG-2`,
 * feature map §7, §38).
 *
 * ## The question nothing could answer
 *
 * `apps/business` opens on a **location switcher**: a chain's staff hold roles
 * at several listings and the dashboard's first job is to say which. Two reads
 * already existed and neither answers it.
 *
 * `GET /me/roles` **flattens scope deliberately** — `permissionsForGrants` has
 * already applied each grant's own scope by the time it returns, because the
 * question it answers is "what may this account do at all". A Manager at three
 * locations and a Billing Only member at a fourth get one undifferentiated
 * permission list out of it, which cannot draw a switcher and cannot decide
 * whether *this* listing's editor is reachable.
 *
 * `BusinessStore.businessesOwnedBy` reads `owner_user_id`, so it knows the
 * owner and none of the other seven business roles.
 *
 * ## Two sources, unioned, and why the second one is not redundant
 *
 * Grants are the primary source. `businesses.owner_user_id` is unioned in
 * because the two can legitimately disagree for a while: a claim sets the
 * column and grants `business.owner` in one transaction, but an ownership
 * transfer moves the column and revokes the outgoing grant afterwards. A
 * dashboard built on grants alone would blink the new owner's listing out of
 * existence in between; one built on the column alone would never show a
 * Manager anything.
 *
 * `isOwner` reports the column and `roles` reports the grants, so a screen can
 * tell the two apart rather than having them silently merged.
 *
 * ## No privilege, because it is about yourself
 *
 * The posture `GET /me/roles` and `GET /me/profile` take. A caller learns their
 * own memberships and nothing about anybody else's — every listing here is one
 * they already hold a grant on. **And no `@Requires()`**: reaching your own
 * dashboard is not a capability a plan sells, and gating it would mean a
 * business whose subscription lapsed could not reach the billing screen that
 * fixes it.
 *
 * Scope is still re-asked on every call that matters:
 * `@RequiresPermission(..., { scopeParam })` runs `RbacService.can(userId,
 * permission, scopeId)` at each business-scoped route. What this returns is the
 * dashboard's *drawing* decision, never an authorisation.
 */

import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  permissionsForGrants,
  roleDefinition,
  type MyBusiness,
  type MyBusinesses,
  type RoleGrant,
} from '@jeiger/contracts';

import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { RbacService } from '../config/rbac/rbac.service.js';
import { BusinessStore } from './business.store.js';
import { MyBusinessesResponse } from './dto/business.dto.js';
import type { BusinessRow } from './entities/business.entity.js';

@ApiTags('me')
@ApiBearerAuth()
@Controller({ path: 'me', version: '1' })
export class MeBusinessesController {
  constructor(
    private readonly rbac: RbacService,
    private readonly store: BusinessStore,
  ) {}

  @Get('businesses')
  @ApiOperation({
    summary: 'Every listing this account holds a business role at (CFG-2).',
    description:
      'The location switcher’s source. `permissions` is resolved **at each listing** rather ' +
      'than flattened the way `GET /me/roles` flattens it, because a dashboard scoped to one ' +
      'business has to know what this account may do *there*. An account holding nothing ' +
      'answers an empty list, which is what the onboarding screen turns into “add or claim a ' +
      'business”.',
  })
  @ApiOkResponse({ type: MyBusinessesResponse })
  async mine(@CurrentUser() principal: Principal): Promise<MyBusinesses> {
    const grants = await this.rbac.grantsOf(principal.id);

    /*
     * Business-scoped grants only, and a `scopeId` is required for one — an
     * internal role has `scope_id NULL` meaning every scope, and reading that
     * as "every business" would hand a Super Admin every listing on the
     * platform as their own dashboard.
     */
    const byBusiness = new Map<string, RoleGrant[]>();
    for (const grant of grants) {
      if (roleDefinition(grant.role)?.scope !== 'business') continue;
      if (grant.scopeId === null) continue;
      const existing = byBusiness.get(grant.scopeId);
      if (existing === undefined) byBusiness.set(grant.scopeId, [grant]);
      else existing.push(grant);
    }

    const owned = await this.store.businessesOwnedBy(principal.id);
    for (const row of owned) {
      if (!byBusiness.has(row.id)) byBusiness.set(row.id, []);
    }

    const ids = [...byBusiness.keys()];
    if (ids.length === 0) return { items: [] };

    const rows = await this.store.findManyWithPins(ids);
    const items: MyBusiness[] = [];

    for (const id of ids) {
      const found = rows.get(id);
      /*
       * A grant whose listing is gone is skipped rather than reported as a
       * stub. `removed` listings are still rows, so this is the narrower case
       * of a grant outliving its subject — and a switcher entry that opens on
       * a 404 is worse than one that is not there.
       */
      if (found === undefined) continue;

      const grantsHere = byBusiness.get(id) ?? [];
      items.push(toMyBusiness(found.row, grantsHere, found.row.ownerUserId === principal.id));
    }

    // By name, because a switcher is read alphabetically. Not by creation
    // order: a chain's branches were added in whatever order somebody got to
    // them, which is an ordering nobody can predict from the list itself.
    items.sort((left, right) => (left.name > right.name ? 1 : left.name < right.name ? -1 : 0));
    return { items };
  }
}

function toMyBusiness(
  row: BusinessRow,
  grants: readonly RoleGrant[],
  isOwner: boolean,
): MyBusiness {
  /*
   * Three fields of the address and not the address: a switcher needs to tell
   * two branches apart, and the street line is the half of an address that
   * makes a `<select>` unreadable.
   */
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    status: row.status,
    locality: row.address?.locality ?? null,
    region: row.address?.region ?? null,
    country: row.address?.country ?? null,
    venueCapable: row.venueCapable,
    claimedAt: row.claimedAt?.toISOString() ?? null,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    licenseVerifiedAt: row.licenseVerifiedAt?.toISOString() ?? null,
    roles: [...new Set(grants.map((grant) => grant.role))],
    /*
     * Derived from the catalogue rather than stored, the same way
     * `GET /me/roles` derives its list — so a permission added to a role
     * definition tomorrow appears here with no migration, and the per-module
     * narrowing feature map §38 asks for is applied because
     * `permissionsForGrants` applies each grant's own `modules`.
     */
    permissions: [...permissionsForGrants(grants)],
    isOwner,
  };
}
