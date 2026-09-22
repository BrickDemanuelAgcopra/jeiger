/**
 * The review moderation queue — feature map §16's Super Admin column, §31.
 *
 * Four things and no more: read the queue, act on one review, decide its
 * recommendation (P85c), and see the raw aggregate behind an entity's
 * displayed rating.
 *
 * The third is the one worth explaining. Everywhere else the display threshold
 * is applied before a caller sees anything — `REVIEW_AGGREGATE_LOOKUP` has no
 * method that answers a raw average, so nothing can accidentally render one.
 * The console is the exception on purpose: its job is to see *what the
 * threshold is withholding*, and an operator asking "why does this business
 * show no rating" needs the count and the histogram to answer it.
 *
 * **Every route carries `@AdminOnly()` *and* names its permission.**
 * `@AdminOnly()` alone is sixteen roles wide, and the Read-only Auditor is
 * derived as every internal permission whose `mutating` flag is false — so a
 * mutating route gated only by "somebody who works here" is a route the auditor
 * can reach. `test/admin-routes.e2e.test.ts` sweeps the shipped router for it.
 *
 * `permission.review.moderate` is the key feature map §38's "Review Moderator"
 * role already carries; nothing new is invented here.
 *
 * The decision writes `admin_audit` **inside the same transaction** as the
 * status change and the aggregate recomputation, so the record and the change
 * commit or roll back together.
 */

import { Body, Controller, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AuditService } from '../../config/audit.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AdminAggregateResponse,
  AdminReviewListResponse,
  AdminReviewQueryDto,
  AdminReviewResponse,
  ModerateReviewDto,
  ReviewEntityParamDto,
  ReviewIdParamDto,
  ReviewResponse,
  SetRecommendationDto,
} from './dto/review.dto.js';
import { ReviewAggregateService } from './review-aggregate.service.js';
import { ReviewService } from './review.service.js';
import { ReviewStore } from './review.store.js';
import type { ReviewRow } from './entities/review.entity.js';

@ApiTags('admin-reviews')
@Controller({ path: 'admin/reviews', version: '1' })
@AdminOnly()
export class AdminReviewsController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: ReviewStore,
    private readonly reviews: ReviewService,
    private readonly aggregates: ReviewAggregateService,
    private readonly audit: AuditService,
  ) {}

  /**
   * The queue. `pending` by default, because that is the one somebody is
   * waiting on; `removed` is the appeal list and `published` is everything.
   *
   * P55 adds `?entityType=`, which is what §40's *Groups ▸ Group Reviews* is:
   * the same queue and the same `permission.review.moderate`, narrowed to one
   * kind of subject.
   */
  @Get()
  @RequiresPermission('permission.review.moderate')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reviews by status, oldest first.' })
  @ApiOkResponse({ type: AdminReviewListResponse })
  async list(@Query() query: AdminReviewQueryDto): Promise<AdminReviewListResponse> {
    const rows = await this.store.listByStatus(
      query.status ?? 'pending',
      query.limit ?? 50,
      query.offset ?? 0,
      query.entityType,
    );
    // No replies, no votes and no threshold: the queue is about the review's
    // own text and rating, and decorating it would be three more queries per
    // page for information a moderator is not deciding from.
    return { items: rows.map(toAdminReviewResponse), total: rows.length };
  }

  /**
   * The raw aggregate for one entity, beside what the threshold shows.
   *
   * A read, so the Read-only Auditor may reach it — which is right: seeing why
   * a rating is withheld changes nothing.
   */
  @Get('aggregates/:entityType/:entityId')
  @RequiresPermission('permission.review.moderate')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'The stored aggregate for one entity, and what the display threshold makes of it.',
  })
  @ApiOkResponse({ type: AdminAggregateResponse })
  async aggregate(@Param() params: ReviewEntityParamDto): Promise<AdminAggregateResponse> {
    const { raw, visible } = await this.aggregates.detailFor(params.entityType, params.entityId);
    return {
      ratingSum: raw?.ratingSum ?? null,
      reviewCount: raw?.reviewCount ?? null,
      histogram: raw?.histogram ?? null,
      recommendedCount: raw?.recommendedCount ?? null,
      visible,
    };
  }

  /**
   * Publish, hold or remove one review.
   *
   * The row is kept whatever the outcome, so `TS-1`'s appeal has something to
   * point at, and the aggregate is rebuilt in the same transaction so a removed
   * review stops counting the moment it stops being visible.
   */
  @Post(':reviewId/moderate')
  @RequiresPermission('permission.review.moderate')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Publish, hold or remove a review.' })
  @ApiOkResponse({ type: ReviewResponse })
  async moderate(
    @CurrentUser() principal: Principal,
    @Param() params: ReviewIdParamDto,
    @Body() body: ModerateReviewDto,
  ): Promise<ReviewResponse> {
    return this.dataSource.transaction(async (manager) => {
      const before = await this.store.findById(params.reviewId, manager);
      if (before === null) throw new NotFoundException('No such review.');

      const after = await this.reviews.moderate(
        params.reviewId,
        principal.id,
        { status: body.status, note: body.note ?? null },
        manager,
      );

      await this.audit.record(
        {
          actorId: principal.id,
          action: 'review.moderate',
          entityType: 'review',
          entityId: after.id,
          before: { status: before.status, moderationNote: before.moderationNote },
          after: { status: after.status, moderationNote: after.moderationNote },
        },
        manager,
      );

      return toAdminReviewResponse(after);
    });
  }

  /**
   * `REV-2` · P85c — a moderator's decision on one review's recommendation.
   *
   * Separate from `moderate` because the two answer different questions and
   * the same person does not always answer both: `moderate` decides whether a
   * review is **published**, this decides whether it is **recommended**. A
   * review can be published and not recommended, which is the entire point of
   * the split; folding them into one call would make "put this back on the
   * recommended list" look like a publication decision in `admin_audit`.
   *
   * It writes `recommendation_decided_by`, which is what takes the row out of
   * the detector's reach for good — so the audit row is the only record of who
   * settled it, and it is written inside the same transaction as the change.
   */
  @Post(':reviewId/recommendation')
  @RequiresPermission('permission.review.moderate')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Decide whether a review is recommended, overruling the detector for good.',
  })
  @ApiOkResponse({ type: AdminReviewResponse })
  async recommendation(
    @CurrentUser() principal: Principal,
    @Param() params: ReviewIdParamDto,
    @Body() body: SetRecommendationDto,
  ): Promise<AdminReviewResponse> {
    return this.dataSource.transaction(async (manager) => {
      const before = await this.store.findById(params.reviewId, manager);
      if (before === null) throw new NotFoundException('No such review.');

      const after = await this.store.setModeratedRecommendation(
        params.reviewId,
        body.recommended,
        principal.id,
        manager,
      );
      // In the same transaction as the row: `recommended_count` is
      // `count(*) FILTER (WHERE recommended)`, so the tally and the row it
      // counts commit or roll back together.
      await this.aggregates.recompute(after.entityType, after.entityId, manager);

      await this.audit.record(
        {
          actorId: principal.id,
          action: 'review.recommendation',
          entityType: 'review',
          entityId: after.id,
          before: {
            recommended: before.recommended,
            recommendationKind: before.recommendationKind,
            recommendationDecidedBy: before.recommendationDecidedBy,
          },
          after: {
            recommended: after.recommended,
            recommendationKind: after.recommendationKind,
            recommendationDecidedBy: after.recommendationDecidedBy,
            // `AuditRecord` has no `reason` field — it lives in `after`, as
            // `BadgeService`'s grant and revoke rows do.
            reason: body.reason,
          },
        },
        manager,
      );

      return toAdminReviewResponse(after);
    });
  }
}

/**
 * The moderator's view of a review.
 *
 * The same shape the consumer surface answers with, so one client type covers
 * both, with the fields a queue does not compute left empty rather than faked:
 * `votedHelpful` is false because a moderator is not voting, and `replies` and
 * `feedback` are empty because the queue does not load them.
 */
export function toAdminReviewResponse(review: ReviewRow): AdminReviewResponse {
  return {
    recommendation: {
      recommended: review.recommended,
      kind: review.recommendationKind,
      score: review.recommendationScore === null ? null : Number(review.recommendationScore),
      decidedBy: review.recommendationDecidedBy,
      decidedAt: review.recommendationDecidedAt?.toISOString() ?? null,
    },
    id: review.id,
    entityType: review.entityType,
    entityId: review.entityId,
    userId: review.userId,
    rating: review.rating,
    text: review.text,
    mediaIds: review.mediaIds,
    status: review.status,
    recommended: review.recommended,
    helpfulCount: review.helpfulCount,
    votedHelpful: false,
    feedback: [],
    replies: [],
    createdAt: review.createdAt.toISOString(),
    updatedAt: review.updatedAt.toISOString(),
    editedAt: review.editedAt?.toISOString() ?? null,
  };
}
