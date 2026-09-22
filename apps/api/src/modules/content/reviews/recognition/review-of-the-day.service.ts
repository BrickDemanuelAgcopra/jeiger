/**
 * `REV-2`'s Review of the Day (P85c · TASK-085c; ADR-101; feature map §16
 * row 3).
 *
 * > "Recommended vs non-recommended reviews, fake-review detection, **Review of
 * > the Day** | See | — | … selection logic"
 *
 * A pool and an order, kept apart — P83e's rule, and this is its second
 * application. The **pool** is `review.review_of_the_day`'s five conditions and
 * is what the feature's name promises; the **order** is its four weights,
 * applied inside the pool and never able to reach outside it. With every weight
 * zero — the shipped state — {@link pickReviewOfTheDay} draws on a seed of the
 * day and returns a **null score**, which is how a reader is told the review was
 * chosen rather than ranked.
 *
 * ## The job picks; the read never does
 *
 * `DiscoverService` draws its daily set lazily, on the first read, because a
 * set that does not exist is a person staring at an empty screen. This does not:
 * a Review of the Day nobody has picked yet is a section a page simply does not
 * render, and making a public `GET` write a row — on a route anybody may call —
 * would be a write per cold cache. So {@link pick} runs on
 * `review.recognition_cron` and {@link today} answers `null` until it has.
 *
 * ## The row stores the key, never the review
 *
 * `date_shares`' rule (P69). An edited review is what the next reader sees, a
 * removed one takes its day with it (`ON DELETE CASCADE`), and there is no copy
 * to go stale. {@link today} therefore re-reads the review through
 * `ReviewService`, and answers `null` when it is no longer published — a review
 * a moderator removed at lunchtime stops being the day's review at lunchtime.
 */

import { Injectable, Logger } from '@nestjs/common';
import { pickReviewOfTheDay, reviewDayKey } from '@jeiger/contracts';

import { ConfigStore } from '../../../config/config-store.service.js';
import { ReviewService, type ReviewView } from '../review.service.js';
import { ReviewStore } from '../review.store.js';

/**
 * The day's pick as this module holds it — a decorated {@link ReviewView}
 * rather than the wire shape, so the controller maps it with the same
 * `toReviewResponse` every other review route uses.
 */
export interface ReviewOfTheDayView {
  readonly day: string;
  readonly review: ReviewView;
  readonly score: number | null;
  readonly pickedAt: Date;
}

const DAY_MS = 86_400_000;

/**
 * How many rows the pool query returns.
 *
 * The pure rule re-filters them, so this is a bound on work and not on the
 * rule. Five hundred of the most recent eligible reviews is a month of
 * moderate traffic; the draw is uniform over whatever it sees, and weighting
 * turns it into a ranking of the same set.
 */
const CANDIDATE_LIMIT = 500;

@Injectable()
export class ReviewOfTheDayService {
  private readonly logger = new Logger(ReviewOfTheDayService.name);

  constructor(
    private readonly store: ReviewStore,
    private readonly reviews: ReviewService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * Pick the day's review, or leave the one already picked.
   *
   * Idempotent: `saveReviewOfTheDay` is `ON CONFLICT DO NOTHING` on both the
   * day and the review, so a redelivered job, a second worker and a manual
   * re-run all end with the row that was written first. The early return is
   * only an optimisation — the database is what guarantees it.
   */
  async pick(now: Date = new Date()): Promise<ReviewOfTheDayView | null> {
    const day = reviewDayKey(now);
    const existing = await this.store.reviewOfTheDay(day);
    if (existing !== null) return this.render(existing.pickedFor, existing.reviewId, existing);

    const [rules, scaleMax] = await Promise.all([
      this.config.get('review.review_of_the_day'),
      this.config.get('review.rating_scale_max'),
    ]);

    const candidates = await this.store.reviewOfTheDayCandidates(
      {
        since: new Date(now.getTime() - rules.lookbackDays * DAY_MS),
        minLength: rules.minLength,
        minRating: rules.minRating,
        minHelpfulVotes: rules.minHelpfulVotes,
        requireMedia: rules.requireMedia,
      },
      CANDIDATE_LIMIT,
    );

    const picked = pickReviewOfTheDay(candidates, rules, day, now, scaleMax);
    if (picked === null) {
      // Not an error, and not worth a warning every night on a quiet
      // deployment: with `minLength` at 200 and a month's lookback, a new
      // install has nothing to pick for weeks.
      this.logger.log(`no review was eligible for ${day}`);
      return null;
    }

    const row = await this.store.saveReviewOfTheDay(day, picked.reviewId, picked.score);
    if (row === null) {
      // The `ON CONFLICT DO NOTHING` has no target, so it also swallows a
      // conflict on `review_id`: another process took this review for a
      // different day between the pool read and the insert. Today has no pick
      // and the next run draws again — which is right, because forcing one
      // would mean picking a review that has already had its day.
      this.logger.log(`the pick for ${day} was taken by another day; nothing written`);
      return null;
    }
    return this.render(row.pickedFor, row.reviewId, row);
  }

  /** The day's review, or null when nothing has been picked or the pick is gone. */
  async today(now: Date = new Date()): Promise<ReviewOfTheDayView | null> {
    const day = reviewDayKey(now);
    const row = await this.store.reviewOfTheDay(day);
    if (row === null) return null;
    return this.render(row.pickedFor, row.reviewId, row);
  }

  /**
   * Read the review back through `ReviewService`, so the day's review is
   * decorated exactly as the same review is on the entity's own page — replies
   * the caller may see, feedback tags, the lot. A `null` is a review that has
   * stopped being published since it was picked.
   */
  private async render(
    day: string,
    reviewId: string,
    row: { readonly score: string | null; readonly pickedAt: Date },
  ): Promise<ReviewOfTheDayView | null> {
    let view: ReviewView;
    try {
      view = await this.reviews.get(reviewId, null);
    } catch {
      // `get` refuses a review whose entity has stopped being visible, and
      // throws for one that is gone. Both are "there is no review of the day",
      // not an error: the picture the row points at has changed since it was
      // written, which is the price of storing the key rather than a copy.
      return null;
    }
    if (view.review.status !== 'published') return null;
    return {
      day,
      review: view,
      score: row.score === null ? null : Number(row.score),
      pickedAt: row.pickedAt,
    };
  }
}
