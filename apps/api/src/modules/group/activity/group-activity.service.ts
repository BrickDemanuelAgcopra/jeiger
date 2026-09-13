/**
 * §10's "member activity", read from the one log — `GRP-2`, feature map §10
 * (Membership row) and §38 (Super Admin's "activity reporting").
 *
 * ## One log, two audiences — the argument `BusinessActivityService` makes
 *
 * `admin_audit` is append-only by database trigger and already holds everything
 * that happens to a group: the organizer's own edits, every join decision,
 * every ban and reinstatement, every custom title, every role grant at this
 * group (because `RbacService.grant` records with the granting organizer as the
 * actor), and every administrator's decision on top. `TASK-033` finished that
 * thought for businesses rather than starting a second table, and the reason
 * applies unchanged here: **a second append-only table for the same question
 * would mean "who changed this?" has two answers that can disagree**, which is
 * the one property an audit log exists to rule out.
 *
 * So this is not a log. It is the *scoped read* of the log.
 *
 * ## Scoping is the whole job
 *
 * A group may see its own trail and nothing else, so this never hands
 * `AuditService` a free query. It assembles the exact `(entity_type, entity_id)`
 * pairs that belong to this group — the `groups` row, every membership row on
 * it, and every current role grant at it — and asks for those.
 * `AuditQuery.entityRefs` refuses an empty list by answering nothing rather
 * than by dropping the filter, so a bug here cannot widen into "every row in
 * the table".
 *
 * ## Two limits, and both are stated rather than discovered
 *
 * **A revoked grant's rows disappear from this view.** Role-assignment ids come
 * from `RbacService.assignmentsAt`, which lists *current* grants — `revoke`
 * deletes the row — so the grant and revoke entries for an organizer who has
 * since stepped down are in `admin_audit` and are not reachable from here. The
 * alternative is scanning the log for every `role_assignment` row whose payload
 * names this group, which is a sequential scan over the one table nobody may
 * truncate. Identical to the limit `BusinessActivityService` records, and the
 * Super Admin's own audit console has neither.
 *
 * **An erased member's rows are still here.** `admin_audit` is append-only and
 * an erasure may not rewrite it, so a decision made about somebody who has
 * since deleted their account remains — naming an id that no longer resolves.
 * That is the deliberate design of the audit trail rather than a leak: the row
 * carries a uuid and a verb, never an address or a name.
 *
 * ## Why the read is `permission.group.analytics`
 *
 * It is §10's own non-mutating group permission ("View group statistics"), held
 * by every organizer role down to Assistant. Gating it on
 * `permission.membership.manage` would hide the trail from a Co-Organizer
 * trying to find out who removed somebody, which is the question it exists to
 * answer.
 */

import { Injectable } from '@nestjs/common';
import type { AuditPage } from '@jeiger/contracts';

import { AuditService, type AuditEntityRef } from '../../config/audit.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { GROUP_ENTITY_TYPES } from '../group.constants.js';
import { GroupStore } from '../group.store.js';

/** The entity type `RbacService` records a grant under. */
const ROLE_ASSIGNMENT_ENTITY_TYPE = 'role_assignment';

/** How many memberships are folded into one page's filter. */
const MEMBER_REF_LIMIT = 1_000;

@Injectable()
export class GroupActivityService {
  constructor(
    private readonly store: GroupStore,
    private readonly rbac: RbacService,
    private readonly audit: AuditService,
  ) {}

  /**
   * A page of the trail for one group, newest first.
   *
   * The caller has already been through
   * `@RequiresPermission('permission.group.analytics', { scopeParam })`, so this
   * takes the id as settled. It does **not** re-check that the group exists: a
   * group with no audit rows and a group that never existed both answer an
   * empty page, and telling them apart here would be a way to probe for group
   * ids.
   */
  async page(
    groupId: string,
    options: { readonly cursor?: string | undefined; readonly limit?: number | undefined } = {},
  ): Promise<AuditPage> {
    const [members, assignments] = await Promise.all([
      this.store.members({ groupId, limit: MEMBER_REF_LIMIT, offset: 0 }),
      this.rbac.assignmentsAt(groupId),
    ]);

    const entityRefs: AuditEntityRef[] = [
      { entityType: GROUP_ENTITY_TYPES.group, entityId: groupId },
      ...members.items.map((member) => ({
        entityType: GROUP_ENTITY_TYPES.member,
        entityId: member.id,
      })),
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
