/**
 * `/api/v1/me/dating/{superswipes,notes,spotlight,liked-you,discover}` —
 * feature map §15 rows 4 and 6–9 (P68 · `DATE-5`, `DATE-3`; ADR-076).
 *
 * **The three spending routes carry no `@Requires()`, and the sweep waives
 * them `wallet`.** Feature map §29 sells "SuperSwipes/wk, Spotlights/wk,
 * Notes/wk" as `quota` cells *and* §28 sells packs of the same things, so a
 * Free account with a purchased pack must be able to spend it — which
 * `@Requires('dating.superswipe')` would refuse at the `plan` step. The gate
 * is service-side, through `WALLET.spend`: steps 1–3 of `can()` (flag, geo,
 * mode) and `role` still refuse outright; a `plan`/`quota` refusal only means
 * there is no weekly grant to spend first. A refusal is the guard's own 403
 * shape (`{reason}`, or `{reason: 'quota', kind, purchasable, resetsAt?}`).
 *
 * The two reads are behind their feature map §15 flags (`liked_you`,
 * `discover`, seeded off): 403 `{reason: 'flag'}` while off.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import type { EntitlementRequest } from '../../entitlement/can/entitlement-context.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { translateDatingError } from '../dating-errors.js';
import {
  DatingDiscoverPageResponse,
  DatingLikedYouPageResponse,
  DatingLikedYouQueryDto,
  DatingNoteDto,
  DatingSignalResponse,
  DatingSpotlightResponse,
  DatingSpotlightStatusResponse,
  DatingSuperSwipeDto,
} from '../dto/dating-consumables.dto.js';
import { actorOf } from '../preferences/me-dating-filters.controller.js';
import { DiscoverService } from './discover.service.js';
import { LikedYouService } from './liked-you.service.js';
import { SignalService } from './signal.service.js';
import { SpotlightService } from './spotlight.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

const SPEND_REFUSALS =
  'Date Mode is off (`reason: "mode"`), the capability is not available here (`flag`/`geo`/`role`), ' +
  'or you have no credits left (`reason: "quota"`, `kind`, `purchasable: true`, `resetsAt` when a ' +
  'weekly allowance will refill).';

@ApiTags('dating')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/dating', version: '1' })
export class MeDatingConsumablesController {
  constructor(
    private readonly signals: SignalService,
    private readonly spotlights: SpotlightService,
    private readonly likedYou: LikedYouService,
    private readonly discover: DiscoverService,
  ) {}

  @Post('superswipes')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'SuperSwipe somebody — a like with a star (DATE-5).',
    description:
      'Spends one SuperSwipe (this week’s allowance first, then a pack, soonest expiry first) and no ' +
      'daily like. The person is told somebody SuperSwiped them and sees you first in Liked You. ' +
      'Sent twice, it is answered once and spends nothing.',
  })
  @ApiOkResponse({ type: DatingSignalResponse })
  @ApiForbiddenResponse({ description: SPEND_REFUSALS })
  @ApiNotFoundResponse({ description: 'That person is not available to you.' })
  @ApiConflictResponse({
    description:
      'You already liked them (`already_liked`) or passed them (`already_swiped`); nothing was spent.',
  })
  async superswipe(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: DatingSuperSwipeDto,
  ): Promise<DatingSignalResponse> {
    return translateDatingError(async () =>
      this.signals.send(actorOf(principal, request), {
        targetId: body.targetId,
        signal: 'superswipe',
        noteText: null,
        anchor: null,
      }),
    );
  }

  @Post('notes')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send a Note — a like with a message, before you match (DATE-5).',
    description:
      'At most `messaging.note_max_length` characters, optionally on one of their photos or prompts. ' +
      'Spends one Note and no daily like, and passes Review Before You Send when it is enabled.',
  })
  @ApiOkResponse({ type: DatingSignalResponse })
  @ApiBadRequestResponse({
    description:
      'Too long (`fieldErrors`), or refused by the review (`note_blocked`, `note_requires_edit`).',
  })
  @ApiForbiddenResponse({ description: SPEND_REFUSALS })
  @ApiNotFoundResponse({ description: 'That person is not available to you.' })
  @ApiConflictResponse({ description: 'You already liked or passed them; nothing was spent.' })
  async note(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: DatingNoteDto,
  ): Promise<DatingSignalResponse> {
    return translateDatingError(async () =>
      this.signals.send(actorOf(principal, request), {
        targetId: body.targetId,
        signal: 'note',
        noteText: body.text,
        anchor: body.anchor ?? null,
      }),
    );
  }

  @Post('spotlight')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Use a Spotlight — be shown higher for a while (DATE-5).',
    description:
      'Spends one Spotlight for a `dating.spotlight_minutes` window in which your ranking score is ' +
      'multiplied by `dating.spotlight_multiplier`. Used during a running window, the new one starts ' +
      'when it ends.',
  })
  @ApiOkResponse({ type: DatingSpotlightResponse })
  @ApiForbiddenResponse({ description: SPEND_REFUSALS })
  @ApiServiceUnavailableResponse({
    description: 'Spotlight’s duration or multiplier is not configured (`reason: "unconfigured"`).',
  })
  async spotlight(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<DatingSpotlightResponse> {
    return translateDatingError(async () => this.spotlights.use(actorOf(principal, request)));
  }

  @Get('spotlight')
  @ApiOperation({ summary: 'Your running or queued Spotlight window, if any.' })
  @ApiOkResponse({ type: DatingSpotlightStatusResponse })
  async spotlightStatus(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<DatingSpotlightStatusResponse> {
    return translateDatingError(async () => this.spotlights.status(actorOf(principal, request)));
  }

  @Get('liked-you')
  @ApiOperation({
    summary: 'The people who liked you — blurred, or in full with Liked You (DATE-5).',
    description:
      'Notes and SuperSwipes first, then newest. With `dating.liked_you.full` each person is shown and ' +
      'the filters apply; without it the answer is `mode: "blurred"`: how many, and for each only what ' +
      'the like carried and when. Like somebody back with `POST /me/dating/swipes` to match at once.',
  })
  @ApiOkResponse({ type: DatingLikedYouPageResponse })
  @ApiForbiddenResponse({
    description: 'Liked You is off here (`flag`) or Date Mode is off (`mode`).',
  })
  async likedYouPage(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Query() query: DatingLikedYouQueryDto,
  ): Promise<DatingLikedYouPageResponse> {
    return translateDatingError(async () =>
      this.likedYou.page(actorOf(principal, request), {
        ...(query.minAge === undefined ? {} : { minAge: query.minAge }),
        ...(query.maxAge === undefined ? {} : { maxAge: query.maxAge }),
        ...(query.maxDistanceKm === undefined ? {} : { maxDistanceKm: query.maxDistanceKm }),
        ...(query.verifiedOnly === undefined ? {} : { verifiedOnly: query.verifiedOnly }),
        ...(query.signal === undefined ? {} : { signal: query.signal }),
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
      }),
    );
  }

  @Get('discover')
  @ApiOperation({
    summary: 'Today’s Recommended for You (DATE-3).',
    description:
      '`discover.recommended_count` people, drawn once per day at `discover.refresh_time` local. Like ' +
      'or pass ("not for me") with `POST /me/dating/swipes`, or send a Note or a SuperSwipe; somebody ' +
      'acted on stays in today’s set with `open: false`.',
  })
  @ApiOkResponse({ type: DatingDiscoverPageResponse })
  @ApiForbiddenResponse({
    description: 'Discover is off here (`flag`) or Date Mode is off (`mode`).',
  })
  async discoverPage(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<DatingDiscoverPageResponse> {
    return translateDatingError(async () => this.discover.page(actorOf(principal, request)));
  }
}
