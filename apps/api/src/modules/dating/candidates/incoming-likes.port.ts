/**
 * "Which of these candidates already liked the viewer?" — the `likedYou`
 * ranking term's source (P65 · `DATE-2`; PDD §10 "fast-track likes").
 *
 * Likes are `swipe_actions` and the `likes` pair table, both P66's. This
 * module ships the term and the seam; P66 binds the real answer. Until then
 * `NoIncomingLikes` answers "nobody", so the term is zero for everyone and
 * the shipped weights reduce to Premium+ priority over a seeded shuffle.
 *
 * A port inside the module rather than a registry: there is exactly one
 * answer and one owner, and a `useClass` swap is what P66 changes.
 */

import { Injectable } from '@nestjs/common';

export interface IncomingLikes {
  /** The subset of `candidateIds` that have liked `viewerId`. */
  likedBy(viewerId: string, candidateIds: readonly string[]): Promise<ReadonlySet<string>>;
}

export const INCOMING_LIKES = Symbol.for('jeiger:dating:incoming-likes');

@Injectable()
export class NoIncomingLikes implements IncomingLikes {
  async likedBy(): Promise<ReadonlySet<string>> {
    return new Set();
  }
}
