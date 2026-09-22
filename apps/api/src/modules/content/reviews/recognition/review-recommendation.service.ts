/**
 * `REV-2`'s recommended/not-recommended split (P85c · TASK-085c; ADR-101;
 * feature map §16 row 3).
 *
 * > "Recommended vs non-recommended reviews, fake-review detection | See | — |
 * > Recommendation algorithm, risk scoring, selection logic"
 *
 * P85b's detector files a **case** about a review it thinks is fake and
 * annotates a queue; this reads the **same finding** and decides how `content`
 * displays its own row. `ReviewService.scanText` already had the
 * `PolicyScanResult` in hand and threw it away — its comment named this task —
 * so nothing new is sent anywhere and no second model call is made.
 *
 * ## Four reasons a fresh deployment de-recommends nothing
 *
 * Three of them are P85b's and stay exactly where they are: the
 * `trust_detectors` flag ships off, `trust.detector_prompt_key` ships
 * unregistered, and both detector threshold maps ship empty — so the scan
 * answers only the deterministic `contact_details` and `external_link`
 * findings, at confidence 1. The fourth is this file's:
 * **`review.recommendation_thresholds` ships with no row at all**, and an
 * unset key reads as "no kind has a rule", never as an outage
 * (`MediaDetectorPass.thresholds`' arrangement, for its reason). So a
 * deployment that turns the detectors on still recommends every review until
 * somebody writes the number at which it should not.
 *
 * ## Nothing here is enforcement
 *
 * A not-recommended review is **published, readable and counted**. It keeps its
 * place in `review_aggregates.review_count` and `rating_sum`, is returned by
 * `GET /reviews/:entityType/:entityId` unless the caller asks for
 * `?recommended=true`, and is excluded from nothing else. What changes is
 * `recommended_count` — the "92% recommend" figure — and the Review of the Day
 * pool. `TS-2`'s thirteen actions remain a moderator's, on the case the
 * detector opened.
 *
 * ## A person's decision outranks this one
 *
 * `ReviewStore.setDetectedRecommendation` writes
 * `WHERE recommendation_decided_by IS NULL`. A moderator who has put a review
 * back (or taken one down) has settled it, and a rescan after the author edits
 * a comma must not undo that. `EARNED_BADGES` refuses the same way for badges,
 * and P70's verification badge is the one deliberate exception in the other
 * direction.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  REVIEW_RECOMMENDED,
  reviewRecommendation,
  reviewRecommendationActive,
  type ConfigContext,
  type PolicyScanResult,
  type ReviewEntityType,
  type ReviewRecommendationThresholds,
  type ReviewRecommendationVerdict,
} from '@jeiger/contracts';

import { ConfigStore } from '../../../config/config-store.service.js';
import { ReviewAggregateService } from '../review-aggregate.service.js';
import { ReviewStore } from '../review.store.js';

/** What a scan was about, so the aggregate can be rebuilt without a second read. */
export interface ScannedReview {
  readonly reviewId: string;
  readonly entityType: ReviewEntityType;
  readonly entityId: string;
}

@Injectable()
export class ReviewRecommendationService {
  private readonly logger = new Logger(ReviewRecommendationService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: ReviewStore,
    private readonly aggregates: ReviewAggregateService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * Apply a scan's findings to one review.
   *
   * Runs **after** the write, in its own short transaction: the review is
   * already saved and answered, and a recommendation that failed to be recorded
   * must not undo somebody's five minutes of typing. The aggregate is rebuilt
   * in the same transaction as the row it describes, and only when the boolean
   * actually moved — `recommended_count` is `count(*) FILTER (WHERE
   * recommended)`, so a rebuild for an unchanged row is a query for nothing.
   *
   * Never throws. The caller is a review submission.
   */
  async applyScan(
    review: ScannedReview,
    result: PolicyScanResult,
    context: ConfigContext = {},
  ): Promise<ReviewRecommendationVerdict> {
    const thresholds = await this.thresholds(context);
    // Asked before the findings are looked at, so "the operator has not
    // decided" and "the operator decided no" stay different states — and so
    // the common path is one config read and no write at all.
    if (!reviewRecommendationActive(thresholds)) return REVIEW_RECOMMENDED;

    const verdict = reviewRecommendation(result.findings, thresholds);

    try {
      await this.dataSource.transaction(async (manager) => {
        const moved = await this.store.setDetectedRecommendation(review.reviewId, verdict, manager);
        if (moved) await this.aggregates.recompute(review.entityType, review.entityId, manager);
      });
    } catch (error) {
      this.logger.warn(
        `could not record the recommendation for review ${review.reviewId}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }

    return verdict;
  }

  /**
   * The thresholds, or none.
   *
   * `review.recommendation_thresholds` ships with **no default**, so
   * `ConfigStore.get` refuses rather than inventing a number — which is what
   * makes "a judgement against somebody has no default" enforceable rather
   * than decorative. An unset key reads as "no kind has a rule".
   *
   * `region`-scoped: what counts as a fake review is a market's judgement, and
   * `messaging.review_rules` is the precedent (PRD §12 q616 asks the same
   * question of `trust.detector_thresholds`).
   */
  private async thresholds(context: ConfigContext): Promise<ReviewRecommendationThresholds> {
    try {
      return await this.config.get('review.recommendation_thresholds', context);
    } catch {
      return {};
    }
  }
}
