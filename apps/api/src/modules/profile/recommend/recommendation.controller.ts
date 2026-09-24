/**
 * Recommend a profile to a friend (P87d · `PROF-6`; feature map §2 row 22).
 *
 * Three narrow controllers rather than one at `profiles/:userId`: a controller
 * whose prefix is the whole of a profile is a controller that can shadow
 * `ProfilesController`'s own route, and Nest matches in declaration order
 * without falling through (P54, and P82b's sighting of it across controllers).
 * `route-shadowing.e2e.test.ts` is what holds that.
 *
 * **No `@Requires()` anywhere here.** §29's entitlement matrix sells no tier
 * of recommending a profile, so there is no feature key to name — one that no
 * plan grants would refuse every account at `can()`'s `plan` step (PRD §12
 * q543). The gate is the `profile_recommendations` flag, asked by the service
 * in the caller's own context, and the sweep waives the mutating routes as
 * `universal`.
 *
 * **Not `@Public()` either**, which is where this parts company with every
 * other bearer link on the platform. An invitation, a gift code and a survey
 * are answered by somebody who may have no account; a recommendation names a
 * **profile**, and a profile is signed-in only on purpose (PRD §12 q51). A
 * link route that answered a stranger would undo that decision by the back
 * door. So the recipient signs in first, and the web landing page's job is to
 * carry them there and to offer the app.
 *
 * Every route carries `InvitationThrottle()`: minting and redeeming a bearer
 * credential is what that bucket is for, and two of these look a token up.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type {
  ProfileRecommendation,
  ProfileRecommendationAccepted,
  ProfileRecommendationCreated,
  ProfileRecommendationView,
} from '@jeiger/contracts';

import { InvitationThrottle } from '../../../security/throttle-buckets.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AcceptRecommendationDto,
  ProfileRecommendationAcceptedResponse,
  ProfileRecommendationCreatedResponse,
  ProfileRecommendationResponse,
  ProfileRecommendationViewResponse,
  RecommendationIdParamDto,
  RecommendationSubjectParamDto,
  RecommendationTokenQueryDto,
} from '../dto/recommendation.dto.js';
import { ProfileRecommendationService } from './profile-recommendation.service.js';
import type { RecommendationActor } from './profile-recommendation.types.js';
import { translateRecommendationError } from './recommendation-errors.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

export function recommendationActorOf(
  principal: Principal,
  request: ActorRequest,
): RecommendationActor {
  return { userId: principal.id, entitlement: buildEntitlementContext(request) };
}

@ApiTags('profile')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'profiles/:userId/recommendations', version: '1' })
export class ProfileRecommendationController {
  constructor(private readonly recommendations: ProfileRecommendationService) {}

  @Post()
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Recommend this profile to a friend (PROF-6).',
    description:
      'Answers a **single-use** link, shown once — only its SHA-256 is stored, so it cannot be ' +
      'read back. Minting again makes a second link and leaves the first working, because a ' +
      'recommendation is a message to a particular friend. You may hold ' +
      '`profile.recommendation_rules.maxLive` unaccepted links at a time, and each expires. ' +
      'The person the link is about decides whether their profile may be recommended at all.',
  })
  @ApiCreatedResponse({ type: ProfileRecommendationCreatedResponse })
  @ApiForbiddenResponse({ description: '`reason: "flag"` — the feature is off here.' })
  @ApiNotFoundResponse({ description: 'No such profile, or one you may not see.' })
  @ApiConflictResponse({
    description: '`sharing_off` — they turned this off; `too_many_live` — let some expire first.',
  })
  async mint(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RecommendationSubjectParamDto,
  ): Promise<ProfileRecommendationCreated> {
    return translateRecommendationError(async () =>
      this.recommendations.mint(recommendationActorOf(principal, request), params.userId),
    );
  }
}

@ApiTags('profile')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/recommendations', version: '1' })
export class MyRecommendationsController {
  constructor(private readonly recommendations: ProfileRecommendationService) {}

  @Get()
  @ApiOperation({
    summary: 'The recommendation links you have sent (PROF-6).',
    description:
      'What became of each one: read, accepted, turned off or still waiting. None of them ' +
      'carries its link — that was shown once, when it was minted.',
  })
  @ApiOkResponse({ type: [ProfileRecommendationResponse] })
  async mine(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<ProfileRecommendation[]> {
    return this.recommendations.listOwn(recommendationActorOf(principal, request));
  }

  @Delete(':id')
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Turn off a link you sent (PROF-6).',
    description:
      'Idempotent, and deliberately **not** behind the feature flag: switching the capability ' +
      'off must stop new introductions, not strip somebody of the ability to withdraw one they ' +
      'already made. A link somebody has already accepted is answered unchanged.',
  })
  @ApiOkResponse({ type: ProfileRecommendationResponse })
  @ApiNotFoundResponse({ description: 'No such link of yours.' })
  async revoke(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RecommendationIdParamDto,
  ): Promise<ProfileRecommendation> {
    return translateRecommendationError(async () =>
      this.recommendations.revoke(recommendationActorOf(principal, request), params.id),
    );
  }
}

@ApiTags('profile')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'recommendations', version: '1' })
export class RecommendationLinkController {
  constructor(private readonly recommendations: ProfileRecommendationService) {}

  @Get()
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Read a recommendation link (PROF-6).',
    description:
      '**Never spends it**, so a preview fetch, a retry and a backgrounded tab all leave the ' +
      'link working. Answers two display names and an expiry and nothing else: which account ' +
      'the link names is disclosed by accepting it, and by nothing before that.',
  })
  @ApiOkResponse({ type: ProfileRecommendationViewResponse })
  @ApiNotFoundResponse({ description: 'This link does not work.' })
  @ApiGoneResponse({ description: '`recommendation_revoked` or `recommendation_expired`.' })
  @ApiConflictResponse({ description: '`recommendation_used` — somebody else answered it.' })
  async read(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Query() query: RecommendationTokenQueryDto,
  ): Promise<ProfileRecommendationView> {
    return translateRecommendationError(async () =>
      this.recommendations.read(recommendationActorOf(principal, request), query.t),
    );
  }

  @Post('accept')
  @HttpCode(HttpStatus.OK)
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Accept a recommendation link (PROF-6).',
    description:
      'The answer, and the answer spends it: the link is single-use. Accepting again from the ' +
      'same account answers the same profile with `accepted: false`, so a retry after a dropped ' +
      'response is not an error to draw; from anybody else it is 409. The sender and the person ' +
      'the link is about cannot accept their own.',
  })
  @ApiOkResponse({ type: ProfileRecommendationAcceptedResponse })
  @ApiForbiddenResponse({ description: '`reason: "flag"` — the feature is off here.' })
  @ApiNotFoundResponse({ description: 'This link does not work.' })
  @ApiGoneResponse({ description: '`recommendation_revoked` or `recommendation_expired`.' })
  @ApiConflictResponse({
    description: '`recommendation_used`, or `recommendation_own_link` for a link you are part of.',
  })
  async accept(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: AcceptRecommendationDto,
  ): Promise<ProfileRecommendationAccepted> {
    return translateRecommendationError(async () =>
      this.recommendations.accept(recommendationActorOf(principal, request), body.t),
    );
  }
}
