/**
 * `FOLLOWER_AUDIENCE` — who follows a thing, for the module that owns the thing
 * (P82 · TASK-082a; `PAGE-1`).
 *
 * Feature map §25 row 2 wants a business post to have "feed reach" and an
 * "email promotion", which means the business module has to address the
 * accounts that chose to follow the listing. `modules/social` owns `follows`
 * and CLAUDE.md forbids every other module from reading it, so this is the
 * seam — the `SOCIAL_GRAPH` / `GROUP_EVENTS` / `PROFILE_ATTRIBUTES` shape: a
 * token, two methods, and nothing that explains *why* anybody followed.
 *
 * ## Keyset, not offset
 *
 * `FollowStore.followers` pages with `skip`, which is right for a screen and
 * wrong for a fan-out: the table is being written while the promotion walks it,
 * so an offset page skips somebody and shows somebody else twice. The cursor
 * below is `(created_at, follower_id)` — a total order on a table whose primary
 * key contains both — so a follow arriving mid-walk lands on a page the walk
 * has already passed or has yet to reach, and never in two.
 *
 * ## It throws
 *
 * The `DATING_PROFILES` rule: a caller that silently got an empty page would
 * announce a post to nobody and record it as done. A failed read has to be a
 * failed job, so the redelivery reaches the followers.
 */

import type { FollowTargetType } from '@jeiger/contracts';

/** One page of followers, in a stable order. */
export interface FollowerPage {
  /** Account ids, oldest follow first. */
  readonly ids: readonly string[];
  /** Opaque; pass it back for the next page. `null` when the walk is over. */
  readonly nextCursor: string | null;
}

export interface FollowerAudiencePort {
  /** How many accounts follow this target. Used to decide whether to walk at all. */
  countFollowers(targetType: FollowTargetType, targetId: string): Promise<number>;

  /**
   * One page of followers.
   *
   * @param cursor `null` for the first page, otherwise the previous page's
   *   `nextCursor`. A cursor that does not parse starts from the beginning
   *   rather than throwing — it is our own opaque string, and the alternative
   *   is a fan-out that dies on a value only we could have written.
   */
  followerPage(
    targetType: FollowTargetType,
    targetId: string,
    cursor: string | null,
    limit: number,
  ): Promise<FollowerPage>;
}

export const FOLLOWER_AUDIENCE = Symbol.for('jeiger:social:follower-audience');
