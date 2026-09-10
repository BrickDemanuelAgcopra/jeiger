/**
 * Claims the `user` follow target — the one thing `modules/social` owns that
 * can be followed.
 *
 * The other two are somebody else's: `collection` is `modules/content` (P22's
 * `COL-1` already has a `collection_follows` table for *its own* follow
 * feature) and `business` is `modules/business`. Neither is registered by this
 * task, which means following either is refused with a log line naming the
 * module that has to register — the `MediaOwnerRegistry` posture, and the
 * reason an unclaimed type refuses rather than accepts.
 *
 * ## What "may this person follow that person" means here
 *
 * Exactly one thing: **not blocked, in either direction**. It deliberately does
 * *not* check that the account exists, and that is not an oversight —
 * `modules/social` may not read `users`, and the only module that can answer it
 * is `identity`, whose entire exported surface is one `authenticate()` method
 * for the guard. Following an id that was never real produces a row nobody ever
 * reads and a follower count of one on nothing; the erasure path removes rows
 * pointing at accounts that go away.
 *
 * Recorded rather than papered over: PRD §12 asks whether `identity` should
 * export an existence check, which several modules would use.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { BlockStore } from '../blocks/block.store.js';
import { FollowTargetRegistry } from './follow-target.registry.js';

@Injectable()
export class UserFollowTargetContributor implements OnModuleInit {
  constructor(
    private readonly registry: FollowTargetRegistry,
    private readonly blocks: BlockStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      targetType: 'user',
      canFollow: async (followerId, targetId) =>
        followerId !== targetId && !(await this.blocks.existsBetween(followerId, targetId)),
    });
  }
}
