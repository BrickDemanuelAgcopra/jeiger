/**
 * The reviews surface — `REV-1`, feature map §16.
 *
 * ## The shape of the routes
 *
 * Reads hang off the **entity** (`/reviews/:entityType/:entityId`) because that
 * is how they are read: a business page shows its reviews. Writes that are
 * about one review hang off the **review** (`/reviews/:reviewId/…`) because
 * that is what they change. Every review-scoped route ends in a literal verb,
 * which is what keeps the two families apart — see the note on declaration
 * order below.
 *
 * ## `@Public()` on the reads, and what that means for a private reply
 *
 * A review of a public business is public. `ContentSubjectRegistry.isVisible`
 * decides that per entity type — the review list of a draft listing is a 404
 * without this controller knowing what a listing is — and a **private reply is
 * filtered out by the service**, once, rather than by each caller. A logged-out
 * reader sees public replies and no others.
 *
 * ## Declaration order is load-bearing
 *
 * `path-to-regexp` matches in declaration order, so `POST /reviews/:reviewId/
 * helpful` is declared **before** `POST /reviews/:entityType/:entityId`. Both
 * are two segments; the first requires the literal `helpful` in the second, so
 * with this order each request reaches exactly one handler. Reversed, a vote
 * would be read as a review of an entity whose type is a uuid — a 400 that
 * looks like a client bug and is not one.
 *
 * ## No `@Requires()` on any route, deliberately
 *
 * `FEATURE_KEYS` contains no review key, because feature map §29's entitlement
 * matrix does not sell "writing a review" as a plan capability — the argument
 * `BusinessSubmissionsController`, the media surface and the collections
 * surface all record. What §16 *does* ask for are limits and rules, and those
 * are `review.*` config rows enforced in the service.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { NO_REPLY_DRAFT, ReviewQuerySchema, type ReplyDraft } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  HelpfulCountResponse,
  ReplyIdParamDto,
  ReportReviewDto,
  ReviewCriteriaEligibilityResponse,
  ReviewEntityParamDto,
  ReviewIdParamDto,
  ReviewListResponse,
  ReviewOfTheDayResponse,
  ReviewQueryDto,
  ReviewReplyResponse,
  ReviewResponse,
  ReviewSummaryResponse,
  UpdateReplyDto,
  VoteDto,
  WriteReplyDto,
  WriteReviewDto,
} from './dto/review.dto.js';
import type { ReviewReplyRow } from './entities/review-thread.entity.js';
import { ReviewOfTheDayService } from './recognition/review-of-the-day.service.js';
import { ReviewReplyDraftService } from './review-reply-draft.service.js';
import { ReviewRejectedError, ReviewService, type ReviewView } from './review.service.js';

@ApiTags('reviews')
@Controller({ path: 'reviews', version: '1' })
export class ReviewsController {
  constructor(
    private readonly reviews: ReviewService,
    private readonly reviewOfTheDay: ReviewOfTheDayService,
    /** TASK-333. Absent in a hand-built controller, which drafts nothing. */
    @Optional() private readonly drafts?: ReviewReplyDraftService,
  ) {}

  /* --------------------------------------------------------------- reading */

  /**
   * `REV-2`'s Review of the Day (P85c).
   *
   * **Declared before `:entityType/:entityId`** — a literal beside a
   * parameterised route goes first, and `test/route-order.e2e.test.ts` asserts
   * it (P54, and P82b found the same thing across two controllers). One segment
   * against that route's two means it could not in fact be shadowed, which is
   * exactly the reasoning that stops being true the day somebody adds a
   * one-segment pattern.
   *
   * `null` rather than a 404: there is no Review of the Day on a deployment
   * whose nightly pass has not run yet, or on a day nothing was eligible, and
   * a section a page does not render is not an error.
   */
  @Get('review-of-the-day')
  @Public()
  @ApiOperation({
    summary: 'The day’s review, or null.',
    description:
      'Picked nightly by review.recognition_cron from the review.review_of_the_day pool. ' +
      'score is null when the seeded draw decided, which is the shipped state — a null score ' +
      'means the review was chosen, not that it was ranked first.',
  })
  @ApiOkResponse({ type: ReviewOfTheDayResponse, description: 'Null when nothing is picked.' })
  async dayReview(): Promise<ReviewOfTheDayResponse | null> {
    const picked = await this.reviewOfTheDay.today();
    if (picked === null) return null;
    return {
      day: picked.day,
      review: toReviewResponse(picked.review),
      score: picked.score,
      pickedAt: picked.pickedAt.toISOString(),
    };
  }

  @Get(':entityType/:entityId')
  @Public()
  @ApiOperation({
    summary: 'One entity’s reviews, sorted and filtered.',
    description:
      'sort=default is helpful votes then recency; recency, highest and lowest are literal. ' +
      'Offset-paged: `total` is the matching count before the limit. ' +
      'Private replies are absent unless you wrote the review or the reply.',
  })
  @ApiOkResponse({ type: ReviewListResponse })
  @ApiNotFoundResponse({ description: 'No such entity, or it is not visible to you.' })
  async list(
    @Param() params: ReviewEntityParamDto,
    @Query() query: ReviewQueryDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<ReviewListResponse> {
    // The DTO validated the fields; this validates the *pairing* of the two
    // rating bounds, which `class-validator` cannot state cleanly and which
    // every client already applies from the shared schema.
    const parsed = ReviewQuerySchema.safeParse(stripUndefined(query));
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'That review filter is not valid.',
      );
    }

    return translate(async () => {
      const page = await this.reviews.list(
        params.entityType,
        params.entityId,
        viewer(request),
        parsed.data,
      );
      return { items: page.items.map(toReviewResponse), total: page.total };
    });
  }

  @Get(':entityType/:entityId/summary')
  @Public()
  @ApiOperation({
    summary: 'The rating a card shows, and the feedback tally behind it.',
    description:
      '`rating` is null below review.min_reviews_for_display; `reviewCount` is the honest number either way.',
  })
  @ApiOkResponse({ type: ReviewSummaryResponse })
  async summary(
    @Param() params: ReviewEntityParamDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<ReviewSummaryResponse> {
    return translate(async () => {
      const summary = await this.reviews.summaryFor(
        params.entityType,
        params.entityId,
        viewer(request),
      );
      return {
        aggregate: summary.aggregate,
        feedback: summary.feedback.map((tally) => ({
          kind: tally.kind,
          key: tally.key,
          count: tally.count,
        })),
      };
    });
  }

  /**
   * `GET /reviews/:entityType/:entityId/mine` — my review of this, if any.
   *
   * The client renders a form pre-filled from it, which is what makes the
   * one-per-person rule visible rather than a surprise 409 on submit.
   */
  @Get(':entityType/:entityId/mine')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'My review of this entity, or null.' })
  @ApiOkResponse({ type: ReviewResponse })
  async mine(
    @CurrentUser() principal: Principal,
    @Param() params: ReviewEntityParamDto,
  ): Promise<ReviewResponse | null> {
    return translate(async () => {
      const view = await this.reviews.mine(params.entityType, params.entityId, principal);
      return view === null ? null : toReviewResponse(view);
    });
  }

  /**
   * `GET /reviews/:entityType/:entityId/criteria` — TASK-243h: the golf or
   * bowling criteria I may rate here, from my bookings at the venue. Empty for
   * anything but a business, and while `reviews_sport_criteria` is off.
   */
  @Get(':entityType/:entityId/criteria')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'The sport criteria I may rate on my review of this entity.' })
  @ApiOkResponse({ type: ReviewCriteriaEligibilityResponse })
  async criteria(
    @CurrentUser() principal: Principal,
    @Param() params: ReviewEntityParamDto,
  ): Promise<ReviewCriteriaEligibilityResponse> {
    return translate(async () => {
      const eligible = await this.reviews.criteriaEligibility(
        params.entityType,
        params.entityId,
        principal,
      );
      return { criteria: [...eligible.criteria], played: eligible.played };
    });
  }

  /* ---------------------------------------------------------------- voting */

  @Post(':reviewId/helpful')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Find a review helpful, or take the vote back.',
    description:
      'Idempotent in both directions. Taking a vote back needs review.helpful_vote_withdrawable.',
  })
  @ApiOkResponse({ type: HelpfulCountResponse })
  async vote(
    @CurrentUser() principal: Principal,
    @Param() params: ReviewIdParamDto,
    @Body() body: VoteDto,
  ): Promise<HelpfulCountResponse> {
    return translate(async () => ({
      helpfulCount: await this.reviews.vote(params.reviewId, principal, body.helpful),
    }));
  }

  /* -------------------------------------------------------------- replying */

  /**
   * TASK-333. A draft for the reply box. **Nothing is posted**; registered
   * before `:entityType/:entityId`, which would otherwise answer it.
   */
  @Post(':reviewId/reply-draft')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Ask for an AI draft of an owner reply to a review. Nothing is posted.',
    description:
      '`aiAvailable` is false when AI is switched off, unconfigured, refused or timed out; `draft` is null then.',
  })
  @ApiOkResponse({ description: 'The draft, or that none is available.' })
  async replyDraft(
    @CurrentUser() principal: Principal,
    @Param() params: ReviewIdParamDto,
  ): Promise<ReplyDraft> {
    const drafts = this.drafts;
    if (drafts === undefined) return NO_REPLY_DRAFT;
    return translate(() => drafts.draftFor(params.reviewId, principal));
  }

  @Post(':reviewId/replies')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reply to a review as the owner of what was reviewed.',
    description:
      'A private reply reaches the reviewer and nobody else. Which audiences are available is ' +
      'review.owner_reply_visibilities.',
  })
  @ApiOkResponse({ type: ReviewReplyResponse })
  async reply(
    @CurrentUser() principal: Principal,
    @Param() params: ReviewIdParamDto,
    @Body() body: WriteReplyDto,
  ): Promise<ReviewReplyResponse> {
    return translate(async () =>
      toReplyResponse(
        await this.reviews.reply(params.reviewId, principal, {
          visibility: body.visibility,
          body: body.body,
        }),
      ),
    );
  }

  @Patch('replies/:replyId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Edit a reply. Its author only.',
    description:
      'The audience cannot change: a private note the owner could later publish would be a promise broken after the fact.',
  })
  @ApiOkResponse({ type: ReviewReplyResponse })
  async editReply(
    @CurrentUser() principal: Principal,
    @Param() params: ReplyIdParamDto,
    @Body() body: UpdateReplyDto,
  ): Promise<ReviewReplyResponse> {
    return translate(async () =>
      toReplyResponse(await this.reviews.editReply(params.replyId, principal, body.body)),
    );
  }

  @Delete('replies/:replyId')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a reply. Its author only.' })
  @ApiNoContentResponse()
  async deleteReply(
    @CurrentUser() principal: Principal,
    @Param() params: ReplyIdParamDto,
  ): Promise<void> {
    return translate(async () => this.reviews.deleteReply(params.replyId, principal));
  }

  /* --------------------------------------------------------------- reports */

  @Post(':reviewId/reports')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Report a review, or one of its replies.',
    description: 'Reporting the same thing twice refreshes the report rather than adding one.',
  })
  @ApiNoContentResponse()
  async report(
    @CurrentUser() principal: Principal,
    @Param() params: ReviewIdParamDto,
    @Body() body: ReportReviewDto,
  ): Promise<void> {
    return translate(async () =>
      this.reviews.report(params.reviewId, principal, {
        ...(body.replyId === undefined ? {} : { replyId: body.replyId }),
        reason: body.reason,
        ...(body.detail === undefined ? {} : { detail: body.detail }),
      }),
    );
  }
  /* --------------------------------------------------------------- writing */

  /**
   * `PUT`-like `POST` — write or edit my review of this entity.
   *
   * One route rather than a create and an update, because there is one row:
   * `reviews_author_key` makes a second submission an edit, and two routes
   * would mean a client having to know which one it is.
   */
  @Post(':entityType/:entityId')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Write or edit my review of this entity.',
    description:
      'One review per person per entity: a second submission edits the first. A rating with no ' +
      'text is a review — the masonry card’s rate action sends exactly that.',
  })
  @ApiOkResponse({ type: ReviewResponse })
  async write(
    @CurrentUser() principal: Principal,
    @Param() params: ReviewEntityParamDto,
    @Body() body: WriteReviewDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<ReviewResponse> {
    return translate(async () =>
      toReviewResponse(
        await this.reviews.write(
          params.entityType,
          params.entityId,
          principal,
          {
            rating: body.rating,
            ...(body.text === undefined ? {} : { text: body.text }),
            ...(body.mediaIds === undefined ? {} : { mediaIds: body.mediaIds }),
            ...(body.feedback === undefined ? {} : { feedback: body.feedback }),
            ...(body.criteria === undefined
              ? {}
              : {
                  criteria: body.criteria.map((rated) => ({
                    key: rated.key,
                    rating: rated.rating,
                  })),
                }),
          },
          /*
           * P85b · `TS-3`. Where the *writer* is, from `request.geo` and never
           * from a parameter — the rule `/me/profile` states. It is what lets a
           * `countries` targeting on `trust_detectors` mean anything here: a
           * scan with no country resolves that flag **off**, so without this a
           * deployment that excluded one jurisdiction would silently stop
           * scanning reviews everywhere while still scanning profiles.
           */
          (request as { geo?: { country?: string } }).geo?.country,
        ),
      ),
    );
  }

  @Delete(':reviewId')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete my review.',
    description:
      'A real delete, not a moderation status: withdrawing an opinion is not an enforcement outcome.',
  })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: ReviewIdParamDto,
  ): Promise<void> {
    return translate(async () => this.reviews.remove(params.reviewId, principal));
  }
}

/**
 * The principal on a `@Public()` route, or `null`.
 *
 * `@CurrentUser()` cannot be used on one: it throws a 401 when `request.user`
 * is absent, which is the ordinary case for a logged-out reader. `JwtAuthGuard`
 * still attaches a principal to a public route when a valid token was supplied,
 * so reading the request directly is what gives an anonymous read and a
 * signed-in one the same handler — the arrangement `flags.controller.ts` uses.
 */
function viewer(request: RequestWithPrincipal): Principal | null {
  return request.user ?? null;
}

/**
 * Drop the keys `class-transformer` left as `undefined`.
 *
 * `ReviewQuerySchema` is `.strict()`, and a `.strict()` object schema in zod 4
 * refuses a key whose value is `undefined` as readily as one with a value. The
 * DTO instance always carries every optional property, so it has to be pruned
 * before it is parsed.
 */
function stripUndefined(query: ReviewQueryDto): Record<string, unknown> {
  return Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined));
}

export function toReviewResponse(view: ReviewView): ReviewResponse {
  const { review } = view;
  return {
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
    votedHelpful: view.votedHelpful,
    ...(view.verifiedBooking === undefined ? {} : { verifiedBooking: view.verifiedBooking }),
    ...(view.criteria === undefined
      ? {}
      : { criteria: view.criteria.map((rated) => ({ key: rated.key, rating: rated.rating })) }),
    feedback: view.feedback.map((tag) => ({ kind: tag.kind, key: tag.key })),
    replies: view.replies.map(toReplyResponse),
    createdAt: review.createdAt.toISOString(),
    updatedAt: review.updatedAt.toISOString(),
    editedAt: review.editedAt?.toISOString() ?? null,
  };
}

export function toReplyResponse(reply: ReviewReplyRow): ReviewReplyResponse {
  return {
    id: reply.id,
    reviewId: reply.reviewId,
    authorId: reply.authorId,
    visibility: reply.visibility,
    body: reply.body,
    createdAt: reply.createdAt.toISOString(),
    editedAt: reply.editedAt?.toISOString() ?? null,
  };
}

/**
 * Domain refusals to HTTP.
 *
 * In one place rather than a `try` per handler, and mapped by *reason* rather
 * than by message — the arrangement `products.controller.ts` records. An
 * unrecognised error is rethrown untouched so the filter reports a 500 rather
 * than this function guessing.
 */
export async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ReviewRejectedError) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      if (error.reason === 'forbidden') throw new ForbiddenException(error.message);
      // Two tabs racing the same first review. The unique index refused the
      // second, and a 409 is what tells the client to reload and edit.
      if (error.reason === 'conflict') throw new ConflictException(error.message);
      if (error.reason === 'limit') {
        throw new ForbiddenException({ message: error.message, reason: 'quota' });
      }
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}
