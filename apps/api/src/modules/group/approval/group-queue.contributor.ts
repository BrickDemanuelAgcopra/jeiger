/**
 * The group approval queue, on Trust & Safety's board (feature map §31 row 5,
 * `GRP-1`, `TS-1`).
 *
 * > "Group approval queue & business submission queue | Queues with policy
 * > scan"
 *
 * §31 names both halves of that row and P25 could only wire one, because
 * `modules/group` was empty. This is the other half, and it is the same shape
 * `BusinessQueueContributor` is: §10's queue is not a moderation *case* and
 * turning it into one would be wrong — a pending group is an item in a workflow
 * this module owns, with its own decision endpoint, its own state machine and
 * its own audit rows. What §31 asks for is that the one board shows it beside
 * the case queues, so this registers a **count and a link** and nothing else.
 *
 * The registry is `modules/trust`'s and is `@Global()`, which is why this file
 * injects it without `GroupModule` importing `TrustModule` — the same
 * arrangement `GroupSearchContributor` has with `SearchDocumentRegistry`, and
 * in the same direction: the downstream module owns the seam.
 *
 * **The permission it declares is its own.** `permission.community.manage` is
 * what `/admin/groups` already needs — §38 gives it to Community Manager and to
 * the Super Admin — so a Content Moderator does not see a count of groups
 * waiting. A count is a disclosure of how much work exists on a desk they have
 * no business looking at.
 *
 * **The registry is injected `@Optional()`**, because `TrustModule` is not in
 * the `indexer` deployable and a required dependency would make that process
 * fail to boot for want of a board it could never render. A queue nobody has
 * claimed simply is not on the board, which is the registry's own contract.
 */

import { Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';

import { ModerationQueueRegistry } from '../../trust/queues/moderation-queue.registry.js';
import { GroupApprovalService } from './group-approval.service.js';

@Injectable()
export class GroupQueueContributor implements OnModuleInit {
  private readonly logger = new Logger(GroupQueueContributor.name);

  constructor(
    @Optional() private readonly registry: ModerationQueueRegistry | undefined,
    private readonly approvals: GroupApprovalService,
  ) {}

  onModuleInit(): void {
    if (this.registry === undefined) {
      this.logger.log('No moderation board in this process; the group queue is not listed.');
      return;
    }

    this.registry.register({
      queue: 'group_approvals',
      label: 'Group approvals',
      permission: 'permission.community.manage',
      path: '/admin/groups?status=pending',
      pending: async () => this.approvals.pendingCount(),
    });
  }
}
