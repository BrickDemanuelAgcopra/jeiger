/**
 * An enterprise organization's own life (P101a · `ADS-3`; feature map §27 row 1;
 * ADR-141): founding, the profile, closing, an administrator's decision, its
 * locations, its location groups and its team.
 *
 * **Founding** is `@Requires('enterprise.organizations')` at the route (flag
 * `enterprise_organizations`, seeded off). The organization starts `active`
 * (q955) and the founder is granted `business.owner` **at the organization**
 * after the commit — `RbacService.grant` opens its own transaction.
 *
 * **Permissions are §38's business ladder at a new scope.** A grant whose
 * `scope_id` is the organization reaches every active location, and one at a
 * location group reaches that group's locations, through
 * `RbacScopeParentRegistry` (`OrganizationScopeParents`). So suspending or
 * closing an organization, removing a location or taking it out of a group
 * changes what the team may do on the next request, with no grant touched.
 *
 * **A listing joins with both owners' consent** (q956): the caller must hold
 * `permission.team.manage` at the organization (the route) **and** at the
 * listing (asked here). Joining hands the organization's team every verb their
 * role carries at the listing, so nobody who could not already give the
 * listing's team away may say yes for it.
 *
 * **Every write locks the organization row first** and records `admin_audit`
 * inside its transaction (the network posture).
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  BUSINESS_MODULES,
  ORGANIZATION_DECISION_SOURCES,
  ORGANIZATION_DECISION_TARGETS,
  canTransitionOrganization,
  permissionsForGrants,
  roleDefinition,
  type AdminOrganizationList,
  type AdminOrganizationListItem,
  type BusinessModule,
  type BusinessOrganization,
  type MyOrganization,
  type MyOrganizations,
  type Organization,
  type OrganizationCreateInput,
  type OrganizationDecision,
  type OrganizationLocation,
  type OrganizationLocationAddInput,
  type OrganizationLocationGroup,
  type OrganizationLocationGroupList,
  type OrganizationLocationList,
  type OrganizationStatus,
  type OrganizationTeam,
  type OrganizationTeamGrant,
  type OrganizationTeamGrantInput,
  type OrganizationUpdateInput,
  type RoleAssignment,
} from '@jeiger/contracts';
import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { RoleGrantRejectedError } from '../../config/rbac/rbac.types.js';
import { BusinessStore } from '../business.store.js';
import {
  ORGANIZATION_AUDIT_ACTIONS,
  ORGANIZATION_ENTITY_TYPES,
  ORGANIZATION_OWNER_ROLE,
  ORGANIZATION_TEAM,
} from './organization.constants.js';
import type { OrganizationLocationRow, OrganizationRow } from './organization.entity.js';
import { OrganizationRejectedError } from './organization.errors.js';
import { OrganizationStore } from './organization.store.js';

/** PostgreSQL's `unique_violation` — two writers racing for one partial unique index. */
const UNIQUE_VIOLATION = '23505';

/** What one account holds at one organization. */
export interface OrganizationRelation {
  /** Business-ladder roles granted at the organization itself. */
  readonly roles: readonly string[];
  /** Location groups of this organization the account holds a grant at. */
  readonly groupIds: readonly string[];
}

@Injectable()
export class OrganizationService {
  private readonly logger = new Logger(OrganizationService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: OrganizationStore,
    private readonly businesses: BusinessStore,
    private readonly audit: AuditService,
    private readonly rbac: RbacService,
  ) {}

  /* ------------------------------------------------------------ founding */

  async create(input: OrganizationCreateInput, actorId: string): Promise<Organization> {
    const created = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.insert(
        {
          name: input.name,
          description: input.description ?? null,
          ownerUserId: actorId,
          createdBy: actorId,
        },
        manager,
      );
      await this.record(manager, actorId, ORGANIZATION_AUDIT_ACTIONS.create, row.id, null, {
        name: row.name,
      });
      return row;
    });

    // After the commit: `grant` runs its own transaction and clears the cache
    // once it has committed (the `grantPrimaryOrganizer` reason).
    await this.rbac.grant(
      { userId: actorId, role: ORGANIZATION_OWNER_ROLE, scopeId: created.id },
      actorId,
    );
    return this.toOrganization(created, 0);
  }

  /* -------------------------------------------------------------- reads */

  /** What `userId` holds at this organization — the read gate every member route asks. */
  async relationOf(userId: string, organizationId: string): Promise<OrganizationRelation> {
    const grants = await this.rbac.grantsOf(userId);
    const scopes = grants
      .filter((grant) => roleDefinition(grant.role)?.scope === 'business' && grant.scopeId !== null)
      .map((grant) => grant.scopeId as string);
    const owners = await this.store.organizationsOfScopes(scopes);
    const groupIds = owners
      .filter((owner) => owner.organizationId === organizationId && owner.groupId !== null)
      .map((owner) => owner.groupId as string);
    const roles = grants
      .filter(
        (grant) =>
          grant.scopeId === organizationId && roleDefinition(grant.role)?.scope === 'business',
      )
      .map((grant) => grant.role);
    return { roles, groupIds };
  }

  async read(organizationId: string, userId: string): Promise<Organization> {
    const row = await this.visibleTo(organizationId, userId);
    const counts = await this.store.activeLocationCounts([row.id]);
    return this.toOrganization(row, counts.get(row.id) ?? 0);
  }

  async mine(userId: string): Promise<MyOrganizations> {
    const grants = await this.rbac.grantsOf(userId);
    const businessGrants = grants.filter(
      (grant) => roleDefinition(grant.role)?.scope === 'business' && grant.scopeId !== null,
    );
    const owners = await this.store.organizationsOfScopes(
      businessGrants.map((grant) => grant.scopeId as string),
    );
    const ids = [...new Set(owners.map((owner) => owner.organizationId))];
    const rows = await this.store.findMany(ids);
    const counts = await this.store.activeLocationCounts(ids);
    const items: MyOrganization[] = rows
      .filter((row) => row.status !== 'closed')
      .map((row) => ({
        organization: this.toOrganization(row, counts.get(row.id) ?? 0),
        roles: businessGrants
          .filter((grant) => grant.scopeId === row.id)
          .map((grant) => grant.role),
        // P101e · what the grants at the organization confer there, modules narrowed.
        permissions: [
          ...permissionsForGrants(businessGrants.filter((grant) => grant.scopeId === row.id)),
        ].toSorted(),
        locationGroupIds: owners
          .filter((owner) => owner.organizationId === row.id && owner.groupId !== null)
          .map((owner) => owner.groupId as string),
      }));
    return { items };
  }

  /* ------------------------------------------------------------ profile */

  async update(
    organizationId: string,
    input: OrganizationUpdateInput,
    actorId: string,
  ): Promise<Organization> {
    const updated = await this.dataSource.transaction(async (manager) => {
      const row = await this.lockOpen(organizationId, manager);
      const patch: Partial<OrganizationRow> = {};
      if (input.name !== undefined) patch.name = input.name;
      if (input.description !== undefined) patch.description = input.description;
      const saved = await this.store.update(organizationId, patch, manager);
      await this.record(
        manager,
        actorId,
        ORGANIZATION_AUDIT_ACTIONS.update,
        organizationId,
        { name: row.name, description: row.description },
        { name: saved.name, description: saved.description },
      );
      return saved;
    });
    const counts = await this.store.activeLocationCounts([organizationId]);
    return this.toOrganization(updated, counts.get(organizationId) ?? 0);
  }

  /** Its owners end it: every location is let go, and every grant then reaches nothing. */
  async close(organizationId: string, actorId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const row = await this.lockFound(organizationId, manager);
      this.assertTransition(row.status, 'closed');
      const released = await this.store.endAllLocations(organizationId, manager);
      await this.store.update(organizationId, { status: 'closed' }, manager);
      await this.record(
        manager,
        actorId,
        ORGANIZATION_AUDIT_ACTIONS.close,
        organizationId,
        { status: row.status },
        { status: 'closed', locationsReleased: released },
      );
    });
  }

  /* ------------------------------------------------------------- admin */

  async decide(
    organizationId: string,
    decision: OrganizationDecision,
    note: string | undefined,
    actorId: string,
  ): Promise<AdminOrganizationListItem> {
    const saved = await this.dataSource.transaction(async (manager) => {
      const row = await this.lockFound(organizationId, manager);
      if (row.status !== ORGANIZATION_DECISION_SOURCES[decision]) {
        throw new OrganizationRejectedError(
          'illegal_transition',
          `An organization that is ${row.status} cannot be ${decision === 'suspend' ? 'suspended' : 'reinstated'}.`,
        );
      }
      const target = ORGANIZATION_DECISION_TARGETS[decision];
      const updated = await this.store.update(
        organizationId,
        {
          status: target,
          decidedBy: actorId,
          decidedAt: new Date(),
          decisionNote: note ?? null,
        },
        manager,
      );
      await this.record(
        manager,
        actorId,
        ORGANIZATION_AUDIT_ACTIONS.decide,
        organizationId,
        { status: row.status },
        { status: target, decision, note: note ?? null },
      );
      return updated;
    });
    const counts = await this.store.activeLocationCounts([organizationId]);
    return this.toAdminItem(saved, counts.get(organizationId) ?? 0);
  }

  async adminList(
    status: OrganizationStatus | undefined,
    cursor: string | undefined,
    limit: number,
  ): Promise<AdminOrganizationList> {
    const page = await this.store.list(status, decodeCursor(cursor), limit);
    const counts = await this.store.activeLocationCounts(page.rows.map((row) => row.id));
    return {
      items: page.rows.map((row) => this.toAdminItem(row, counts.get(row.id) ?? 0)),
      nextCursor: page.nextCursor,
    };
  }

  async adminRead(organizationId: string): Promise<AdminOrganizationListItem> {
    const row = await this.store.findById(organizationId);
    if (row === undefined)
      throw new OrganizationRejectedError('not_found', 'No such organization.');
    const counts = await this.store.activeLocationCounts([organizationId]);
    return this.toAdminItem(row, counts.get(organizationId) ?? 0);
  }

  /**
   * P101f · §40 Enterprise & Networks ▸ Locations: every location an
   * organization ever had, for an administrator who holds no grant there.
   */
  async adminLocations(organizationId: string): Promise<OrganizationLocationList> {
    if ((await this.store.findById(organizationId)) === undefined) {
      throw new OrganizationRejectedError('not_found', 'No such organization.');
    }
    const rows = await this.store.locationsOf(organizationId, false);
    return { items: await this.toLocations(organizationId, rows) };
  }

  /* --------------------------------------------------------- locations */

  async locations(organizationId: string, userId: string): Promise<OrganizationLocationList> {
    await this.visibleTo(organizationId, userId);
    const rows = await this.store.locationsOf(organizationId, false);
    return { items: await this.toLocations(organizationId, rows) };
  }

  async addLocation(
    organizationId: string,
    input: OrganizationLocationAddInput,
    actorId: string,
  ): Promise<OrganizationLocation> {
    // Asked before any lock (P60): the listing's own team must consent (q956).
    if (!(await this.rbac.can(actorId, ORGANIZATION_TEAM, input.businessId))) {
      throw new OrganizationRejectedError(
        'not_business_team',
        'Only somebody who manages this listing’s team may add it to an organization.',
      );
    }
    const business = await this.businesses.findById(input.businessId);
    if (business === undefined || business.status === 'removed') {
      throw new OrganizationRejectedError('not_found', 'No such business.');
    }

    let row: OrganizationLocationRow;
    try {
      row = await this.dataSource.transaction(async (manager) => {
        await this.lockActive(organizationId, manager);
        const existing = await this.store.activeLocationOf(input.businessId, manager);
        if (existing !== undefined) {
          throw existing.organizationId === organizationId
            ? new OrganizationRejectedError(
                'already_location',
                'That listing is already a location here.',
              )
            : new OrganizationRejectedError(
                'in_other_organization',
                'That listing is a location of another organization; it must leave first.',
              );
        }
        const storeCode = input.storeCode ?? null;
        if (
          storeCode !== null &&
          (await this.store.storeCodeTaken(organizationId, storeCode, null, manager))
        ) {
          throw new OrganizationRejectedError(
            'store_code_taken',
            `Store code "${storeCode}" is taken.`,
          );
        }
        const inserted = await this.store.insertLocation(
          { organizationId, businessId: input.businessId, storeCode, addedBy: actorId },
          manager,
        );
        await this.recordLocation(
          manager,
          actorId,
          ORGANIZATION_AUDIT_ACTIONS.locationAdd,
          inserted,
          null,
          {
            organizationId,
            businessId: input.businessId,
            storeCode,
          },
        );
        return inserted;
      });
    } catch (error) {
      throw this.uniqueAsConflict(error);
    }
    const [view] = await this.toLocations(organizationId, [row]);
    return view as OrganizationLocation;
  }

  async updateLocation(
    organizationId: string,
    locationId: string,
    storeCode: string | null,
    actorId: string,
  ): Promise<OrganizationLocation> {
    let row: OrganizationLocationRow;
    try {
      row = await this.dataSource.transaction(async (manager) => {
        await this.lockOpen(organizationId, manager);
        const location = await this.activeLocationIn(organizationId, locationId, manager);
        if (
          storeCode !== null &&
          (await this.store.storeCodeTaken(organizationId, storeCode, locationId, manager))
        ) {
          throw new OrganizationRejectedError(
            'store_code_taken',
            `Store code "${storeCode}" is taken.`,
          );
        }
        await this.store.setStoreCode(locationId, storeCode, manager);
        await this.recordLocation(
          manager,
          actorId,
          ORGANIZATION_AUDIT_ACTIONS.locationUpdate,
          location,
          { storeCode: location.storeCode },
          { storeCode },
        );
        return { ...location, storeCode };
      });
    } catch (error) {
      throw this.uniqueAsConflict(error);
    }
    const [view] = await this.toLocations(organizationId, [row]);
    return view as OrganizationLocation;
  }

  /** The organization lets a location go. */
  async removeLocation(organizationId: string, locationId: string, actorId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await this.lockFound(organizationId, manager);
      const location = await this.activeLocationIn(organizationId, locationId, manager);
      await this.endLocation(location, 'removed', actorId, manager);
    });
  }

  /** The listing takes itself out (`permission.team.manage` at the listing, the route). */
  async leave(businessId: string, actorId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const current = await this.store.activeLocationOf(businessId, manager);
      if (current === undefined) {
        throw new OrganizationRejectedError(
          'not_a_location',
          'This listing is in no organization.',
        );
      }
      await this.lockFound(current.organizationId, manager);
      const location = await this.activeLocationIn(current.organizationId, current.id, manager);
      await this.endLocation(location, 'left', actorId, manager);
    });
  }

  async organizationOf(businessId: string): Promise<BusinessOrganization> {
    const location = await this.store.activeLocationOf(businessId);
    const organization =
      location === undefined ? undefined : await this.store.findById(location.organizationId);
    if (location === undefined || organization === undefined) {
      throw new OrganizationRejectedError('not_found', 'This listing is in no organization.');
    }
    return {
      organizationId: organization.id,
      name: organization.name,
      status: organization.status,
      locationId: location.id,
      storeCode: location.storeCode,
      joinedAt: location.joinedAt.toISOString(),
    };
  }

  /* --------------------------------------------------- location groups */

  async groups(organizationId: string, userId: string): Promise<OrganizationLocationGroupList> {
    await this.visibleTo(organizationId, userId);
    const rows = await this.store.groupsOf(organizationId);
    const members = await this.store.activeMembersOfGroups(rows.map((row) => row.id));
    return {
      items: rows.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        name: row.name,
        businessIds: members.get(row.id) ?? [],
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  async createGroup(
    organizationId: string,
    name: string,
    actorId: string,
  ): Promise<OrganizationLocationGroup> {
    const row = await this.dataSource.transaction(async (manager) => {
      await this.lockOpen(organizationId, manager);
      const inserted = await this.store.insertGroup(organizationId, name, manager);
      await this.recordGroup(
        manager,
        actorId,
        ORGANIZATION_AUDIT_ACTIONS.groupWrite,
        inserted.id,
        null,
        {
          organizationId,
          name,
        },
      );
      return inserted;
    });
    return {
      id: row.id,
      organizationId,
      name: row.name,
      businessIds: [],
      createdAt: row.createdAt.toISOString(),
    };
  }

  async renameGroup(
    organizationId: string,
    groupId: string,
    name: string,
    actorId: string,
  ): Promise<OrganizationLocationGroup> {
    await this.dataSource.transaction(async (manager) => {
      await this.lockOpen(organizationId, manager);
      const group = await this.groupIn(organizationId, groupId, manager);
      await this.store.renameGroup(groupId, name, manager);
      await this.recordGroup(
        manager,
        actorId,
        ORGANIZATION_AUDIT_ACTIONS.groupWrite,
        groupId,
        { name: group.name },
        { name },
      );
    });
    return this.oneGroup(organizationId, groupId);
  }

  /** Each member must be an active location of this organization (q957's rows, not a guess). */
  async setGroupMembers(
    organizationId: string,
    groupId: string,
    businessIds: readonly string[],
    actorId: string,
  ): Promise<OrganizationLocationGroup> {
    await this.dataSource.transaction(async (manager) => {
      await this.lockOpen(organizationId, manager);
      await this.groupIn(organizationId, groupId, manager);
      const active = new Set(
        (await this.store.locationsOf(organizationId, true, manager)).map((row) => row.businessId),
      );
      const strangers = businessIds.filter((id) => !active.has(id));
      if (strangers.length > 0) {
        throw new OrganizationRejectedError(
          'not_a_location',
          'Every member must be a location of this organization.',
          {
            businessIds: strangers,
          },
        );
      }
      await this.store.replaceGroupMembers(groupId, businessIds, manager);
      await this.recordGroup(
        manager,
        actorId,
        ORGANIZATION_AUDIT_ACTIONS.groupWrite,
        groupId,
        null,
        {
          businessIds: [...new Set(businessIds)],
        },
      );
    });
    return this.oneGroup(organizationId, groupId);
  }

  /** Deleting a group revokes the grants made at it, so no row outlives its scope. */
  async deleteGroup(organizationId: string, groupId: string, actorId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await this.lockFound(organizationId, manager);
      const group = await this.groupIn(organizationId, groupId, manager);
      await this.store.deleteGroup(groupId, manager);
      await this.recordGroup(
        manager,
        actorId,
        ORGANIZATION_AUDIT_ACTIONS.groupDelete,
        groupId,
        { name: group.name },
        null,
      );
    });
    for (const assignment of await this.rbac.assignmentsAt(groupId)) {
      // oxlint-disable-next-line no-await-in-loop -- each revoke is its own audited transaction.
      await this.rbac.revoke(assignment.id, actorId, groupId);
    }
  }

  /* -------------------------------------------------------------- team */

  async team(organizationId: string): Promise<OrganizationTeam> {
    await this.foundOrThrow(organizationId);
    const groups = await this.store.groupsOf(organizationId);
    const assignments = [
      ...(await this.rbac.assignmentsAt(organizationId)),
      ...(await Promise.all(groups.map(async (group) => this.rbac.assignmentsAt(group.id)))).flat(),
    ];
    return { items: assignments.map((assignment) => toTeamGrant(assignment, organizationId)) };
  }

  async grant(
    organizationId: string,
    input: OrganizationTeamGrantInput,
    actorId: string,
  ): Promise<OrganizationTeamGrant> {
    if (roleDefinition(input.role)?.scope !== 'business') {
      throw new OrganizationRejectedError(
        'role_refused',
        'Only a business role may be granted here.',
      );
    }
    // Held across `grant` (its own connection commits while this one waits),
    // so a close or a group deletion cannot interleave with the grant.
    const assignment = await this.dataSource.transaction(async (manager) => {
      await this.lockActive(organizationId, manager);
      if (input.locationGroupId !== undefined) {
        await this.groupIn(organizationId, input.locationGroupId, manager);
      }
      try {
        return await this.rbac.grant(
          {
            userId: input.userId,
            role: input.role,
            scopeId: input.locationGroupId ?? organizationId,
            modules: input.modules ?? [],
          },
          actorId,
        );
      } catch (error) {
        if (error instanceof RoleGrantRejectedError) {
          throw new OrganizationRejectedError('role_refused', error.message, {
            cause: error.reason,
          });
        }
        throw error;
      }
    });
    return toTeamGrant(assignment, organizationId);
  }

  /** The last Owner at the organization cannot be removed: nobody else could ever run it again. */
  async revoke(organizationId: string, assignmentId: string, actorId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await this.lockFound(organizationId, manager);
      const team = await this.team(organizationId);
      const target = team.items.find((item) => item.id === assignmentId);
      if (target === undefined)
        throw new OrganizationRejectedError('not_found', 'No such grant here.');
      const owners = team.items.filter(
        (item) => item.locationGroupId === null && item.role === ORGANIZATION_OWNER_ROLE,
      );
      if (
        target.locationGroupId === null &&
        target.role === ORGANIZATION_OWNER_ROLE &&
        owners.length <= 1
      ) {
        throw new OrganizationRejectedError(
          'last_owner',
          'An organization keeps at least one Owner.',
        );
      }
      await this.rbac.revoke(assignmentId, actorId, target.locationGroupId ?? organizationId);
    });
  }

  /* ----------------------------------------------------------- helpers */

  /** The row when `userId` holds anything at it; otherwise the same 404 as none. */
  async visibleTo(organizationId: string, userId: string): Promise<OrganizationRow> {
    const row = await this.store.findById(organizationId);
    if (row === undefined)
      throw new OrganizationRejectedError('not_found', 'No such organization.');
    const relation = await this.relationOf(userId, organizationId);
    if (relation.roles.length === 0 && relation.groupIds.length === 0) {
      throw new OrganizationRejectedError('not_found', 'No such organization.');
    }
    return row;
  }

  private async foundOrThrow(organizationId: string): Promise<OrganizationRow> {
    const row = await this.store.findById(organizationId);
    if (row === undefined)
      throw new OrganizationRejectedError('not_found', 'No such organization.');
    return row;
  }

  private async lockFound(
    organizationId: string,
    manager: EntityManager,
  ): Promise<OrganizationRow> {
    const row = await this.store.lock(organizationId, manager);
    if (row === undefined)
      throw new OrganizationRejectedError('not_found', 'No such organization.');
    return row;
  }

  /** Not closed — a suspended organization's owners may still tidy it. */
  private async lockOpen(organizationId: string, manager: EntityManager): Promise<OrganizationRow> {
    const row = await this.lockFound(organizationId, manager);
    if (row.status === 'closed') {
      throw new OrganizationRejectedError('not_active', 'This organization is closed.');
    }
    return row;
  }

  /** Active — what adding a location or a grant needs, since either extends its reach. */
  private async lockActive(
    organizationId: string,
    manager: EntityManager,
  ): Promise<OrganizationRow> {
    const row = await this.lockFound(organizationId, manager);
    if (row.status !== 'active') {
      throw new OrganizationRejectedError('not_active', `This organization is ${row.status}.`);
    }
    return row;
  }

  private assertTransition(from: OrganizationStatus, to: OrganizationStatus): void {
    if (!canTransitionOrganization(from, to)) {
      throw new OrganizationRejectedError(
        'illegal_transition',
        `An organization that is ${from} cannot become ${to}.`,
      );
    }
  }

  private async activeLocationIn(
    organizationId: string,
    locationId: string,
    manager: EntityManager,
  ): Promise<OrganizationLocationRow> {
    const location = await this.store.location(locationId, manager);
    if (location?.organizationId !== organizationId || location.status !== 'active') {
      throw new OrganizationRejectedError('not_found', 'No such location here.');
    }
    return location;
  }

  private async groupIn(organizationId: string, groupId: string, manager: EntityManager) {
    const group = await this.store.group(groupId, manager);
    if (group?.organizationId !== organizationId) {
      throw new OrganizationRejectedError('not_found', 'No such location group here.');
    }
    return group;
  }

  private async oneGroup(
    organizationId: string,
    groupId: string,
  ): Promise<OrganizationLocationGroup> {
    const group = await this.store.group(groupId);
    if (group === undefined)
      throw new OrganizationRejectedError('not_found', 'No such location group here.');
    const members = await this.store.activeMembersOfGroups([groupId]);
    return {
      id: group.id,
      organizationId,
      name: group.name,
      businessIds: members.get(groupId) ?? [],
      createdAt: group.createdAt.toISOString(),
    };
  }

  /** Ends a location and drops it from this organization's groups, so a later return starts clean. */
  private async endLocation(
    location: OrganizationLocationRow,
    status: 'removed' | 'left',
    actorId: string,
    manager: EntityManager,
  ): Promise<void> {
    if (!(await this.store.endLocation(location.id, status, manager))) {
      throw new OrganizationRejectedError('not_found', 'No such location here.');
    }
    await this.store.dropFromGroups(location.organizationId, location.businessId, manager);
    await this.recordLocation(
      manager,
      actorId,
      ORGANIZATION_AUDIT_ACTIONS.locationEnd,
      location,
      { status: 'active' },
      { status },
    );
  }

  private async toLocations(
    organizationId: string,
    rows: readonly OrganizationLocationRow[],
  ): Promise<OrganizationLocation[]> {
    const ids = rows.map((row) => row.businessId);
    const listings = await this.businesses.findManyWithPins(ids);
    const groups = await this.store.groupIdsOfBusinesses(organizationId, ids);
    return rows.map((row) => ({
      id: row.id,
      businessId: row.businessId,
      businessName: listings.get(row.businessId)?.row.name ?? null,
      storeCode: row.storeCode,
      status: row.status,
      locationGroupIds: row.status === 'active' ? (groups.get(row.businessId) ?? []) : [],
      joinedAt: row.joinedAt.toISOString(),
      endedAt: row.endedAt?.toISOString() ?? null,
    }));
  }

  private toOrganization(row: OrganizationRow, locationCount: number): Organization {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      status: row.status,
      locationCount,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toAdminItem(row: OrganizationRow, locationCount: number): AdminOrganizationListItem {
    return {
      ...this.toOrganization(row, locationCount),
      ownerUserId: row.ownerUserId,
      decisionNote: row.decisionNote,
    };
  }

  private uniqueAsConflict(error: unknown): unknown {
    if (
      error instanceof QueryFailedError &&
      (error.driverError as { code?: string } | undefined)?.code === UNIQUE_VIOLATION
    ) {
      const constraint = (error.driverError as { constraint?: string }).constraint ?? '';
      return constraint.includes('store_code')
        ? new OrganizationRejectedError('store_code_taken', 'That store code is taken.')
        : new OrganizationRejectedError(
            'in_other_organization',
            'That listing is a location of another organization; it must leave first.',
          );
    }
    return error;
  }

  private async record(
    manager: EntityManager,
    actorId: string | null,
    action: string,
    entityId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: ORGANIZATION_ENTITY_TYPES.organization,
        entityId,
        before,
        after,
      },
      manager,
    );
  }

  private async recordLocation(
    manager: EntityManager,
    actorId: string,
    action: string,
    location: OrganizationLocationRow,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: ORGANIZATION_ENTITY_TYPES.location,
        entityId: location.id,
        before,
        after,
      },
      manager,
    );
  }

  private async recordGroup(
    manager: EntityManager,
    actorId: string,
    action: string,
    groupId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: ORGANIZATION_ENTITY_TYPES.group,
        entityId: groupId,
        before,
        after,
      },
      manager,
    );
  }
}

function toTeamGrant(assignment: RoleAssignment, organizationId: string): OrganizationTeamGrant {
  return {
    id: assignment.id,
    userId: assignment.userId,
    role: assignment.role,
    locationGroupId: assignment.scopeId === organizationId ? null : assignment.scopeId,
    modules: assignment.modules.filter(isBusinessModule),
    grantedAt: assignment.grantedAt,
  };
}

function isBusinessModule(value: string): value is BusinessModule {
  return (BUSINESS_MODULES as readonly string[]).includes(value);
}

function decodeCursor(cursor: string | undefined): { createdAt: Date; id: string } | null {
  if (cursor === undefined) return null;
  const [instant, id] = cursor.split('|');
  const createdAt = new Date(instant ?? '');
  if (id === undefined || Number.isNaN(createdAt.getTime())) {
    throw new OrganizationRejectedError('invalid', 'That cursor is not one this list issued.');
  }
  return { createdAt, id };
}
