/**
 * `EARNED_BADGES` — the rule engine's half of a badge (`PROF-5`, `GRP-4`;
 * feature map §16 "Rule engine, thresholds, approve/revoke"; P50 · TASK-050;
 * ADR-058).
 *
 * `BadgeService` has been the administrator's half since P18, and `badges.ts`
 * names where each badge is expected to come from once "the other halves
 * exist": `super_organizer` is `earned`. `modules/group`'s reputation job is the
 * first rule engine, and this is how it reaches `user_badges`, which only this
 * module writes.
 *
 * Two rules keep the machine and the operator from fighting:
 *
 * - **Only a badge catalogued `awardedBy: 'earned'` can be set here.**
 * - **A person's decision outranks the engine's.** A badge an administrator
 *   granted (`granted_by` set) is never revoked here, and one an administrator
 *   revoked (`revoked_by` set) is never re-awarded here. Both are answered
 *   `unchanged`.
 */

import type { BadgeKey } from '@jeiger/contracts';

export type EarnedBadgeOutcome = 'granted' | 'revoked' | 'unchanged';

export interface EarnedBadgesPort {
  /** Make the account hold the badge or not, as the rule decided. */
  setEarned(
    userId: string,
    badgeKey: BadgeKey,
    earned: boolean,
    reason: string,
  ): Promise<EarnedBadgeOutcome>;

  /**
   * Which of these badges the account holds right now (P85c).
   *
   * A rule with **hysteresis** needs its own last answer: `review.elite_criteria`
   * earns a tier at one threshold and keeps it at a lower one, so
   * `recognitionBadges` cannot decide without knowing what is held. P50's engine
   * reads that from its own `organizer_reputation` row and P64's has no
   * hysteresis to apply, so neither needed this — but a table holding three
   * booleans that `user_badges` already holds would be a second answer to one
   * question.
   *
   * A read, and narrowed to the keys the caller owns: this is not a way to
   * enumerate somebody's badges, which is `BadgeService.activeFor`'s job on the
   * profile's own surface. `VerificationBadgesPort.holds` is the same shape.
   */
  heldAmong(userId: string, badgeKeys: readonly BadgeKey[]): Promise<readonly BadgeKey[]>;
}

export const EARNED_BADGES = Symbol.for('jeiger:profile:earned-badges');
