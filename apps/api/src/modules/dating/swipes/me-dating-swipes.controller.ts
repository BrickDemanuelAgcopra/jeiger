/**
 * `/api/v1/me/dating/swipes` — the swipe feed's writes and its status
 * (`DATE-1`; feature map §15 row 1; P66 · TASK-066).
 *
 * The feed itself is `GET /me/dating/candidates` (P65) with this task's
 * `'swipes'` exclusion registered: a person swiped on leaves the page, and the
 * cursor keeps paging the engine's order. Three routes here:
 *
 * - `POST /me/dating/swipes` — like or pass. **No `@Requires()`**, and the
 *   sweep waives it `universal`: feature map §29 sells no tier of a swipe —
 *   what it sells is the *ceiling* (`dating.daily_like_quota`) and the way
 *   past it (`dating.likes.unlimited`), and both are asked **service-side**
 *   in `LikeQuotaService`, the `EventCapabilities` precedent: the gate is a
 *   `can()` inside the service because a pass and a like share one route and
 *   only one of them is metered. Date Mode is checked there too (403 `mode`).
 *   A quota refusal is 403 `{ reason: 'quota', resetsAt }`, the guard's own
 *   shape, so a client renders one sentence for both.
 * - `POST /me/dating/swipes/backtrack` — `@Requires('dating.backtrack')`, a
 *   real gate: feature map §29 lists Backtrack in the matrix.
 * - `GET /me/dating/swipes` — the like quota and whether Backtrack has
 *   anything to undo, without spending anything.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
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
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { translateDatingError } from '../dating-errors.js';
import {
  DatingBacktrackResponse,
  DatingSwipeDto,
  DatingSwipeResponse,
  DatingSwipeStatusResponse,
} from '../dto/dating.dto.js';
import { actorOf } from '../preferences/me-dating-filters.controller.js';
import { SwipeService } from './swipe.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('dating')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/dating/swipes', version: '1' })
export class MeDatingSwipesController {
  constructor(private readonly swipes: SwipeService) {}

  @Get()
  @ApiOperation({
    summary: 'Your like quota and whether Backtrack has a pass to undo (DATE-1).',
    description:
      '`likes` is the daily quota as it stands — `unlimited` under `dating.likes.unlimited`, ' +
      'otherwise the limit, what is left and when it resets. `backtrack.allowed` is ' +
      '`can("dating.backtrack")` without spending anything; `undoable` is the pass Backtrack ' +
      'would undo right now, or `null`.',
  })
  @ApiOkResponse({ type: DatingSwipeStatusResponse })
  @ApiForbiddenResponse({ description: 'Date Mode is off (`reason: "mode"`).' })
  async status(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<DatingSwipeStatusResponse> {
    return translateDatingError(async () => this.swipes.status(actorOf(principal, request)));
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Like (right) or pass (left) on a person (DATE-1).',
    description:
      'A like spends one of today’s likes unless you hold `dating.likes.unlimited`; a pass is ' +
      'free. The same swipe sent twice is answered once (`recorded: false`) and spends nothing; ' +
      'the other swipe on a pair you already swiped is refused — only Backtrack reopens a pair. ' +
      '`mutual` says the other person holds a live like on you.',
  })
  @ApiOkResponse({ type: DatingSwipeResponse })
  @ApiBadRequestResponse({ description: 'Not a uuid, not one of `like`/`pass`, or yourself.' })
  @ApiForbiddenResponse({
    description:
      'Date Mode is off (`reason: "mode"`), or today’s likes are used (`reason: "quota"`, `resetsAt`).',
  })
  @ApiNotFoundResponse({ description: 'That person is not available to you.' })
  @ApiConflictResponse({
    description: 'You already swiped the other way (`reason: "already_swiped"`).',
  })
  @ApiServiceUnavailableResponse({
    description: 'The like quota is not configured, or the block list is unreachable.',
  })
  async swipe(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: DatingSwipeDto,
  ): Promise<DatingSwipeResponse> {
    return translateDatingError(async () =>
      this.swipes.swipe(actorOf(principal, request), {
        targetId: body.targetId,
        action: body.action,
      }),
    );
  }

  @Post('backtrack')
  @HttpCode(HttpStatus.OK)
  @Requires('dating.backtrack')
  @ApiOperation({
    summary: 'Undo your last pass — Backtrack (DATE-1).',
    description:
      'Undoes your most recent swipe if it is a pass that has not been undone. A like cannot be ' +
      'undone, and a backtrack cannot be chained. The person returns to your feed; put this ' +
      'card back on top yourself, because the cached ordering catches up within ' +
      '`dating.candidate_cache_seconds`.',
  })
  @ApiOkResponse({ type: DatingBacktrackResponse })
  @ApiConflictResponse({
    description: 'Nothing to undo, or the last swipe was a like (`reason`).',
  })
  async backtrack(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<DatingBacktrackResponse> {
    return translateDatingError(async () => this.swipes.backtrack(actorOf(principal, request)));
  }
}
