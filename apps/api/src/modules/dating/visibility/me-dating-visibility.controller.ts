/**
 * `/me/dating/{visibility,snooze,incognito}` — Snooze and Incognito
 * (P71 · `DATE-7`; feature map §15).
 *
 * - `PUT /me/dating/snooze` — **no `@Requires()`**, waived `universal` in the
 *   sweep: §29 sells no tier of Snooze. Behind the `snooze_mode` flag, asked in
 *   the service.
 * - `DELETE /me/dating/snooze` and `DELETE /me/dating/incognito` — never
 *   gated (`self-service`): the way back is not a feature, and a lapsed plan
 *   or a flag turned off must not strand anybody hidden.
 * - `PUT /me/dating/incognito` — `@Requires('dating.incognito')`, the plan
 *   grant feature map §15 marks "(premium)".
 */

import { Body, Controller, Delete, Get, Put, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { DatingVisibility } from '@jeiger/contracts';

import type { EntitlementRequest } from '../../entitlement/can/entitlement-context.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { translateDatingError } from '../dating-errors.js';
import { DatingVisibilityResponse, SnoozeDto } from '../dto/dating-visibility.dto.js';
import { actorOf } from '../preferences/me-dating-filters.controller.js';
import { DatingVisibilityService } from './dating-visibility.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('dating')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/dating', version: '1' })
export class MeDatingVisibilityController {
  constructor(private readonly visibility: DatingVisibilityService) {}

  @Get('visibility')
  @ApiOperation({
    summary: 'Your Snooze and Incognito state, and the snooze lengths offered (DATE-7).',
  })
  @ApiOkResponse({ type: DatingVisibilityResponse })
  async view(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<DatingVisibility> {
    return translateDatingError(async () => this.visibility.view(actorOf(principal, request)));
  }

  @Put('snooze')
  @ApiOperation({
    summary: 'Snooze: hide from people, pause match timers, keep chats (DATE-7).',
    description:
      'For one of `snooze.durations` (`null` = indefinite), with an optional Away status your ' +
      'matches see. A second snooze replaces the first. Behind the `snooze_mode` flag.',
  })
  @ApiOkResponse({ type: DatingVisibilityResponse })
  @ApiBadRequestResponse({ description: 'A length not offered, or an unknown status.' })
  @ApiForbiddenResponse({ description: '`snooze_mode` is off here (`reason: flag`).' })
  async snooze(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: SnoozeDto,
  ): Promise<DatingVisibility> {
    return translateDatingError(async () =>
      this.visibility.snooze(actorOf(principal, request), {
        durationHours: body.durationHours,
        ...(body.statusKey === undefined ? {} : { statusKey: body.statusKey }),
      }),
    );
  }

  @Delete('snooze')
  @ApiOperation({ summary: 'End your snooze now (DATE-7). Idempotent; never gated.' })
  @ApiOkResponse({ type: DatingVisibilityResponse })
  async unsnooze(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<DatingVisibility> {
    return translateDatingError(async () => this.visibility.unsnooze(actorOf(principal, request)));
  }

  @Put('incognito')
  @Requires('dating.incognito')
  @ApiOperation({
    summary: 'Turn Incognito on: only people you like can see you (DATE-7).',
    description: 'A plan grant (`dating.incognito`). Idempotent.',
  })
  @ApiOkResponse({ type: DatingVisibilityResponse })
  @ApiForbiddenResponse({ description: 'The `can()` pipeline refused `dating.incognito`.' })
  async incognitoOn(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<DatingVisibility> {
    return translateDatingError(async () =>
      this.visibility.setIncognito(actorOf(principal, request), true),
    );
  }

  @Delete('incognito')
  @ApiOperation({ summary: 'Turn Incognito off (DATE-7). Idempotent; never gated.' })
  @ApiOkResponse({ type: DatingVisibilityResponse })
  async incognitoOff(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<DatingVisibility> {
    return translateDatingError(async () =>
      this.visibility.setIncognito(actorOf(principal, request), false),
    );
  }
}
