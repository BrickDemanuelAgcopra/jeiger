/**
 * Instant Match at an event (P87c · `EVT-10`; feature map §11 row 14).
 *
 * Two narrow controllers under `events/:eventId`, never one at `events/:id`:
 * a controller whose prefix is the whole of an event is a controller that can
 * shadow somebody else's route (P54, and P82b's sighting of it across
 * controllers).
 *
 * **No `@Requires()` on either.** §29's entitlement matrix sells no tier of
 * Instant Match, so there is no feature key to name — one that no plan grants
 * would refuse every account at `can()`'s `plan` step (PRD §12 q543). The gate
 * is the `instant_match` flag, asked by the service in the caller's own
 * context, and the sweep waives both routes as `universal`.
 *
 * Both carry `InvitationThrottle()`: minting and redeeming a bearer
 * credential is what that bucket is for, and the scan is a route that takes a
 * guessable token in a body and looks it up.
 */

import { Body, Controller, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { EventDatingCode, InstantMatchResult } from '@jeiger/contracts';

import { InvitationThrottle } from '../../../security/throttle-buckets.js';
import type { EntitlementRequest } from '../../entitlement/can/entitlement-context.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { translateDatingError } from '../dating-errors.js';
import {
  EventDatingCodeResponse,
  InstantMatchEventParamDto,
  InstantMatchResultResponse,
  InstantMatchScanDto,
} from '../dto/instant-match.dto.js';
import { actorOf } from '../preferences/me-dating-filters.controller.js';
import { InstantMatchService } from './instant-match.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('dating')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'events/:eventId/dating-code', version: '1' })
export class EventDatingCodeController {
  constructor(private readonly instant: InstantMatchService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Your Instant Match code for this event (EVT-10).',
    description:
      'A POST because it **mints**: the code is shown once and every later ask replaces it, ' +
      'which is what makes a forwarded screenshot stop working. Only its SHA-256 is stored. ' +
      'A code is **single-use** — one showing is one match — so ask for another after somebody ' +
      'scans it. You need Date Mode on and a place on this event’s attendee list; the answer ' +
      'carries the window, so a screen can say when scanning opens rather than only that it has not.',
  })
  @ApiOkResponse({ type: EventDatingCodeResponse })
  @ApiForbiddenResponse({
    description:
      '`reason: "flag"` — Instant Match is off here; `reason: "mode"` — Date Mode is off.',
  })
  @ApiNotFoundResponse({ description: 'No such event, or one you may not see.' })
  @ApiConflictResponse({
    description: '`event_not_eligible` or `scanner_not_attending`: not your event to be at.',
  })
  @ApiServiceUnavailableResponse({ description: 'The attendee list could not be read.' })
  async mint(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: InstantMatchEventParamDto,
  ): Promise<EventDatingCode> {
    return translateDatingError(async () =>
      this.instant.mint(actorOf(principal, request), params.eventId),
    );
  }
}

@ApiTags('dating')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'events/:eventId/instant-matches', version: '1' })
export class InstantMatchController {
  constructor(private readonly instant: InstantMatchService) {}

  @Post()
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Scan another attendee’s Instant Match code (EVT-10).',
    description:
      'Opens a match when both of you are in Date Mode, both are on this event’s attendee list ' +
      'and the event’s window is open. **No like is written** — nobody liked anybody — and the ' +
      'match records that it came from a scan at this event. The code is spent: presenting it ' +
      'again from the same phone answers the same match, and from anybody else’s answers 409.',
  })
  @ApiCreatedResponse({ type: InstantMatchResultResponse })
  @ApiBadRequestResponse({ description: 'That is your own code.' })
  @ApiForbiddenResponse({
    description:
      '`reason: "flag"` — Instant Match is off here; `reason: "mode"` — Date Mode is off.',
  })
  @ApiNotFoundResponse({
    description: 'No such event, no such code on it, or that person is not available.',
  })
  @ApiConflictResponse({
    description:
      '`not_open`, `closed`, `event_not_eligible`, `scanner_not_attending`, ' +
      '`holder_not_attending`, or `code_used`.',
  })
  @ApiServiceUnavailableResponse({ description: 'The attendee list could not be read.' })
  async scan(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: InstantMatchEventParamDto,
    @Body() body: InstantMatchScanDto,
  ): Promise<InstantMatchResult> {
    return translateDatingError(async () =>
      this.instant.scan(actorOf(principal, request), params.eventId, body.code),
    );
  }
}
