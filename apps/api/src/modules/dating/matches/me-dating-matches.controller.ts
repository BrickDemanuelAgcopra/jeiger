/**
 * `/me/dating/matches` — the viewer's matches and the three acts on one
 * (P67 · `DATE-4`; feature map §15 row 5 "Match, chat").
 *
 * `extend` and `rematch` carry `@Requires` on the two quota-kind keys feature
 * map §29 sells (`dating.extend`, `dating.rematch`): the guard spends the
 * unit and `EntitlementInterceptor` hands it back when the service refuses.
 * `unmatch` carries no `@Requires()` and is waived `universal` in the sweep
 * (`test/requires-sweep.e2e.test.ts`): leaving a relation is every account's,
 * §29 sells no tier of it, and a person who could not unmatch would be held
 * in one. Every read is the viewer's own side of the row; the other person's
 * rule inputs never leave the service.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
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
import type { DatingMatchPage } from '@jeiger/contracts';

import type { EntitlementRequest } from '../../entitlement/can/entitlement-context.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { translateDatingError } from '../dating-errors.js';
import {
  DatingMatchIdParams,
  DatingMatchPageResponse,
  DatingMatchResponse,
  DatingMatchesQueryDto,
  DatingUnmatchDto,
  DatingVerificationRequestResponse,
  DatingUnmatchResponse,
} from '../dto/dating.dto.js';
import { actorOf } from '../preferences/me-dating-filters.controller.js';
import { MatchService } from './match.service.js';
import { MatchVerificationRequestService } from './match-verification-request.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('dating')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/dating/matches', version: '1' })
export class MeDatingMatchesController {
  constructor(
    private readonly matches: MatchService,
    private readonly verificationRequests: MatchVerificationRequestService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Your matches, newest first (DATE-4).',
    description:
      'Each match carries who must move first (`you`, `them` or `either`), the Opening-Move ' +
      'bypass, the first-move deadline, whether the timer is paused for Date Mode, what an ' +
      'extend or a rematch would answer, and whether you may write into the chat right now — ' +
      'the same decision the send route makes. A deadline that has passed reads `expired` even ' +
      'before the worker has flipped the row.',
  })
  @ApiOkResponse({ type: DatingMatchPageResponse })
  async list(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Query() query: DatingMatchesQueryDto,
  ): Promise<DatingMatchPage> {
    return translateDatingError(async () =>
      this.matches.list(actorOf(principal, request), {
        status: query.status,
        cursor: query.cursor ?? null,
        limit: query.limit ?? 20,
      }),
    );
  }

  @Get(':matchId')
  @ApiOperation({ summary: 'One of your matches (DATE-4).' })
  @ApiOkResponse({ type: DatingMatchResponse })
  @ApiNotFoundResponse({ description: 'No such match of yours.' })
  async get(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DatingMatchIdParams,
  ): Promise<DatingMatchResponse> {
    return translateDatingError(async () =>
      this.matches.get(actorOf(principal, request), params.matchId),
    );
  }

  @Post(':matchId/extend')
  @HttpCode(HttpStatus.OK)
  @Requires('dating.extend')
  @ApiOperation({
    summary:
      'Extend the first-move window (+`match.extend_hours`), up to `match.extend_limit` (DATE-4).',
    description:
      'Spends one `dating.extend` unit. Only a running window can be extended: a match that ' +
      'has been written to, is paused, has expired or has reached the limit is refused with the ' +
      'reason, and the unit is handed back.',
  })
  @ApiOkResponse({ type: DatingMatchResponse })
  @ApiForbiddenResponse({ description: 'The `can()` pipeline refused `dating.extend`.' })
  @ApiNotFoundResponse({ description: 'No such match of yours.' })
  @ApiConflictResponse({
    description:
      'Nothing to extend (`reason`: not_active, already_moved, expired, paused, limit_reached).',
  })
  @ApiServiceUnavailableResponse({ description: '`match.extend_limit` is not configured.' })
  async extend(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DatingMatchIdParams,
  ): Promise<DatingMatchResponse> {
    return translateDatingError(async () =>
      this.matches.extend(actorOf(principal, request), params.matchId),
    );
  }

  @Post(':matchId/rematch')
  @HttpCode(HttpStatus.OK)
  @Requires('dating.rematch')
  @ApiOperation({
    summary: 'Reopen an expired match with a fresh first-move window (DATE-4).',
    description:
      'Spends one `dating.rematch` unit. Only an expired match can be rematched; an unmatched ' +
      'pair is closed for good. The chat comes back for both and both are told.',
  })
  @ApiOkResponse({ type: DatingMatchResponse })
  @ApiForbiddenResponse({ description: 'The `can()` pipeline refused `dating.rematch`.' })
  @ApiNotFoundResponse({ description: 'No such match of yours.' })
  @ApiConflictResponse({ description: 'Not expired, or unmatched (`reason`).' })
  async rematch(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DatingMatchIdParams,
  ): Promise<DatingMatchResponse> {
    return translateDatingError(async () =>
      this.matches.rematch(actorOf(principal, request), params.matchId),
    );
  }

  @Post(':matchId/unmatch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'End a match, optionally reporting the other person (DATE-4).',
    description:
      'Terminal: the chat is hidden for both and the pair never returns to either feed. A ' +
      '`report` is filed with Trust & Safety after the unmatch; `reported: false` beside a ' +
      'report means it could not be filed and the unmatch stands. Idempotent.',
  })
  @ApiOkResponse({ type: DatingUnmatchResponse })
  @ApiBadRequestResponse({ description: 'A report without a reason.' })
  @ApiNotFoundResponse({ description: 'No such match of yours.' })
  async unmatch(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DatingMatchIdParams,
    @Body() body: DatingUnmatchDto,
  ): Promise<DatingUnmatchResponse> {
    const report =
      body.report === undefined
        ? undefined
        : {
            reason: body.report.reason,
            ...(body.report.note === undefined ? {} : { note: body.report.note }),
          };
    return translateDatingError(async () =>
      this.matches.unmatch(
        actorOf(principal, request),
        params.matchId,
        report === undefined ? {} : { report },
      ),
    );
  }

  @Post(':matchId/verification-request')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Ask your match to verify their photos (VER-1).',
    description:
      'Once per match: asking again answers `already_sent` and sends nothing. Refused when the ' +
      'match is not active or your match already holds a verification badge. No `@Requires()`: ' +
      'a safety request no plan sells.',
  })
  @ApiOkResponse({ type: DatingVerificationRequestResponse })
  @ApiNotFoundResponse({ description: 'No such match of yours.' })
  @ApiConflictResponse({ description: '`match_inactive` or `already_verified`.' })
  async requestVerification(
    @CurrentUser() principal: Principal,
    @Param() params: DatingMatchIdParams,
  ): Promise<DatingVerificationRequestResponse> {
    return translateDatingError(async () =>
      this.verificationRequests.ask(principal.id, params.matchId),
    );
  }
}
