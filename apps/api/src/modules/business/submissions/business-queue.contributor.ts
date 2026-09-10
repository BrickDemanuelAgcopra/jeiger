/**
 * The business submission queue, on Trust & Safety's board (feature map §31
 * row 5, `BIZ-2`, `TS-1`).
 *
 * > "Group approval queue & business submission queue | Queues with policy
 * > scan"
 *
 * §8's queue is not a moderation *case* and turning it into one would be wrong:
 * a submission is an item in a workflow this module owns, with its own decision
 * endpoint (`POST /admin/business-submissions/:id/decision`), its own state
 * machine and its own audit rows. What §31 asks for is that the one board shows
 * it beside the case queues, so this registers a **count and a link** and
 * nothing else.
 *
 * The registry is `modules/trust`'s and is `@Global()`, which is why this file
 * injects it without `BusinessModule` importing `TrustModule` — the same
 * arrangement `BusinessSearchContributor` has with `SearchDocumentRegistry`,
 * and in the same direction: the downstream module owns the seam.
 *
 * **The permission it declares is its own.** `permission.business.verify` is
 * what `/admin/business-submissions` already needs, so a Content Moderator does
 * not see a count of submissions waiting — a count is a disclosure of how much
 * work exists on a desk they have no business looking at.
 *
 * **The registry is injected `@Optional()`**, because `TrustModule` is not in
 * the `indexer` deployable and a required dependency would make that process
 * fail to boot for want of a board it could never render. A queue nobody has
 * claimed simply is not on the board, which is the registry's own contract.
 */

import { Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';

import { ModerationQueueRegistry } from '../../trust/queues/moderation-queue.registry.js';
import { SubmissionService } from './submission.service.js';

@Injectable()
export class BusinessQueueContributor implements OnModuleInit {
  private readonly logger = new Logger(BusinessQueueContributor.name);

  constructor(
    @Optional() private readonly registry: ModerationQueueRegistry | undefined,
    private readonly submissions: SubmissionService,
  ) {}

  onModuleInit(): void {
    if (this.registry === undefined) {
      this.logger.log('No moderation board in this process; the submission queue is not listed.');
      return;
    }

    this.registry.register({
      queue: 'business_submissions',
      label: 'Business submissions',
      permission: 'permission.business.verify',
      path: '/admin/business-submissions',
      pending: async () => this.pending(),
    });
  }

  /**
   * How many are waiting.
   *
   * `limit: 1` because only `total` is read — the board wants a number, and
   * fetching a page to count it would read rows nothing renders.
   */
  private async pending(): Promise<number> {
    const { total } = await this.submissions.list({ status: 'pending', limit: 1, offset: 0 });
    return total;
  }
}
