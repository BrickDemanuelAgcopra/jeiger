/**
 * Followers — `SOC-1`, feature map §19 row 2.
 *
 * "Followers / follow collections & businesses", with a Super Admin column that
 * says "Follower limits/rules" and nothing else. So this service is small on
 * purpose: three writes, four reads, and two rules.
 *
 * **Rule one: a target nobody claims cannot be followed.**
 * `FollowTargetRegistry` answers "does this exist and may this person see it",
 * and the module that owns the entity registers into it. That is what stops the
 * table filling with ids nothing resolves — the missing foreign key's job, done
 * by the only code that can do it without reading another module's tables.
 *
 * **Rule two: a block refuses in both directions, and looks like a 404.**
 * Following somebody who blocked you answers exactly like following an id that
 * was never real, for the reason `FriendService` records. Placing a block also
 * *removes* the existing follows, which `BlockService` does.
 *
 * `social.follow_limits` is a record keyed by target type, and a type missing
 * from it is **unlimited** rather than zero — see `MessagingRulesService`.
 */

import { Injectable } from '@nestjs/common';
import type { FollowTargetType } from '@jeiger/contracts';

import { BlockStore } from '../blocks/block.store.js';
import { MessagingRulesService } from '../messaging/messaging-rules.service.js';
import type { SocialContext } from '../friends/friend.service.js';
import { FollowTargetRegistry } from './follow-target.registry.js';
import { FollowStore } from './follow.store.js';
import type { FollowRow } from '../entities/follow.entity.js';

export class FollowRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'self' | 'limit',
    message: string,
  ) {
    super(message);
    this.name = 'FollowRejectedError';
  }
}

@Injectable()
export class FollowService {
  constructor(
    private readonly store: FollowStore,
    private readonly targets: FollowTargetRegistry,
    private readonly blocks: BlockStore,
    private readonly rules: MessagingRulesService,
  ) {}

  /**
   * Follow something. Idempotent — following twice is following once.
   *
   * The limit is checked only when a row would actually be written, so
   * re-tapping an existing follow does not fail once an account is at its
   * ceiling.
   */
  async follow(
    followerId: string,
    targetType: FollowTargetType,
    targetId: string,
    context: SocialContext,
  ): Promise<void> {
    if (targetType === 'user') {
      if (followerId === targetId) {
        throw new FollowRejectedError('self', 'You cannot follow yourself.');
      }
      if (await this.blocks.existsBetween(followerId, targetId)) {
        throw new FollowRejectedError('not_found', 'No such account.');
      }
    }

    if (!(await this.targets.canFollow(targetType, followerId, targetId))) {
      throw new FollowRejectedError('not_found', 'No such thing to follow.');
    }

    if (await this.store.exists(followerId, targetType, targetId)) return;

    const limit = await this.rules.followLimit(targetType, context.config);
    if (limit !== null && (await this.store.countFollowing(followerId, targetType)) >= limit) {
      throw new FollowRejectedError('limit', `You can follow at most ${limit} of these at a time.`);
    }

    await this.store.follow(followerId, targetType, targetId);
  }

  /** Unfollow. Idempotent in the other direction: unfollowing nothing is not an error. */
  async unfollow(
    followerId: string,
    targetType: FollowTargetType,
    targetId: string,
  ): Promise<void> {
    await this.store.unfollow(followerId, targetType, targetId);
  }

  following(
    followerId: string,
    targetType: FollowTargetType,
    page: { limit: number; offset: number },
  ): Promise<{ items: FollowRow[]; total: number }> {
    return this.store.following(followerId, targetType, page.limit, page.offset);
  }

  /**
   * Who follows this thing.
   *
   * Blocks are applied to the *viewer's* page rather than to the count: a
   * follower list that silently dropped rows would make the number beside it
   * wrong, and the number is the public fact. So the list omits accounts the
   * viewer cannot see and the total is the total.
   */
  async followers(
    viewerId: string,
    targetType: FollowTargetType,
    targetId: string,
    page: { limit: number; offset: number },
  ): Promise<{ items: FollowRow[]; total: number }> {
    const result = await this.store.followers(targetType, targetId, page.limit, page.offset);
    const hidden = await this.blocks.idsBlockedWith(viewerId);
    if (hidden.length === 0) return result;

    const blocked = new Set(hidden);
    return {
      items: result.items.filter((row) => !blocked.has(row.followerId)),
      total: result.total,
    };
  }

  countFollowers(targetType: FollowTargetType, targetId: string): Promise<number> {
    return this.store.countFollowers(targetType, targetId);
  }

  isFollowing(
    followerId: string,
    targetType: FollowTargetType,
    targetId: string,
  ): Promise<boolean> {
    return this.store.exists(followerId, targetType, targetId);
  }
}
