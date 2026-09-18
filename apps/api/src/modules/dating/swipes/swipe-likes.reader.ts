/**
 * The one reader behind two tokens (P66 · `DATE-1`):
 *
 * - `INCOMING_LIKES` — the engine's `likedYou` ranking term, the seam P65 left
 *   with `NoIncomingLikes` in it ("a `useClass` swap is what P66 changes");
 * - `DATING_LIKES` — what P67 asks before it creates a match.
 *
 * Both are reads over `dating_swipes`' live likes. A failing read throws: the
 * engine turns that into a refused page (a ranking built from a hollow read
 * would quietly drop the fast-track term), and a match creator that cannot
 * verify must not create.
 */

import { Injectable } from '@nestjs/common';

import type { IncomingLikes } from '../candidates/incoming-likes.port.js';
import type { DatingLikes } from './dating-likes.port.js';
import { SwipeStore } from './swipe.store.js';

@Injectable()
export class SwipeLikesReader implements IncomingLikes, DatingLikes {
  constructor(private readonly store: SwipeStore) {}

  likedBy(viewerId: string, candidateIds: readonly string[]): Promise<ReadonlySet<string>> {
    return this.store.likersAmong(viewerId, candidateIds);
  }

  likersAmong(userId: string, candidateIds: readonly string[]): Promise<ReadonlySet<string>> {
    return this.store.likersAmong(userId, candidateIds);
  }

  isMutualLike(a: string, b: string): Promise<boolean> {
    return this.store.isMutualLike(a, b);
  }

  hasLiveLike(actorId: string, targetId: string): Promise<boolean> {
    return this.store.hasLiveLike(actorId, targetId);
  }
}
