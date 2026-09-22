/* oxlint-disable no-await-in-loop -- the nightly pass scores one reviewer at a
   time: each is its own read and its own badge decision, and fanning them out
   would put thousands of concurrent aggregates on one pool. */
/**
 * `REV-3`'s reviewer recognition engine (P85c · TASK-085c; ADR-101; feature
 * map §16 row 7).
 *
 * > "Reviewer recognition: Recognitions, Elite (Gold/Black), check-in badges,
 * > achievements, first-to-review … | Earn | Earn | Rule engine, thresholds,
 * > approve/revoke, badge config"
 *
 * The third rule engine on `EARNED_BADGES`, and it is deliberately the same
 * shape as the two before it — `OrganizerReputationService` (P50) and
 * `RpsStandingsService.awardBadges` (P64): gather figures, ask a pure function
 * in `@jeiger/contracts`, set every badge **both ways**, and let the port
 * refuse where an administrator has decided.
 *
 * ## Both ways, and never over a person
 *
 * `recognitionBadges` answers `true` or `false` for all three keys, so
 * lowering `review.elite_criteria` grants and raising it revokes — without
 * this service knowing which direction it is going. What it cannot do is
 * override a human: `EARNED_BADGES.setEarned` answers `unchanged` for a badge
 * an administrator granted or revoked by hand, and this class passes no actor
 * because the port has no parameter for one. That is the rule enforced
 * structurally rather than remembered.
 *
 * ## Who is looked at
 *
 * Everyone who published a review inside `review.elite_criteria.windowDays`,
 * **plus everyone currently holding one of these badges**. The second half is
 * what makes a tier lapse: an account that stopped writing would otherwise
 * never be scored again and would keep Elite for ever.
 * `OrganizerReputationService.recomputeAll` unions its population the same way.
 *
 * ## What is not here
 *
 * §16's row also names "check-in badges" and "achievements". Neither is built
 * and neither is a badge key: **nothing in the platform is a consumer
 * check-in** (the restaurant kiosk's is a host marking a party arrived, and
 * RSVP check-in is TASK-086's), and "achievements" names no achievement
 * anywhere. Inventing either would be a badge vocabulary granted on a rule this
 * repository made up, and `badges.ts` says a vocabulary is easier to grow than
 * to shrink. PRD §12 q621 records both.
 */

import { Injectable, Logger, Optional, Inject } from '@nestjs/common';
import {
  RECOGNITION_BADGES,
  recognitionBadges,
  type RecognitionBadgeState,
  type ReviewEliteCriteria,
  type ReviewerStats,
} from '@jeiger/contracts';

import { ConfigStore } from '../../../config/config-store.service.js';
import {
  EARNED_BADGES,
  type EarnedBadgesPort,
} from '../../../profile/badges/earned-badges.port.js';
import { ReviewStore } from '../review.store.js';

const DAY_MS = 86_400_000;

export interface RecognitionSummary {
  readonly reviewers: number;
  readonly granted: number;
  readonly revoked: number;
  readonly unchanged: number;
  readonly failed: number;
}

@Injectable()
export class ReviewRecognitionService {
  private readonly logger = new Logger(ReviewRecognitionService.name);

  constructor(
    private readonly store: ReviewStore,
    private readonly config: ConfigStore,
    @Optional() @Inject(EARNED_BADGES) private readonly badges?: EarnedBadgesPort,
  ) {}

  /** Score every recent reviewer and apply the decision. */
  async recomputeAll(now: Date = new Date()): Promise<RecognitionSummary> {
    const summary = { reviewers: 0, granted: 0, revoked: 0, unchanged: 0, failed: 0 };
    if (this.badges === undefined) {
      this.logger.warn('EARNED_BADGES is not available; no recognition was set');
      return summary;
    }

    const criteria = await this.config.get('review.elite_criteria');
    const since = new Date(now.getTime() - criteria.windowDays * DAY_MS);
    const reviewers = await this.store.reviewerIdsSince(since, RECOGNITION_BADGES);

    for (const userId of reviewers) {
      summary.reviewers += 1;
      try {
        const outcome = await this.recompute(userId, criteria, since);
        summary.granted += outcome.granted;
        summary.revoked += outcome.revoked;
        summary.unchanged += outcome.unchanged;
      } catch (error) {
        summary.failed += 1;
        this.logger.warn(
          `could not score reviewer ${userId}: ` +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }

    this.logger.log(
      `reviewer recognition: ${summary.reviewers} scored, ` +
        `${summary.granted} granted, ${summary.revoked} revoked, ${summary.failed} failed`,
    );
    return summary;
  }

  /**
   * One reviewer.
   *
   * The figures and the badges an account already holds are both read before
   * the decision, because {@link recognitionBadges} needs the current state to
   * apply its hysteresis — a tier is kept on a lower threshold than it is
   * earned on, which is what stops a badge flickering night to night.
   */
  async recompute(
    userId: string,
    criteria: ReviewEliteCriteria,
    since: Date,
  ): Promise<{ granted: number; revoked: number; unchanged: number }> {
    const port = this.badges;
    /* c8 ignore next -- `recomputeAll` returns early when the port is absent. */
    if (port === undefined) return { granted: 0, revoked: 0, unchanged: 0 };

    const [stats, active] = await Promise.all([
      this.store.reviewerStats(userId, since),
      port.heldAmong(userId, RECOGNITION_BADGES),
    ]);
    const held = heldState(active);
    const decided = recognitionBadges(stats, criteria, held);
    const reason = reasonFor(stats, criteria);

    const tally = { granted: 0, revoked: 0, unchanged: 0 };
    for (const key of RECOGNITION_BADGES) {
      try {
        const outcome = await port.setEarned(userId, key, decided[key], reason);
        tally[outcome] += 1;
      } catch (error) {
        // One badge failing must not cost the other two. The row is not the
        // record here — the next run recomputes from the reviews.
        this.logger.warn(
          `could not set ${key} for ${userId}: ` +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
    return tally;
  }
}

/** The port's list as the pure rule's record. */
function heldState(active: readonly string[]): RecognitionBadgeState {
  const set = new Set(active);
  return {
    elite_gold: set.has('elite_gold'),
    elite_black: set.has('elite_black'),
    first_to_review: set.has('first_to_review'),
  };
}

/**
 * The sentence stored on `user_badges.reason`.
 *
 * Figures rather than a verdict, and the criteria that were in force: a badge
 * granted last year says what it was granted for, which is what an appeal and
 * an auditor both need. `OrganizerReputationService`'s reason strings have the
 * same shape.
 */
function reasonFor(stats: ReviewerStats, criteria: ReviewEliteCriteria): string {
  return (
    `review.elite_criteria over ${criteria.windowDays} days: ` +
    `${stats.recent.reviews} reviews, ${stats.recent.withPhotos} with photos, ` +
    `${stats.recent.helpfulVotes} helpful votes, ${stats.recent.notRecommended} not recommended; ` +
    `${stats.firstToReviewEver} first-to-review.`
  );
}
