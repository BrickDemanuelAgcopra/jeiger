/**
 * `DATING_LIKES` — what another module may ask about likes
 * (P66 · `DATE-1`; ADR-074 §5).
 *
 * P67 creates a match when it receives `dating.swiped` with `mutual: true`,
 * and re-asks here first because a redelivered or late envelope can describe
 * a pair that has since changed (TASK-061's rule: a subscriber re-asks every
 * precondition through the owner's ports). Two questions, both booleans or a
 * set of ids, and nothing that says *when* or *why* — a module that could
 * see a pass would eventually render one.
 *
 * Never read `dating_swipes` from another module; ask here.
 */

export const DATING_LIKES = Symbol.for('jeiger:dating:likes');

export interface DatingLikes {
  /** Both people hold a live like on each other. */
  isMutualLike(a: string, b: string): Promise<boolean>;
  /** Does `actorId` hold a live like on `targetId`? */
  hasLiveLike(actorId: string, targetId: string): Promise<boolean>;
  /** The subset of `candidateIds` holding a live like on `userId`. */
  likersAmong(userId: string, candidateIds: readonly string[]): Promise<ReadonlySet<string>>;
}
