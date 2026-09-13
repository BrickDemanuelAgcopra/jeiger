/**
 * Who may manage, and who may see, a group's cover and its albums (`MED-1`,
 * `GRP-1`, `GRP-2`; feature map §10, §17).
 *
 * `MEDIA_OWNER_TYPES` has carried a `group` entry since P17 with nobody
 * claiming it, which the registry answers as a 403 on every upload — the safe
 * failure it was designed for. P42 claims it.
 *
 * The two halves are different questions and get different answers, exactly as
 * `BusinessMediaOwnerContributor` and `ProfileMediaOwnerContributor` record.
 *
 * **`canManage` is `permission.group.edit` at this group's scope.** Not "is
 * this the primary organizer": §10 gives Co-Organizers the group's content, and
 * an assistant uploading the album from last Saturday's walk is the ordinary
 * case. Asking `RbacService.can(userId, permission, groupId)` is also what
 * makes an organizer of one group unable to touch another's — the platform-wide
 * derivation that would let them is precisely what the scoped form exists to
 * avoid. A Super Admin passes because their grant is `scope_id NULL`, which is
 * right for group content an administrator moderates.
 *
 * **`isVisible` is `groupVisibilityFor`, and it is the one place this file is
 * more interesting than its two siblings.** A business gallery is public
 * because a published listing is public. A group's is not: §10's fifth hide
 * option is "albums", so a private group that hides them shows its photos to
 * its members and to nobody else. Three answers rather than two:
 *
 * - a group that is not approved — a 404 to everyone but an organizer, which is
 *   also the right answer for an id that was never real;
 * - an approved public group, or a private one that does not hide albums —
 *   visible;
 * - a private group hiding albums — visible to members and organizers only.
 *
 * That is why this contributor injects the membership service and the other two
 * do not: "is this viewer inside the group" is a question a business gallery
 * never has to ask.
 *
 * **An anonymous viewer is never a member.** `principal === null` short-circuits
 * to the public answer, so a hidden album is never served to somebody with no
 * account through a nullable-relation bug.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  groupVisibilityFor,
  type GroupViewerRelation,
  type MediaOwnerType,
} from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import {
  MediaOwnerRegistry,
  type MediaOwnerContributor,
} from '../../content/media/owners/media-owner.registry.js';
import type { Principal } from '../../identity/identity.types.js';
import { GroupStore } from '../group.store.js';

/** The owner type `modules/group` claims. */
export const GROUP_OWNER_TYPE: MediaOwnerType = 'group';

/** The permission that owns a group's content, §10's own key. */
const EDIT = 'permission.group.edit';

@Injectable()
export class GroupMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType = GROUP_OWNER_TYPE;

  constructor(
    private readonly registry: MediaOwnerRegistry,
    private readonly rbac: RbacService,
    private readonly store: GroupStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async canManage(principal: Principal, ownerId: string): Promise<boolean> {
    // The group has to exist: an upload against an invented id would otherwise
    // be refused only by whichever grant lookup came back empty, which is the
    // right answer for the wrong reason.
    if ((await this.store.findById(ownerId)) === undefined) return false;
    return this.rbac.can(principal.id, EDIT, ownerId);
  }

  async isVisible(principal: Principal | null, ownerId: string): Promise<boolean> {
    const group = await this.store.findById(ownerId);
    if (group === undefined) return false;

    const relation = await this.relationOf(principal, group.id);
    const decision = groupVisibilityFor(
      { status: group.status, visibility: group.visibility, hidden: group.hiddenSections },
      relation,
    );

    return decision.canSee && !decision.hidden.includes('albums');
  }

  /**
   * How this viewer stands to the group.
   *
   * Organizer first, because an organizer is not necessarily on the member roll
   * — a Co-Organizer granted the role without joining is a real case, and
   * asking the cheaper question first would call them an outsider.
   */
  private async relationOf(
    principal: Principal | null,
    groupId: string,
  ): Promise<GroupViewerRelation> {
    if (principal === null) return 'outsider';
    if (await this.rbac.can(principal.id, EDIT, groupId)) return 'organizer';

    const membership = await this.store.member(groupId, principal.id);
    return membership?.status === 'active' ? 'member' : 'outsider';
  }
}
