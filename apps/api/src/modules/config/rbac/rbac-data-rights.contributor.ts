/**
 * What the RBAC engine erases and exports for one person (`AUTH-6`, `CFG-2`).
 *
 * `user_roles` holds personal data — which businesses somebody works for, in
 * what job, and which internal roles they held — so it answers for itself
 * through `DataRightsRegistry` rather than being remembered by a service in
 * `modules/identity`. CLAUDE.md is explicit about the failure mode: "a module
 * absent from `api-worker.module.ts` is a module whose rows survive an erasure,
 * silently".
 *
 * **There is no foreign key from `user_roles` to `users`.** `scope_id` is
 * polymorphic and the row is keyed by `user_id` with no constraint, so nothing
 * cascades — this contributor is the *only* thing that removes a person's
 * grants. That is the opposite of `ProfileDataRightsContributor`, whose row
 * would cascade and which deletes explicitly anyway; here the explicit delete is
 * not belt and braces, it is the belt.
 *
 * The cache is invalidated after the delete, so an erasure that raced an
 * in-flight request cannot leave a role live for the cache's remaining TTL.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { UserRole } from './entities/user-role.entity.js';
import { RbacService } from './rbac.service.js';

/** One grant, as it appears in a data export. */
interface ExportedGrant {
  readonly role: string;
  readonly scope: string;
  readonly scopeId: string | null;
  readonly jobTitle: string | null;
  readonly locationIds: string[];
  readonly modules: string[];
  readonly grantedAt: string;
}

@Injectable()
export class RbacDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectRepository(UserRole) private readonly userRoles: Repository<UserRole>,
    private readonly rbac: RbacService,
    private readonly registry: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'rbac',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const result = await this.userRoles.delete({ userId });
    await this.rbac.invalidate(userId);
    return { removed: { user_roles: result.affected ?? 0 } };
  }

  /**
   * Every grant, without the id of whoever made it.
   *
   * `granted_by` names a member of staff, and a subject-access request is not a
   * route to the identity of the administrator who acted — `admin_audit` holds
   * that, and it is read by auditors rather than by the public.
   */
  private async exportFor(userId: string): Promise<ExportedGrant[]> {
    const assignments = await this.rbac.assignmentsFor(userId);
    return assignments.map((assignment) => ({
      role: assignment.role,
      scope: assignment.scope,
      scopeId: assignment.scopeId,
      jobTitle: assignment.jobTitle,
      locationIds: assignment.locationIds,
      modules: assignment.modules,
      grantedAt: assignment.grantedAt,
    }));
  }
}
