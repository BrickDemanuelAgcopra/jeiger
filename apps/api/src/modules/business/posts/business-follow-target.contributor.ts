/**
 * Claims the `business` follow target (P82 · `PAGE-1`).
 *
 * `FOLLOW_TARGET_TYPES` has carried `business` since P24 with nobody claiming
 * it, which the registry answers as a refusal on every follow — the safe
 * failure it was designed for, and `social.module.ts`'s header says in as many
 * words that the module owning the entity has to register. P82 claims it,
 * because a business post has to reach *somebody*, and §25's "feed reach" is
 * the accounts that chose to hear from this listing.
 *
 * **"May this person follow this listing" is "is the listing published".** The
 * same answer `BusinessMediaOwnerContributor.isVisible` gives, and for the same
 * reason: a draft, pending, rejected, suspended or removed listing is a 404
 * from outside, and a follower count on a page nobody can visit is a number
 * about nothing. Unlike the media contributor there is no owner-preview
 * exception — following your own unpublished draft would be a subscription to
 * an empty feed.
 *
 * It does **not** ask whether the follower is blocked by the listing's owner.
 * A block is between two people (`SOC-1`), a business is not a person, and
 * `SOCIAL_GRAPH` deliberately answers nothing about a listing.
 *
 * **The registry is `@Optional()`, and that is load-bearing.** `BusinessModule`
 * is in `indexer.module.ts`, which has no `SocialModule` — the indexer builds
 * documents and follows nothing. Injecting the registry outright would make
 * this class unresolvable there and take the whole process down, which is what
 * `test/composition-roots.test.ts` exists to catch. Absent, nothing registers
 * and `business` stays unclaimed in that process, which is correct: no request
 * in the indexer can follow anything.
 */

import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { PUBLIC_BUSINESS_STATUSES } from '@jeiger/contracts';

import { FollowTargetRegistry } from '../../social/follows/follow-target.registry.js';
import { BusinessStore } from '../business.store.js';

@Injectable()
export class BusinessFollowTargetContributor implements OnModuleInit {
  private readonly logger = new Logger(BusinessFollowTargetContributor.name);

  constructor(
    @Optional()
    @Inject(FollowTargetRegistry)
    private readonly registry: FollowTargetRegistry | null = null,
    private readonly businesses: BusinessStore,
  ) {}

  onModuleInit(): void {
    if (this.registry === null) {
      this.logger.debug('no FollowTargetRegistry in this process; `business` stays unclaimed');
      return;
    }

    this.registry.register({
      targetType: 'business',
      canFollow: async (_followerId, targetId) => {
        const row = await this.businesses.findById(targetId);
        if (row === undefined) {
          this.logger.debug(`refused a follow of unknown listing ${targetId}`);
          return false;
        }
        return PUBLIC_BUSINESS_STATUSES.includes(row.status);
      },
    });
  }
}
