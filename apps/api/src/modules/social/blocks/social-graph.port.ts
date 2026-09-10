/**
 * The whole of what `modules/social` tells another module about two accounts.
 *
 * Feature map §19 requires that a block "hides both directions **everywhere** —
 * search, dating, groups, events". Those are four modules, and CLAUDE.md
 * forbids every one of them from reading `user_blocks`. So this is the seam:
 * three questions, all boolean or a list of ids, and nothing that leaks *why*.
 *
 * **It answers, it does not explain.** There is no `blockedBy`, no timestamp
 * and no reason. A caller that could tell "they blocked me" from "I blocked
 * them" would eventually render the difference, and a person who blocks someone
 * has not agreed to tell them so — which is the one thing a block has to keep
 * quiet about to work at all.
 *
 * ## Who asks, and what they do with the answer
 *
 * | Module | Asks | Because |
 * | --- | --- | --- |
 * | `profile` (P18) | `isBlockedEitherWay` | a profile preview must 404 both ways — it registers a `ViewerRelationContributor` rather than injecting this directly, because P18 built that seam first |
 * | `dating` (P65–67) | `blockedIdsFor` | candidate generation excludes them before ranking, and a match cannot form across a block |
 * | `group` (P42) | `isBlockedEitherWay` | joining a group somebody blocked you from organising |
 * | `event` (P43) | `isBlockedEitherWay` | an invitation across a block |
 * | `search` (P65's `people_index`) | `blockedIdsFor` | an exclusion filter on the query, plus the `social.blocked` domain event to invalidate documents already built |
 *
 * The last row is why the event exists as well as the port: a module holding a
 * *derived* copy of the graph — an OpenSearch document, a cached candidate list
 * — cannot ask a question at read time about an index built yesterday.
 *
 * `areFriends` is here for a different reason: `PROF-5`'s `dmControl` has a
 * `friends` setting, and `modules/profile` stores that setting while this
 * module knows the answer. Neither can decide alone.
 *
 * A token rather than the class, so a unit test in another module supplies
 * three methods instead of a store, a repository and a Redis connection — the
 * `MEDIA_LOOKUP` shape.
 */

export const SOCIAL_GRAPH = Symbol('SOCIAL_GRAPH');

export interface SocialGraph {
  /**
   * Has either account blocked the other?
   *
   * The only block question a caller gets. Callers **fail closed** on an error
   * — showing a profile to somebody who blocked its owner cannot be taken back,
   * while refusing one for the length of an outage is a page that loads later.
   */
  isBlockedEitherWay(a: string, b: string): Promise<boolean>;

  /**
   * Every account this one cannot see or be seen by, in either direction.
   *
   * For the callers that filter a *set* — a candidate feed, a search query —
   * where asking per candidate would be one round trip per row. Bounded by how
   * many people one person has blocked plus how many have blocked them; a
   * caller that needs it for a very large fan-out should filter its own page
   * rather than pre-filter the world.
   */
  blockedIdsFor(userId: string): Promise<readonly string[]>;

  /** Are these two accepted friends? `false` for a pending or declined pair. */
  areFriends(a: string, b: string): Promise<boolean>;
}
