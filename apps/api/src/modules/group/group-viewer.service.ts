/**
 * "Who is this to the group, and may they see it at all?" — asked once, by
 * every route that serves a group to somebody (`GRP-2`).
 *
 * Four surfaces need the same two answers: the group page, the questions list,
 * the member directory and the media contributor. Each computing them itself
 * would be four opinions about what private means, and the one that drifts is
 * the one that leaks a member list.
 *
 * ## Organizer is checked before membership, and the order matters
 *
 * A Co-Organizer granted the role without ever joining is an ordinary case —
 * §10's roles are `user_roles` grants, not memberships — and asking the cheaper
 * question first would call them an outsider and hide the group they run.
 *
 * `permission.group.edit` is the marker rather than "holds any group role",
 * because it is the permission every role that *runs* a group carries and no
 * role that merely helps at an event does: an Event Host is a member with a
 * job, not an administrator, and should see what a member sees.
 *
 * ## An anonymous caller is always an outsider
 *
 * Short-circuited before any lookup, so no nullable-principal path can arrive
 * at `member` through a bug.
 */

import { Injectable, NotFoundException } from '@nestjs/common';
import { groupVisibilityFor, type GroupViewerRelation } from '@jeiger/contracts';

import { RbacService } from '../config/rbac/rbac.service.js';
import type { Principal } from '../identity/identity.types.js';
import type { GroupRow } from './entities/group.entity.js';
import { GroupStore } from './group.store.js';
import { GroupService } from './listing/group.service.js';

/** The permission that means "this account runs the group". */
export const GROUP_EDIT_PERMISSION = 'permission.group.edit';

export interface VisibleGroup {
  readonly row: GroupRow;
  readonly relation: GroupViewerRelation;
}

@Injectable()
export class GroupViewerService {
  constructor(
    private readonly groups: GroupService,
    private readonly store: GroupStore,
    private readonly rbac: RbacService,
  ) {}

  /**
   * The group at this id or slug, if this viewer may see it, and how they stand
   * to it.
   *
   * Throws a 404 rather than a 403 when they may not: a group that is pending,
   * closed, suspended or deleted must not be distinguishable from an id that
   * was never real, or the route becomes a way to enumerate them.
   */
  async require(principal: Principal | null, idOrSlug: string): Promise<VisibleGroup> {
    const row = await this.groups.findByIdOrSlug(idOrSlug);
    if (row === undefined) throw new NotFoundException('No such group.');

    const relation = await this.relationOf(principal, row.id);
    const { canSee } = groupVisibilityFor(
      { status: row.status, visibility: row.visibility, hidden: row.hiddenSections },
      relation,
    );
    if (!canSee) throw new NotFoundException('No such group.');

    return { row, relation };
  }

  /** How this viewer stands to a group they are already known to be able to see. */
  async relationOf(principal: Principal | null, groupId: string): Promise<GroupViewerRelation> {
    if (principal === null) return 'outsider';
    if (await this.rbac.can(principal.id, GROUP_EDIT_PERMISSION, groupId)) return 'organizer';

    const membership = await this.store.member(groupId, principal.id);
    return membership?.status === 'active' ? 'member' : 'outsider';
  }
}
