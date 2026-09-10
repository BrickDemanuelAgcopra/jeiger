/**
 * The implementation behind `SOCIAL_GRAPH`.
 *
 * Three methods, and every one of them is a question another module asks about
 * two accounts. It is a class of its own rather than `BlockStore` bound to the
 * token, for one reason: `areFriends` is `FriendStore`'s answer and
 * `isBlockedEitherWay` is `BlockStore`'s, and a token bound to either store
 * would expose that store's whole surface to every module in the graph.
 *
 * This is the entire exported read surface of `modules/social`. Nothing here
 * says *who* blocked whom, when, or why — see the port's header.
 */

import { Injectable } from '@nestjs/common';

import { FriendStore } from '../friends/friend.store.js';
import { BlockStore } from './block.store.js';
import type { SocialGraph } from './social-graph.port.js';

@Injectable()
export class SocialGraphService implements SocialGraph {
  constructor(
    private readonly blocks: BlockStore,
    private readonly friends: FriendStore,
  ) {}

  isBlockedEitherWay(a: string, b: string): Promise<boolean> {
    return this.blocks.existsBetween(a, b);
  }

  async blockedIdsFor(userId: string): Promise<readonly string[]> {
    return this.blocks.idsBlockedWith(userId);
  }

  areFriends(a: string, b: string): Promise<boolean> {
    return this.friends.areFriends(a, b);
  }
}
