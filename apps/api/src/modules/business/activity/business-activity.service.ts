/**
 * The business activity log — `TASK-033`, feature map §38's audit row read from
 * the business side rather than the operator's.
 *
 * ## One log, two audiences
 *
 * `admin_audit` is append-only by database trigger and already holds everything
 * that happens to a listing: an operator's status change, a verification
 * decision, a submission approval — and, since P13, the business's own team
 * grants, because `POST /businesses/:id/team` records through
 * `RbacService.assign` with the team manager as the actor.
 *
 * `TASK-033` finished that thought rather than starting a second table. The
 * owner-side listing, venue and product writes now record there too (see
 * `BUSINESS_AUDIT_ACTIONS`), and this service is the scoped read. A second
 * append-only table for the same question would mean "who changed this?" has
 * two answers that can disagree, which is the one property an audit log exists
 * to rule out.
 *
 * ## Scoping is the whole job
 *
 * A business may see its own log and nothing else, so this never hands
 * `AuditService` a free query. It assembles the exact `(entity_type,
 * entity_id)` pairs that belong to this listing — the `businesses` row, every
 * product, submission, verification, closure and report hanging off it, and
 * every current role grant at it — and asks for those. `AuditQuery.entityRefs`
 * refuses an empty list by answering nothing rather than by dropping the
 * filter, so a bug here cannot widen into "every row in the table".
 *
 * ## A revoked grant's rows disappear from this view, and that is a limit
 *
 * Role-assignment ids come from `RbacService.assignmentsAt`, which lists
 * *current* grants — `revoke` deletes the row. So the grant and revoke entries
 * for somebody who has since left are in `admin_audit` and are not reachable
 * from here. The alternative is scanning the log for every `role_assignment`
 * row whose payload names this business, which is a sequential scan over the
 * one table nobody may truncate. The Super Admin's own audit console has no
 * such limit. PRD §12 carries it.
 */

import { Injectable } from '@nestjs/common';
import type { AuditPage } from '@jeiger/contracts';

import { AuditService, type AuditEntityRef } from '../../config/audit.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { BUSINESS_ENTITY_TYPES } from '../business.constants.js';
import { BusinessStore } from '../business.store.js';

/** The entity type `RbacService` records a grant under. */
const ROLE_ASSIGNMENT_ENTITY_TYPE = 'role_assignment';

@Injectable()
export class BusinessActivityService {
  constructor(
    private readonly store: BusinessStore,
    private readonly rbac: RbacService,
    private readonly audit: AuditService,
  ) {}

  /**
   * A page of the log for one listing, newest first.
   *
   * The caller has already been through
   * `@RequiresPermission('permission.business.edit', { scopeParam })`, so this
   * takes the id as settled. It does **not** re-check that the listing exists:
   * a listing with no audit rows and a listing that never existed both answer
   * an empty page, and telling them apart here would be a way to probe for
   * business ids.
   */
  async page(
    businessId: string,
    options: { readonly cursor?: string | undefined; readonly limit?: number | undefined } = {},
  ): Promise<AuditPage> {
    const [children, assignments] = await Promise.all([
      this.store.activityEntityIds(businessId),
      this.rbac.assignmentsAt(businessId),
    ]);

    const entityRefs: AuditEntityRef[] = [
      { entityType: BUSINESS_ENTITY_TYPES.business, entityId: businessId },
      ...children.map((child) => ({ entityType: child.entityType, entityId: child.entityId })),
      ...assignments.map((assignment) => ({
        entityType: ROLE_ASSIGNMENT_ENTITY_TYPE,
        entityId: assignment.id,
      })),
    ];

    return this.audit.page({
      entityRefs,
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    });
  }
}
