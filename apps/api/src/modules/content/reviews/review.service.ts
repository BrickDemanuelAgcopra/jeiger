/* oxlint-disable no-await-in-loop -- one catalogue read per feedback *kind*,
   of which there are at most two, and the second is skipped entirely when a
   review carries only `liked` tags. `Promise.all` over a two-element set buys
   nothing and would make the early exit harder to read. */
/**
 * Reviews across businesses, products, events and groups — `REV-1`, feature
 * map §16.
 *
 * ## One review per person per entity
 *
 * `POST /reviews/:entityType/:entityId` **upserts**: the first call creates,
 * every later one edits the same row. The database says so as well
 * (`reviews_author_key`), so two tabs racing produce a conflict rather than two
 * opinions, and the average stays an average over people.
 *
 * That is also what gives `HOME-3`'s masonry `rate` action somewhere to land:
 * tapping four stars and then five is a person changing their mind.
 *
 * ## Who may write one
 *
 * Anybody who can see the entity — `ContentSubjectRegistry.isVisible` — **and
 * is not its owner**, unless `review.self_review_allowed` says otherwise. A
 * business owner rating their own listing is the failure `REV-2`'s fake-review
 * detection exists to catch, and letting it in through the front door while
 * building a detector for the back one would be incoherent.
 *
 * ## Who may reply
 *
 * `ContentSubjectRegistry.canActAsOwner`, and the audience has to be one
 * `review.owner_reply_visibilities` allows. A **private** reply is readable by
 * its author, the review's author and a moderator, and by nobody else — which
 * is enforced when replies are attached to a review for a given viewer, not by
 * a filter each caller remembers.
 *
 * ## The aggregate moves in the same transaction as the review
 *
 * Every write path — create, edit, delete, moderate — ends with
 * `ReviewAggregateService.recompute` inside its own transaction, so a card
 * never reads an average that disagrees with the reviews under it. The row is
 * rebuilt rather than incremented, so a retried transaction cannot double a
 * rating.
 *
 * ## What is deliberately not here
 *
 * **No recommendation algorithm here.** P85c added one, and it is deliberately
 * not in this class: `ReviewRecommendationService` reads the findings
 * {@link ReviewService.scanText} already asked for and decides
 * `reviews.recommended` in its own transaction, after the write. **No Review of
 * the Day** either — `ReviewOfTheDayService` picks it nightly and this class
 * never looks at it. **No moderation model** — `review.review_required` is a
 * posture switch, not a classifier.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  FEEDBACK_ELIGIBLE_ENTITY_TYPES,
  REVIEW_CRITERIA,
  REVIEW_FEEDBACK_CATALOGS,
  reviewCriteriaRefusal,
  type ReviewCriteriaEligibility,
  type ReviewCriterion,
  type ReviewCriterionRating,
  type ReplyVisibility,
  type ReviewEntityType,
  type ReviewFeedbackKind,
  type ReviewFeedbackTag,
  type ReviewQuery,
  type ReviewSort,
  type ReviewStatus,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import type { Principal } from '../../identity/identity.types.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { CatalogService } from '../../taxonomy/catalogs/catalog.service.js';
import { MEDIA_LOOKUP, type MediaLookupPort } from '../media/media-lookup.port.js';
import { POLICY_SCAN, type PolicyScanPort } from '../../trust/policy/policy-scan.port.js';
import { ContentSubjectRegistry } from '../subjects/content-subject.registry.js';
import { ReviewRecommendationService } from './recognition/review-recommendation.service.js';
import { ReviewAggregateService } from './review-aggregate.service.js';
import { ReviewEvents } from './review.events.js';
import { ReviewVerificationRegistry } from './review-verification.registry.js';
import { ReviewNotFoundError, ReviewStore, type FeedbackTally } from './review.store.js';
import type { ReviewAggregateRow } from './entities/review-aggregate.entity.js';
import type { ReviewReplyRow } from './entities/review-thread.entity.js';
import type { ReviewRow } from './entities/review.entity.js';

/**
 * The page size a caller who names none gets.
 *
 * Not `DEFAULT_PAGE_SIZE` from `pagination.ts`: that one belongs to the cursor
 * envelope every *feed* uses, and a review list is offset-paged for the reason
 * `ReviewQuerySchema` records. They happen to be the same number today, and
 * sharing the constant would make a change to the masonry a change to this.
 */
export const DEFAULT_REVIEW_PAGE_SIZE = 20;

/** A refusal the controller turns into a status code. */
export class ReviewRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'forbidden' | 'invalid' | 'limit' | 'conflict',
    message: string,
  ) {
    super(message);
    this.name = 'ReviewRejectedError';
  }
}

/** One review as a reader sees it: the row, its visible replies and its tags. */
export interface ReviewView {
  readonly review: ReviewRow;
  readonly replies: readonly ReviewReplyRow[];
  readonly feedback: readonly ReviewFeedbackTag[];
  readonly votedHelpful: boolean;
  /** TASK-241g: the writer has a finished booking at the place reviewed. */
  readonly verifiedBooking?: boolean;
  /** TASK-243h: the sport's criteria the writer rated; absent with the flag off. */
  readonly criteria?: readonly ReviewCriterionRating[];
}

export interface ReviewPage {
  readonly items: readonly ReviewView[];
  readonly total: number;
}

export interface ReviewWriteInput {
  readonly rating: number;
  readonly text?: string | null | undefined;
  readonly mediaIds?: readonly string[] | undefined;
  readonly feedback?: readonly ReviewFeedbackTag[] | undefined;
  /** TASK-243h: replaces the rated criteria when sent; left out, they are kept. */
  readonly criteria?: readonly ReviewCriterionRating[] | undefined;
}

@Injectable()
export class ReviewService {
  private readonly logger = new Logger(ReviewService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: ReviewStore,
    private readonly aggregates: ReviewAggregateService,
    private readonly config: ConfigStore,
    private readonly subjects: ContentSubjectRegistry,
    private readonly catalog: CatalogService,
    private readonly notifications: NotificationsService,
    private readonly events: ReviewEvents,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
    /*
     * P85b · `TS-3`. `fake_review` is the detector §31 row 4 names for exactly
     * this row, and a review is where `scam` and `hate_harassment` are read by
     * strangers. `@Optional()` for `GroupApprovalService`'s reason: the indexer
     * builds review documents and has no `TrustModule`, and a required port
     * would make it fail to boot for a feature it never runs.
     */
    @Optional() @Inject(POLICY_SCAN) private readonly policy: PolicyScanPort | undefined,
    /*
     * P85c · `REV-2`. The second reader of the same findings, and `content`'s
     * own decision rather than `trust`'s. `@Optional()` for the reason above:
     * the indexer has no `POLICY_SCAN`, so it never scans and never needs this.
     */
    @Optional() private readonly recommendation?: ReviewRecommendationService,
    /** TASK-241g: who has verifiably booked the place. Absent: nobody is labelled. */
    @Optional() private readonly verifications?: ReviewVerificationRegistry,
    @Optional() private readonly flags?: FlagsService,
  ) {}

  /* --------------------------------------------------------------- reading */

  /**
   * One entity's reviews, filtered and sorted (feature map §16 row 2).
   *
   * The entity's visibility is checked first, so the review list of a draft
   * listing is a 404 rather than an empty page that confirms the id.
   */
  async list(
    entityType: ReviewEntityType,
    entityId: string,
    principal: Principal | null,
    query: ReviewQuery,
  ): Promise<ReviewPage> {
    await this.requireVisible(entityType, entityId, principal);

    const sort: ReviewSort = query.sort ?? (await this.config.get('review.default_sort'));
    const limit = query.limit ?? DEFAULT_REVIEW_PAGE_SIZE;
    const offset = query.offset ?? 0;

    const filter = {
      entityType,
      entityId,
      sort,
      minRating: query.minRating,
      maxRating: query.maxRating,
      hasText: query.hasText,
      hasMedia: query.hasMedia,
      recommended: query.recommended,
      // TASK-241g: honoured only while the label itself is on.
      verifiedOnly: query.verifiedOnly === true && (await this.verifiedOn()),
      feedbackKey: query.feedbackKey,
      limit,
      offset,
    };

    const [rows, total] = await Promise.all([this.store.list(filter), this.store.count(filter)]);
    return { items: await this.decorate(rows, principal), total };
  }

  /** One review, if the entity it is about is visible. */
  async get(reviewId: string, principal: Principal | null): Promise<ReviewView> {
    const review = await this.load(reviewId);
    await this.requireVisible(review.entityType, review.entityId, principal);
    const [view] = await this.decorate([review], principal);
    /* c8 ignore next -- `decorate` returns one view per row. */
    if (view === undefined) throw notFound(reviewId);
    return view;
  }

  /** The review this person wrote about this entity, or null. */
  async mine(
    entityType: ReviewEntityType,
    entityId: string,
    principal: Principal,
  ): Promise<ReviewView | null> {
    const row = await this.store.findByAuthor(entityType, entityId, principal.id);
    if (row === null) return null;
    const [view] = await this.decorate([row], principal);
    return view ?? null;
  }

  /** The displayable rating and count for one entity. */
  async summaryFor(
    entityType: ReviewEntityType,
    entityId: string,
    principal: Principal | null,
  ): Promise<{
    readonly aggregate: Awaited<ReturnType<ReviewAggregateService['aggregateFor']>>;
    readonly feedback: readonly FeedbackTally[];
  }> {
    await this.requireVisible(entityType, entityId, principal);
    const [aggregate, feedback] = await Promise.all([
      this.aggregates.aggregateFor(entityType, entityId),
      this.store.feedbackTally(entityType, entityId),
    ]);
    return { aggregate, feedback };
  }

  /* --------------------------------------------------------------- writing */

  /**
   * Write or edit this person's review of an entity.
   *
   * The upsert, and the four rules it applies in order: the entity must be
   * visible; the writer must not be its owner (unless configured otherwise);
   * the rating must be inside the configured scale; and the text, when there is
   * any, must be inside `review.min_length` and `review.max_length`.
   *
   * `review.edit_window_hours` closes editing after a while, when it is set.
   * The default is null — an author may always correct something they wrote
   * about a named business, which is the reversible direction.
   */
  async write(
    entityType: ReviewEntityType,
    entityId: string,
    principal: Principal,
    input: ReviewWriteInput,
    /** Where the writer is, for the policy scan's rules. `request.geo`, never a parameter. */
    country?: string | undefined,
  ): Promise<ReviewView> {
    await this.requireVisible(entityType, entityId, principal);
    await this.assertNotOwner(entityType, entityId, principal);
    await this.assertMayReview(entityType, entityId, principal);

    const [scaleMax, minLength, maxLength, mediaMax, reviewRequired, editWindow] =
      await Promise.all([
        this.config.get('review.rating_scale_max'),
        this.config.get('review.min_length'),
        this.config.get('review.max_length'),
        this.config.get('review.media_max'),
        this.config.get('review.review_required'),
        this.config.get('review.edit_window_hours'),
      ]);

    if (input.rating > scaleMax) {
      throw new ReviewRejectedError('invalid', `A rating is between 1 and ${scaleMax}.`);
    }
    // TASK-243h: the sport's criteria, refused before anything is written.
    const criteria = await this.acceptedCriteria(entityType, entityId, principal, input, scaleMax);

    const text = normaliseText(input.text, minLength, maxLength);
    const mediaIds = input.mediaIds ?? [];
    if (mediaIds.length > mediaMax) {
      throw new ReviewRejectedError(
        'limit',
        mediaMax === 0
          ? 'Photos on reviews are switched off here.'
          : `A review carries at most ${mediaMax} photos.`,
      );
    }
    const feedback = await this.validateFeedback(entityType, input.feedback ?? []);

    /** The row id on both paths, for the scan below; `created` only on a create. */
    let reviewId: string | null = null;

    const created = await this.dataSource.transaction(async (manager) => {
      const existing = await this.store.findByAuthor(entityType, entityId, principal.id, manager);

      if (existing !== null) {
        this.assertEditable(existing.createdAt, editWindow);
        await this.assertOwnsMedia(existing.id, mediaIds);

        await this.store.update(
          existing.id,
          {
            rating: input.rating,
            text,
            mediaIds,
            editedAt: new Date(),
            // An edited review re-enters moderation when the posture asks for
            // it. Editing past a review that was already approved is the
            // obvious way around a queue.
            ...(reviewRequired ? { status: 'pending' as ReviewStatus } : {}),
          },
          manager,
        );
        await this.store.setFeedback(existing.id, feedback, manager);
        await this.aggregates.recompute(entityType, entityId, manager);
        reviewId = existing.id;
        return null;
      }

      const review = await this.store.create(
        {
          entityType,
          entityId,
          userId: principal.id,
          rating: input.rating,
          text,
          mediaIds: [],
          status: reviewRequired ? 'pending' : 'published',
        },
        manager,
      );

      // The media is attached after the row exists, because ownership is
      // `(review, reviews.id)` and there is no id to own anything before the
      // insert. A create with photos is therefore: insert, verify, attach.
      await this.assertOwnsMedia(review.id, mediaIds);
      if (mediaIds.length > 0) await this.store.update(review.id, { mediaIds }, manager);

      await this.store.setFeedback(review.id, feedback, manager);
      await this.aggregates.recompute(entityType, entityId, manager);
      reviewId = review.id;
      return review;
    });

    if (created !== null) {
      await this.events.created(created);
      await this.announceNewReview(created, principal);
    }
    // TASK-241g: the "Verified booking" label, decided again on every write.
    if (reviewId !== null) {
      await this.recordVerification(entityType, entityId, principal.id, reviewId);
      if (criteria !== null) await this.recordCriteria(reviewId, criteria);
    }

    /*
     * The scan runs **after the write**, on both the create and the edit path.
     *
     * After, because the detectors need the review's id to open a case about
     * it — a scan with no subject can annotate and never file
     * (`PolicyScanSubject.subject`) — and because a review that failed to save
     * because a detector was unwell would be the blocking scan this design
     * refuses to be. The row is `published` or `pending` by then either way,
     * which is `moderation.media_review_required`'s decision and not this
     * one's.
     */
    await this.scanText(reviewId, entityType, entityId, text, country);

    const view = await this.mine(entityType, entityId, principal);
    /* c8 ignore next -- the row was just written. */
    if (view === null) throw notFound(entityId);
    return view;
  }

  /**
   * Hand the review's text to `POLICY_SCAN` (P85b · `TS-3`).
   *
   * The id and the text come **out of the transaction that wrote them** rather
   * than from a second read: a review write must not cost an extra `SELECT` on
   * every submission for a feature that is off by default.
   *
   * The country is the **writer's**, from `request.geo`. Without it a
   * `countries` targeting on `trust_detectors` would resolve the flag off for
   * every review — so a deployment excluding one jurisdiction would silently
   * stop scanning reviews everywhere, while still scanning profiles.
   *
   * Never throws: the scan's own contract is that it answers no findings rather
   * than failing, and this catch is the second belt — a review somebody spent
   * five minutes writing must not 500 because a detector did.
   *
   * The findings are not stored on the review row. A business's reviews have no
   * approval queue to annotate — `review.review_required` sends them to the
   * media-style moderation queue, which reads `status` — so the act that
   * matters in `modules/trust` is the **case**, which
   * `trust.detector_thresholds` opens and which a moderator sees beside every
   * other report about that review.
   *
   * **P85c reads the same findings** and hands them to
   * `ReviewRecommendationService`, which is `content`'s own decision about
   * `reviews.recommended` — one scan, two readers, and no second model call.
   * That service never throws and writes nothing while
   * `review.recommendation_thresholds` is unset, which is the shipped state.
   */
  private async scanText(
    reviewId: string | null,
    entityType: ReviewEntityType,
    entityId: string,
    text: string | null,
    country: string | undefined,
  ): Promise<void> {
    if (this.policy === undefined || reviewId === null) return;
    if (text === null || text.trim().length === 0) return;

    const context = country === undefined ? {} : { region: country };
    try {
      const result = await this.policy.scan(
        {
          surface: 'review',
          fields: { text },
          subject: { entityType: 'review', entityId: reviewId },
        },
        context,
      );
      if (this.recommendation !== undefined) {
        await this.recommendation.applyScan({ reviewId, entityType, entityId }, result, context);
      }
    } catch (error) {
      this.logger.warn(
        `the policy scan of review ${reviewId} could not run: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * The author's own delete.
   *
   * A real delete, not a `removed` status: somebody withdrawing their opinion
   * is not a moderation outcome, and keeping the text would be keeping personal
   * data they asked to be rid of. A moderator's removal is
   * {@link ReviewService.moderate} and keeps the row so `TS-1`'s appeal has
   * something to point at.
   */
  async remove(reviewId: string, principal: Principal): Promise<void> {
    const review = await this.load(reviewId);
    if (review.userId !== principal.id) {
      throw new ReviewRejectedError('forbidden', 'Only its author can delete a review.');
    }

    await this.dataSource.transaction(async (manager) => {
      await this.store.delete(reviewId, manager);
      await this.aggregates.recompute(review.entityType, review.entityId, manager);
    });
  }

  /* --------------------------------------------------------------- voting */

  /**
   * Find a review helpful, or take it back.
   *
   * A person may not vote on their own review — a counter somebody can move for
   * themselves is a ranking signal they can manufacture, and `default` sorting
   * is helpful votes first.
   *
   * `review.helpful_vote_withdrawable` decides whether the second half exists.
   */
  async vote(reviewId: string, principal: Principal, helpful: boolean): Promise<number> {
    const review = await this.load(reviewId);
    await this.requireVisible(review.entityType, review.entityId, principal);

    if (review.userId === principal.id) {
      throw new ReviewRejectedError('forbidden', 'You cannot vote on your own review.');
    }

    if (!helpful && !(await this.config.get('review.helpful_vote_withdrawable'))) {
      throw new ReviewRejectedError('forbidden', 'A helpful vote cannot be taken back here.');
    }

    return this.dataSource.transaction(async (manager) =>
      helpful
        ? this.store.addVote(reviewId, principal.id, manager)
        : this.store.removeVote(reviewId, principal.id, manager),
    );
  }

  /* -------------------------------------------------------------- replying */

  /**
   * Reply as the entity's owner (feature map §16).
   *
   * Three gates: the principal must be able to act as the owner, the audience
   * must be one `review.owner_reply_visibilities` allows, and the owner must
   * not already have used up `review.replies_per_review`.
   */
  async reply(
    reviewId: string,
    principal: Principal,
    input: { readonly visibility: ReplyVisibility; readonly body: string },
  ): Promise<ReviewReplyRow> {
    const review = await this.load(reviewId);

    if (!(await this.subjects.canActAsOwner(review.entityType, review.entityId, principal))) {
      throw new ReviewRejectedError(
        'forbidden',
        'Only the owner of what was reviewed can reply to a review of it.',
      );
    }

    const [allowed, perReview] = await Promise.all([
      this.config.get('review.owner_reply_visibilities'),
      this.config.get('review.replies_per_review'),
    ]);
    if (!allowed.includes(input.visibility)) {
      throw new ReviewRejectedError(
        'forbidden',
        `${input.visibility === 'public' ? 'Public' : 'Private'} replies are switched off here.`,
      );
    }

    const reply = await this.dataSource.transaction(async (manager) => {
      const already = await this.store.countRepliesBy(reviewId, principal.id, manager);
      if (already >= perReview) {
        throw new ReviewRejectedError(
          'limit',
          `You have already replied to this review ${perReview === 1 ? 'once' : `${perReview} times`}.`,
        );
      }
      return this.store.createReply(
        { reviewId, authorId: principal.id, visibility: input.visibility, body: input.body.trim() },
        manager,
      );
    });

    await this.announceReply(review, reply);
    return reply;
  }

  /** Edit a reply. Its author only, and the audience cannot change. */
  async editReply(replyId: string, principal: Principal, body: string): Promise<ReviewReplyRow> {
    const reply = await this.store.replyById(replyId);
    if (reply === null) throw new ReviewRejectedError('not_found', 'No such reply.');
    if (reply.authorId !== principal.id) {
      throw new ReviewRejectedError('forbidden', 'Only its author can edit a reply.');
    }

    const window = await this.config.get('review.reply_edit_window_hours');
    this.assertEditable(reply.createdAt, window);

    return this.dataSource.transaction(async (manager) =>
      this.store.updateReply(replyId, body.trim(), manager),
    );
  }

  /** Delete a reply. Its author only. */
  async deleteReply(replyId: string, principal: Principal): Promise<void> {
    const reply = await this.store.replyById(replyId);
    if (reply === null) throw new ReviewRejectedError('not_found', 'No such reply.');
    if (reply.authorId !== principal.id) {
      throw new ReviewRejectedError('forbidden', 'Only its author can delete a reply.');
    }
    await this.dataSource.transaction(async (manager) => this.store.deleteReply(replyId, manager));
  }

  /* --------------------------------------------------------------- reports */

  /**
   * Report a review or one of its replies (feature map §16).
   *
   * P25 owns the case; this is the raw report, and reporting the same thing
   * twice refreshes it rather than adding a second queue item.
   */
  async report(
    reviewId: string,
    principal: Principal,
    input: {
      readonly replyId?: string | null | undefined;
      readonly reason: string;
      readonly detail?: string | null | undefined;
    },
  ): Promise<void> {
    const review = await this.load(reviewId);
    await this.requireVisible(review.entityType, review.entityId, principal);

    if (input.replyId != null) {
      const reply = await this.store.replyById(input.replyId);
      if (reply === null || reply.reviewId !== reviewId) {
        throw new ReviewRejectedError('not_found', 'No such reply on this review.');
      }
    }

    await this.store.upsertReport({
      reviewId,
      replyId: input.replyId ?? null,
      reporterId: principal.id,
      reason: input.reason,
      detail: input.detail ?? null,
    });
  }

  /* ------------------------------------------------------------ moderation */

  /**
   * A moderator's decision. Called from the admin controller, which is where
   * the permission and the audit row live.
   *
   * The row is kept whatever the outcome, so `TS-1`'s appeal has something to
   * point at, and the aggregate is rebuilt in the same transaction so a removed
   * review stops counting the moment it stops being visible.
   */
  async moderate(
    reviewId: string,
    moderatorId: string,
    decision: { readonly status: ReviewStatus; readonly note: string | null },
    manager: EntityManager,
  ): Promise<ReviewRow> {
    const review = await this.store.require(reviewId, manager);
    const updated = await this.store.update(
      reviewId,
      {
        status: decision.status,
        moderationNote: decision.note,
        moderatedBy: moderatorId,
        moderatedAt: new Date(),
      },
      manager,
    );
    await this.aggregates.recompute(review.entityType, review.entityId, manager);
    return updated;
  }

  /* ------------------------------------------------------------- internals */

  /**
   * Attach the replies this viewer may see, the tags, and their own vote.
   *
   * The private-reply rule is applied **here**, once, rather than by each
   * caller: a private reply reaches its author, the review's author and a
   * moderator, and nobody else. Doing it per call site is how one endpoint
   * eventually leaks one.
   */
  private async decorate(
    rows: readonly ReviewRow[],
    principal: Principal | null,
  ): Promise<ReviewView[]> {
    if (rows.length === 0) return [];

    const ids = rows.map((row) => row.id);
    const [replies, feedback, voted, verified, rated] = await Promise.all([
      this.store.listReplies(ids),
      this.store.listFeedback(ids),
      principal === null
        ? Promise.resolve(new Set<string>())
        : this.store.votedAmong(ids, principal.id),
      this.verifiedAmong(ids),
      this.criteriaAmong(ids),
    ]);

    const repliesByReview = new Map<string, ReviewReplyRow[]>();
    for (const reply of replies) {
      const list = repliesByReview.get(reply.reviewId) ?? [];
      list.push(reply);
      repliesByReview.set(reply.reviewId, list);
    }

    const tagsByReview = new Map<string, ReviewFeedbackTag[]>();
    for (const tag of feedback) {
      const list = tagsByReview.get(tag.reviewId) ?? [];
      list.push({ kind: tag.kind, key: tag.key });
      tagsByReview.set(tag.reviewId, list);
    }

    return rows.map((review) => ({
      review,
      replies: (repliesByReview.get(review.id) ?? []).filter((reply) =>
        canSeeReply(reply, review, principal),
      ),
      feedback: tagsByReview.get(review.id) ?? [],
      votedHelpful: voted.has(review.id),
      ...(verified === null ? {} : { verifiedBooking: verified.has(review.id) }),
      ...(rated === null ? {} : { criteria: rated.get(review.id) ?? [] }),
    }));
  }

  /*
   * ------------------------------------- sport review criteria (TASK-243h)
   */

  private async criteriaOn(): Promise<boolean> {
    try {
      return (await this.flags?.isOn('reviews_sport_criteria')) ?? false;
    } catch {
      return false;
    }
  }

  /**
   * What this writer may rate here. Only a business carries criteria — an
   * organizer is reviewed as an event or a group, whose reviews never take a
   * venue's criteria — and only the booking source decides which.
   */
  async criteriaEligibility(
    entityType: ReviewEntityType,
    entityId: string,
    principal: Principal,
    now: Date = new Date(),
  ): Promise<ReviewCriteriaEligibility> {
    const none: ReviewCriteriaEligibility = { criteria: [], played: false };
    if (entityType !== 'business' || !(await this.criteriaOn())) return none;
    await this.requireVisible(entityType, entityId, principal);
    return (await this.verifications?.criteriaFor(entityType, principal.id, entityId, now)) ?? none;
  }

  /** The ratings to store (null: leave them as they are), or a refusal. */
  private async acceptedCriteria(
    entityType: ReviewEntityType,
    entityId: string,
    principal: Principal,
    input: ReviewWriteInput,
    scaleMax: number,
  ): Promise<readonly ReviewCriterionRating[] | null> {
    if (input.criteria === undefined) return null;
    if (!(await this.criteriaOn())) {
      if (input.criteria.length === 0) return null;
      throw new ReviewRejectedError('invalid', 'Rating criteria are not offered here.');
    }
    if (input.criteria.length === 0) return [];
    const eligible = await this.criteriaEligibility(entityType, entityId, principal);
    const refusal = reviewCriteriaRefusal(input.criteria, eligible.criteria);
    if (refusal !== null) throw new ReviewRejectedError('invalid', refusal);
    if (input.criteria.some((rated) => rated.rating > scaleMax)) {
      throw new ReviewRejectedError('invalid', `A rating is between 1 and ${scaleMax}.`);
    }
    return input.criteria;
  }

  /** Replace this review's rated criteria. */
  private async recordCriteria(
    reviewId: string,
    criteria: readonly ReviewCriterionRating[],
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.query(`DELETE FROM review_criteria_ratings WHERE review_id = $1`, [reviewId]);
      if (criteria.length === 0) return;
      await manager.query(
        `INSERT INTO review_criteria_ratings (review_id, criterion, rating)
         SELECT $1, c.criterion, c.rating
           FROM unnest($2::text[], $3::smallint[]) AS c (criterion, rating)`,
        [reviewId, criteria.map((rated) => rated.key), criteria.map((rated) => rated.rating)],
      );
    });
  }

  /** The rated criteria of each review among `ids`; null with the flag off (no field). */
  private async criteriaAmong(
    ids: readonly string[],
  ): Promise<Map<string, ReviewCriterionRating[]> | null> {
    if (!(await this.criteriaOn())) return null;
    const rows = await this.dataSource.query<
      { review_id: string; criterion: ReviewCriterion; rating: number }[]
    >(
      `SELECT review_id, criterion, rating FROM review_criteria_ratings
        WHERE review_id = ANY($1::uuid[])`,
      [[...ids]],
    );
    const out = new Map<string, ReviewCriterionRating[]>();
    for (const row of rows) {
      const list = out.get(row.review_id) ?? [];
      list.push({ key: row.criterion, rating: Number(row.rating) });
      out.set(row.review_id, list);
    }
    for (const list of out.values()) {
      list.sort((a, b) => REVIEW_CRITERIA.indexOf(a.key) - REVIEW_CRITERIA.indexOf(b.key));
    }
    return out;
  }

  /*
   * ------------------------------------------- verified bookings (TASK-241g)
   */

  private async verifiedOn(): Promise<boolean> {
    try {
      return (await this.flags?.isOn('reviews_verified_booking')) ?? false;
    } catch {
      return false;
    }
  }

  /** The reviews among `ids` that carry the label; null with the flag off (no field). */
  private async verifiedAmong(ids: readonly string[]): Promise<Set<string> | null> {
    if (!(await this.verifiedOn())) return null;
    const rows = await this.dataSource.query<{ review_id: string }[]>(
      `SELECT review_id FROM review_verified_bookings WHERE review_id = ANY($1::uuid[])`,
      [[...ids]],
    );
    return new Set(rows.map((row) => row.review_id));
  }

  /** Write or clear the label for this review, from the booking source's answer now. */
  private async recordVerification(
    entityType: ReviewEntityType,
    entityId: string,
    userId: string,
    reviewId: string,
  ): Promise<void> {
    if (this.verifications === undefined || !(await this.verifiedOn())) return;
    const bookingId = await this.verifications.verifiedBookingFor(
      entityType,
      userId,
      entityId,
      new Date(),
    );
    if (bookingId === null) {
      await this.dataSource.query(`DELETE FROM review_verified_bookings WHERE review_id = $1`, [
        reviewId,
      ]);
      return;
    }
    await this.dataSource.query(
      `INSERT INTO review_verified_bookings (review_id, booking_id) VALUES ($1, $2)
       ON CONFLICT (review_id) DO UPDATE SET booking_id = EXCLUDED.booking_id`,
      [reviewId, bookingId],
    );
  }

  private async load(reviewId: string): Promise<ReviewRow> {
    try {
      return await this.store.require(reviewId);
    } catch (error) {
      if (error instanceof ReviewNotFoundError) throw notFound(reviewId);
      /* c8 ignore next -- the store throws nothing else. */
      throw error;
    }
  }

  private async requireVisible(
    entityType: ReviewEntityType,
    entityId: string,
    principal: Principal | null,
  ): Promise<void> {
    if (!(await this.subjects.isVisible(entityType, entityId, principal))) {
      throw new ReviewRejectedError('not_found', 'There is nothing to review at that id.');
    }
  }

  /** `review.self_review_allowed` — see the file header. */
  private async assertNotOwner(
    entityType: ReviewEntityType,
    entityId: string,
    principal: Principal,
  ): Promise<void> {
    if (await this.config.get('review.self_review_allowed')) return;
    if (await this.subjects.canActAsOwner(entityType, entityId, principal)) {
      throw new ReviewRejectedError('forbidden', 'You cannot review something you manage.');
    }
  }

  /**
   * P50 · The owning module's own rule — for an event, the `event_reviews`
   * flag and attendance. Applied to an edit as well as a first review, so a
   * review written before the flag was turned off cannot be rewritten after.
   */
  private async assertMayReview(
    entityType: ReviewEntityType,
    entityId: string,
    principal: Principal,
  ): Promise<void> {
    // TASK-241g: `review.business_verified_only` (off) keeps business reviews to
    // writers with a finished booking there.
    if (entityType === 'business' && (await this.verifiedOn())) {
      const only = await this.config.get('review.business_verified_only');
      const booking = only
        ? await this.verifications?.verifiedBookingFor(
            'business',
            principal.id,
            entityId,
            new Date(),
          )
        : 'not asked';
      if (booking == null) {
        throw new ReviewRejectedError(
          'forbidden',
          'Reviews of this place are from people who booked it through JEIGER.',
        );
      }
    }
    const eligibility = await this.subjects.mayReview(entityType, entityId, principal);
    if (!eligibility.allowed) {
      throw new ReviewRejectedError(
        'forbidden',
        `This cannot be reviewed by you now (${eligibility.reason ?? 'not allowed'}).`,
      );
    }
  }

  /**
   * `review.edit_window_hours` / `review.reply_edit_window_hours`.
   *
   * `null` means always, which is the shipped default.
   */
  private assertEditable(createdAt: Date, windowHours: number | null): void {
    if (windowHours === null) return;
    const closes = createdAt.getTime() + windowHours * 3_600_000;
    if (Date.now() > closes) {
      throw new ReviewRejectedError(
        'forbidden',
        `That can no longer be edited. The window is ${windowHours} hours.`,
      );
    }
  }

  /**
   * Every media id must already belong to this review.
   *
   * The same rule `ProductService` applies to a product's images: a client
   * uploads to `(review, <id>)` and then names the ids in order, and this is
   * what stops it naming somebody else's photo — which would put a stranger's
   * image on a review with their name nowhere near it.
   */
  private async assertOwnsMedia(reviewId: string, mediaIds: readonly string[]): Promise<void> {
    if (mediaIds.length === 0) return;

    const owned = await this.media.mediaIdsFor('review', reviewId);
    const set = new Set(owned);
    for (const id of mediaIds) {
      if (!set.has(id)) {
        throw new ReviewRejectedError('invalid', 'One of those photos is not on this review.');
      }
    }
  }

  /**
   * Feedback tags must be catalogued, and only where §16 puts them.
   *
   * Both catalogues ship empty, so on a fresh platform the only legal value is
   * no tags at all — which is the honest state: an administrator has not
   * written the vocabulary. That is why the check is against `catalog_items`
   * rather than against a list in code.
   */
  private async validateFeedback(
    entityType: ReviewEntityType,
    tags: readonly ReviewFeedbackTag[],
  ): Promise<ReviewFeedbackTag[]> {
    if (tags.length === 0) return [];

    if (!FEEDBACK_ELIGIBLE_ENTITY_TYPES.includes(entityType)) {
      throw new ReviewRejectedError(
        'invalid',
        'Feedback categories are for reviews of events and groups.',
      );
    }

    // One read per *catalogue*, not per tag: a review carries a handful of tags
    // from at most two lists, and `CatalogService.items` is the interface
    // `profile-value.service.ts` already validates option keys through.
    const known = new Map<ReviewFeedbackKind, Set<string>>();
    for (const kind of new Set(tags.map((tag) => tag.kind))) {
      const items = await this.catalog.items(REVIEW_FEEDBACK_CATALOGS[kind]);
      known.set(kind, new Set(items.map((item) => item.key)));
    }

    for (const tag of tags) {
      if (!known.get(tag.kind)?.has(tag.key)) {
        throw new ReviewRejectedError('invalid', `"${tag.key}" is not one of the categories here.`);
      }
    }

    // Deduplicated: the same tag twice is one tag, and the primary key would
    // refuse the second anyway.
    const seen = new Set<string>();
    return tags.filter((tag) => {
      const key = `${tag.kind}:${tag.key}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /**
   * Tell the entity's owner. Best-effort, and never fails the review.
   *
   * The review is already committed, so a notification that could not be
   * enqueued costs a business finding out later rather than a review that was
   * refused. `NotificationsService` enqueues and returns; nothing here waits on
   * a provider.
   *
   * There is no recipient resolution here on purpose: `modules/content` cannot
   * know who owns a business. The **entity's own module** is asked for a name,
   * and the recipients are resolved by the notification engine from the
   * `review.created` event's consumers when P44 builds the business inbox. For
   * now the trigger is fired with the review's subject and no recipient when
   * nothing can name one, which the engine records as a refusal with a reason —
   * so "why did this business not get it?" is answerable.
   */
  private async announceNewReview(review: ReviewRow, reviewer: Principal): Promise<void> {
    try {
      const entityName = await this.subjects.displayName(review.entityType, review.entityId);
      const scaleMax = await this.config.get('review.rating_scale_max');

      await this.notifications.trigger({
        templateKey: 'reviews_content.new_review',
        recipients: await this.ownerRecipients(review),
        variables: {
          entityName: entityName ?? 'your listing',
          reviewerName: reviewer.id,
          rating: `${review.rating}/${scaleMax}`,
          reviewUrl: `/reviews/${review.id}`,
        },
        idempotencyKey: `review-created:${review.id}`,
      });
    } catch (error) {
      this.logger.warn(
        `could not enqueue the new-review notification for ${review.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** Tell the reviewer that the owner answered. */
  private async announceReply(review: ReviewRow, reply: ReviewReplyRow): Promise<void> {
    try {
      const entityName = await this.subjects.displayName(review.entityType, review.entityId);
      await this.notifications.trigger({
        templateKey: 'reviews_content.reply',
        recipients: [{ userId: review.userId }],
        variables: {
          entityName: entityName ?? 'a place you reviewed',
          reviewUrl: `/reviews/${review.id}`,
        },
        idempotencyKey: `review-reply:${reply.id}`,
      });
    } catch (error) {
      this.logger.warn(
        `could not enqueue the reply notification for ${reply.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * Who to tell about a new review.
   *
   * Empty today, and that is the honest answer rather than a stub:
   * `ContentSubjectRegistry` answers *whether* a principal may act as an
   * entity's owner and cannot enumerate who they are — asking it to would mean
   * `modules/content` holding a list of every module's team model. P44 builds
   * the business inbox and owns the fan-out; until then the trigger is fired
   * with no recipients, which `NotificationsService` records as a
   * `notification_log` line rather than a silent nothing. PRD §12 question 74.
   */
  private async ownerRecipients(review: ReviewRow): Promise<[]> {
    void review;
    return [];
  }
}

/**
 * Can this viewer see this reply?
 *
 * A public reply is part of the thread. A private one reaches its author and
 * the review's author, and nobody else — the moderator's view is the admin
 * controller, which reads the store directly.
 */
export function canSeeReply(
  reply: ReviewReplyRow,
  review: ReviewRow,
  principal: Principal | null,
): boolean {
  if (reply.visibility === 'public') return true;
  if (principal === null) return false;
  return principal.id === reply.authorId || principal.id === review.userId;
}

function notFound(id: string): ReviewRejectedError {
  return new ReviewRejectedError('not_found', `No review ${id}.`);
}

/**
 * Trim, and apply `review.min_length` / `review.max_length` — but only when
 * there are words.
 *
 * A rating with no text is not a review whose body is too short; `HOME-3`'s
 * masonry card sends exactly that, and a minimum that refused it would make the
 * star icon dead. See `packages/contracts/src/reviews.ts`.
 */
export function normaliseText(
  text: string | null | undefined,
  minLength: number,
  maxLength: number,
): string | null {
  if (text === null || text === undefined) return null;
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;

  if (trimmed.length < minLength) {
    throw new ReviewRejectedError(
      'invalid',
      `A written review is at least ${minLength} characters.`,
    );
  }
  if (trimmed.length > maxLength) {
    throw new ReviewRejectedError(
      'invalid',
      `A written review is at most ${maxLength} characters.`,
    );
  }
  return trimmed;
}

/** Re-exported so the admin controller can render the raw row. */
export type { ReviewAggregateRow };
