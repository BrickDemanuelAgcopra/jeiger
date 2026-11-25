/**
 * Request and response shapes for the reviews surface (`REV-1`).
 *
 * Four things are absent from every request DTO and each absence is a decision:
 *
 * - **`status`.** A client that could set it would be a client that could
 *   publish past `review.review_required`.
 * - **`recommended`.** `REV-2`'s split is the platform's assessment, not the
 *   author's claim.
 * - **`helpfulCount`.** It is counted from `review_votes`.
 * - **`userId`.** It is the authenticated principal, always.
 *
 * The length and rating bounds are the *schema* ceilings from
 * `@jeiger/contracts`; `review.min_length`, `review.max_length` and
 * `review.rating_scale_max` are administrators' rules and are checked in the
 * service, where a config read is possible. A DTO that hard-coded the
 * configured numbers would need a deploy to change them.
 */

import {
  RATING_CEILING,
  RATING_FLOOR,
  REPLY_TEXT_CEILING,
  REPLY_VISIBILITIES,
  REVIEW_CRITERIA,
  REVIEW_ENTITY_TYPES,
  REVIEW_FEEDBACK_KINDS,
  REVIEW_SORTS,
  REVIEW_STATUSES,
  REVIEW_TEXT_CEILING,
  type ReplyVisibility,
  type ReviewCriterion,
  type ReviewEntityType,
  type ReviewFeedbackKind,
  type ReviewSort,
  type ReviewStatus,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

/** A `catalog_items` / `report_reasons` key, matched here as well as in zod. */
const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]*$/u;

export class ReviewEntityParamDto {
  @ApiProperty({ enum: REVIEW_ENTITY_TYPES })
  @IsIn(REVIEW_ENTITY_TYPES)
  entityType!: ReviewEntityType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  entityId!: string;
}

export class ReviewIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  reviewId!: string;
}

export class ReplyIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  replyId!: string;
}

export class FeedbackTagDto {
  @ApiProperty({ enum: REVIEW_FEEDBACK_KINDS })
  @IsIn(REVIEW_FEEDBACK_KINDS)
  kind!: ReviewFeedbackKind;

  @ApiProperty({
    maxLength: 100,
    description:
      'A review_liked / review_went_wrong catalogue key. Both catalogues ship empty; the vocabulary is a Super Admin decision (feature map §16).',
  })
  @IsString()
  @Length(1, 100)
  @Matches(KEY_PATTERN)
  key!: string;
}

/** TASK-243h: one of the sport's criteria, rated on the review's own scale. */
export class CriterionRatingDto {
  @ApiProperty({ enum: REVIEW_CRITERIA })
  @IsIn(REVIEW_CRITERIA)
  key!: ReviewCriterion;

  @ApiProperty({ minimum: RATING_FLOOR, maximum: RATING_CEILING })
  @Type(() => Number)
  @IsInt()
  @Min(RATING_FLOOR)
  @Max(RATING_CEILING)
  rating!: number;
}

export class WriteReviewDto {
  @ApiProperty({ minimum: RATING_FLOOR, maximum: RATING_CEILING })
  @Type(() => Number)
  @IsInt()
  @Min(RATING_FLOOR)
  @Max(RATING_CEILING)
  rating!: number;

  @ApiPropertyOptional({
    maxLength: REVIEW_TEXT_CEILING,
    description:
      'Optional. A rating with no words is a review — HOME-3’s masonry card sends exactly that — and review.min_length applies only when there are words.',
  })
  @IsOptional()
  @IsString()
  @Length(0, REVIEW_TEXT_CEILING)
  text?: string;

  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  mediaIds?: string[];

  @ApiPropertyOptional({ type: [FeedbackTagDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => FeedbackTagDto)
  feedback?: FeedbackTagDto[];

  @ApiPropertyOptional({
    type: [CriterionRatingDto],
    description:
      'TASK-243h: the golf or bowling criteria the writer rates (GET …/criteria says which). ' +
      'Replaces the rated criteria when sent; left out, they are kept.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(REVIEW_CRITERIA.length)
  @ValidateNested({ each: true })
  @Type(() => CriterionRatingDto)
  criteria?: CriterionRatingDto[];
}

export class ReviewQueryDto {
  @ApiPropertyOptional({ enum: REVIEW_SORTS })
  @IsOptional()
  @IsIn(REVIEW_SORTS)
  sort?: ReviewSort;

  @ApiPropertyOptional({ minimum: RATING_FLOOR, maximum: RATING_CEILING })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(RATING_FLOOR)
  @Max(RATING_CEILING)
  minRating?: number;

  @ApiPropertyOptional({ minimum: RATING_FLOOR, maximum: RATING_CEILING })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(RATING_FLOOR)
  @Max(RATING_CEILING)
  maxRating?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  hasText?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  hasMedia?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  recommended?: boolean;

  @ApiPropertyOptional({ description: 'TASK-241g: only reviews labelled Verified booking.' })
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  verifiedOnly?: boolean;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  @Matches(KEY_PATTERN)
  feedbackKey?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0, description: 'Page with this and the total.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class WriteReplyDto {
  @ApiProperty({ enum: REPLY_VISIBILITIES })
  @IsIn(REPLY_VISIBILITIES)
  visibility!: ReplyVisibility;

  @ApiProperty({ maxLength: REPLY_TEXT_CEILING })
  @IsString()
  @Length(1, REPLY_TEXT_CEILING)
  body!: string;
}

export class UpdateReplyDto {
  @ApiProperty({ maxLength: REPLY_TEXT_CEILING })
  @IsString()
  @Length(1, REPLY_TEXT_CEILING)
  body!: string;
}

export class VoteDto {
  @ApiProperty({ description: 'True adds a helpful vote, false takes it back.' })
  @IsBoolean()
  helpful!: boolean;
}

export class ReportReviewDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Report a reply rather than the review itself.',
  })
  @IsOptional()
  @IsUUID('4')
  replyId?: string;

  @ApiProperty({
    maxLength: 100,
    description:
      'A report_reasons catalogue key. The vocabulary is a Super Admin decision (feature map §35).',
  })
  @IsString()
  @Length(1, 100)
  @Matches(KEY_PATTERN)
  reason!: string;

  @ApiPropertyOptional({ maxLength: 2_000 })
  @IsOptional()
  @IsString()
  @Length(0, 2_000)
  detail?: string;
}

/* --------------------------------------------------------------- admin DTOs */

export class ModerateReviewDto {
  @ApiProperty({ enum: REVIEW_STATUSES })
  @IsIn(REVIEW_STATUSES)
  status!: ReviewStatus;

  @ApiPropertyOptional({
    maxLength: 2_000,
    description: 'Why. A removal with no reason is a decision nobody can appeal against.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 2_000)
  note?: string;
}

export class AdminReviewQueryDto {
  @ApiPropertyOptional({ enum: REVIEW_STATUSES, default: 'pending' })
  @IsOptional()
  @IsIn(REVIEW_STATUSES)
  status?: ReviewStatus;

  @ApiPropertyOptional({
    enum: REVIEW_ENTITY_TYPES,
    description:
      'P55: §40’s *Groups ▸ Group Reviews* is `entityType=group` on this queue rather than a ' +
      'console of its own — a reviewer deciding on a group review is doing the same work with ' +
      'the same permission, and two queues would be two places for a decision to be recorded.',
  })
  @IsOptional()
  @IsIn(REVIEW_ENTITY_TYPES)
  entityType?: ReviewEntityType;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/* ---------------------------------------------------------------- responses */

export class ReviewReplyResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) reviewId!: string;
  @ApiProperty({ format: 'uuid' }) authorId!: string;
  @ApiProperty({ enum: REPLY_VISIBILITIES }) visibility!: ReplyVisibility;
  @ApiProperty() body!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) editedAt!: string | null;
}

export class CriterionRatingResponse {
  @ApiProperty({ enum: REVIEW_CRITERIA }) key!: ReviewCriterion;
  @ApiProperty() rating!: number;
}

/** TASK-243h: what the asking writer may rate at this entity. */
export class ReviewCriteriaEligibilityResponse {
  @ApiProperty({ enum: REVIEW_CRITERIA, isArray: true }) criteria!: ReviewCriterion[];
  @ApiProperty({
    description: 'A finished booking verifies the writer; false for service feedback only.',
  })
  played!: boolean;
}

export class FeedbackTagResponse {
  @ApiProperty({ enum: REVIEW_FEEDBACK_KINDS }) kind!: ReviewFeedbackKind;
  @ApiProperty() key!: string;
}

export class ReviewResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: REVIEW_ENTITY_TYPES }) entityType!: ReviewEntityType;
  @ApiProperty({ format: 'uuid' }) entityId!: string;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() rating!: number;
  @ApiProperty({ nullable: true, type: String }) text!: string | null;
  @ApiProperty({ type: [String], format: 'uuid' }) mediaIds!: string[];
  @ApiProperty({ enum: REVIEW_STATUSES }) status!: ReviewStatus;
  @ApiProperty({
    description: 'REV-2’s split. True until a detector says otherwise; P85 owns the detector.',
  })
  recommended!: boolean;
  @ApiProperty() helpfulCount!: number;
  @ApiProperty({ description: 'Whether the asking principal has already voted this helpful.' })
  votedHelpful!: boolean;
  @ApiPropertyOptional({
    description: 'TASK-241g: the writer booked this place through JEIGER and the booking ended.',
  })
  verifiedBooking?: boolean;
  @ApiPropertyOptional({
    type: [CriterionRatingResponse],
    description: 'TASK-243h: the golf or bowling criteria the writer rated.',
  })
  criteria?: CriterionRatingResponse[];
  @ApiProperty({ type: [FeedbackTagResponse] }) feedback!: FeedbackTagResponse[];
  @ApiProperty({
    type: [ReviewReplyResponse],
    description:
      'Public replies, plus a private one addressed to or written by the asking principal.',
  })
  replies!: ReviewReplyResponse[];
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  /**
   * P85c. `ReviewSchema` has required this since P22 and no mapper sent it, so
   * every client parsing a review with the contracts schema was parsing a shape
   * the API does not answer — P51's rule, found by the first thing that wanted
   * to embed `ReviewSchema` in another response. Sent, rather than dropped from
   * the schema: a moderated or re-recommended review changes `updated_at` and
   * nothing else, so it is the only field that says the row moved.
   */
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) editedAt!: string | null;
}

export class ReviewListResponse {
  @ApiProperty({ type: [ReviewResponse] }) items!: ReviewResponse[];
  @ApiProperty({ description: 'Matching reviews, before the page limit.' }) total!: number;
}

/**
 * `REV-2`'s recommendation record — **the moderation queue's, never the
 * consumer surface's** (P85c).
 *
 * `recommended` itself is public: feature map §16 gives a reader the split, and
 * `?recommended=` has filtered on it since P22. *Why* is not. "A model scored
 * this 0.91 for fake_review" is an accusation, and publishing it beside
 * somebody's name would make the detector's mistakes public before a moderator
 * has looked at one.
 */
export class ReviewRecommendationResponse {
  @ApiProperty() recommended!: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'The policy-finding kind that decided it, or null.',
  })
  kind!: string | null;
  @ApiProperty({ nullable: true, type: Number }) score!: number | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description:
      'The administrator who decided by hand. Non-null means the detector may never move this row again.',
  })
  decidedBy!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) decidedAt!: string | null;
}

/** A queue row: the review, plus the record of how its recommendation was decided. */
export class AdminReviewResponse extends ReviewResponse {
  @ApiProperty({ type: ReviewRecommendationResponse })
  recommendation!: ReviewRecommendationResponse;
}

export class AdminReviewListResponse {
  @ApiProperty({ type: [AdminReviewResponse] }) items!: AdminReviewResponse[];
  @ApiProperty({ description: 'Matching reviews, before the page limit.' }) total!: number;
}

/**
 * A moderator's decision on one review's recommendation.
 *
 * The reason is `AdminReasonSchema`'s ten characters, as every other admin
 * decision in this repository is: the row it writes is what an author is owed
 * if they ask why, and "spam" is not an answer.
 */
export class SetRecommendationDto {
  @ApiProperty({ description: 'Whether this review is recommended.' })
  @IsBoolean()
  recommended!: boolean;

  @ApiProperty({ minLength: 10, maxLength: 500 })
  @IsString()
  @Length(10, 500)
  reason!: string;
}

/** `REV-2`'s Review of the Day. */
export class ReviewOfTheDayResponse {
  @ApiProperty({ description: 'The UTC day it was picked for, YYYY-MM-DD.' }) day!: string;
  @ApiProperty({ type: ReviewResponse }) review!: ReviewResponse;
  @ApiProperty({
    nullable: true,
    type: Number,
    description:
      'The weighted score, or null when the seeded draw decided — which is the shipped state, because every review.review_of_the_day weight is zero.',
  })
  score!: number | null;
  @ApiProperty({ format: 'date-time' }) pickedAt!: string;
}

export class VisibleAggregateResponse {
  @ApiProperty({
    nullable: true,
    type: Number,
    description:
      'Null below review.min_reviews_for_display. The count beside it is still the honest number.',
  })
  rating!: number | null;
  @ApiProperty() reviewCount!: number;
  @ApiProperty() displayed!: boolean;
}

export class FeedbackTallyResponse {
  @ApiProperty({ enum: REVIEW_FEEDBACK_KINDS }) kind!: ReviewFeedbackKind;
  @ApiProperty() key!: string;
  @ApiProperty() count!: number;
}

export class ReviewSummaryResponse {
  @ApiProperty({ type: VisibleAggregateResponse }) aggregate!: VisibleAggregateResponse;
  @ApiProperty({
    type: [FeedbackTallyResponse],
    description:
      'Feature map §16’s "what people liked / went wrong", counted over published reviews.',
  })
  feedback!: FeedbackTallyResponse[];
}

export class HelpfulCountResponse {
  @ApiProperty() helpfulCount!: number;
}

/** The admin console's read: the raw aggregate beside what the threshold shows. */
export class AdminAggregateResponse {
  @ApiProperty({ nullable: true, type: Number }) ratingSum!: number | null;
  @ApiProperty({ nullable: true, type: Number }) reviewCount!: number | null;
  @ApiProperty({ type: [Number], nullable: true }) histogram!: number[] | null;
  @ApiProperty({ nullable: true, type: Number }) recommendedCount!: number | null;
  @ApiProperty({ type: VisibleAggregateResponse }) visible!: VisibleAggregateResponse;
}
