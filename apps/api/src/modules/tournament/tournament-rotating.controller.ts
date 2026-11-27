/**
 * `/api/v1/tournaments/:tournamentId/divisions/:divisionId/rotating…` —
 * rotating-partner divisions (`TRN-3`; TASK-248a, PDD §8.14, PRD §12 q1399,
 * q1420).
 *
 * | Route | Who |
 * |---|---|
 * | `POST …/rotating/rounds` | the organizer or a director: generate the next round |
 * | `GET …/rotating` | anybody (`TournamentRotatingPublicController`): rounds, games, standings |
 *
 * **No `@Requires()`** on the generation, the run routes' reasoning
 * (`TournamentMatchesController`, `TournamentSwissController`): the organizer
 * passes on the completion grant (`TournamentGate.assertMayRun`) and a director
 * acts on their staff row; `tournaments_rotating` is asked in the service.
 * Waived `universal` in the `@Requires` sweep. A second press finds the round
 * generated (409 `rotating_round_not_ready`), so a retry writes nothing twice.
 */

import { Controller, Get, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { TournamentRotatingView } from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { TournamentDivisionParamDto } from './dto/tournament.dto.js';
import { translateTournamentError } from './tournament.errors.js';
import { actorOf, type TournamentRequest } from './tournament-actor.js';
import { TournamentRotatingService } from './tournament-rotating.service.js';

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournaments/:tournamentId/divisions/:divisionId/rotating', version: '1' })
export class TournamentRotatingController {
  constructor(private readonly rotating: TournamentRotatingService) {}

  @Post('rounds')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Generate the next rotating-partner round once the one before is final (never an avoidable repeat partnership).',
  })
  @ApiOkResponse({ description: '`TournamentRotatingView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament, or no such division.' })
  @ApiConflictResponse({
    description: '`rotating_round_not_ready`: a game is still open, or every round is generated.',
  })
  @ApiForbiddenResponse({
    description: 'The organizer’s capability, or `tournaments_rotating`, is off.',
  })
  async generate(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentDivisionParamDto,
  ): Promise<TournamentRotatingView> {
    return translateTournamentError(async () =>
      this.rotating.generateRound(
        actorOf(principal, request),
        params.tournamentId,
        params.divisionId,
      ),
    );
  }
}

/** The public rotating-partner table (the public pages' rule): no account, no `@Requires()`. */
@ApiTags('tournaments')
@Public()
@Controller({ path: 'tournaments/:tournamentId/divisions/:divisionId/rotating', version: '1' })
export class TournamentRotatingPublicController {
  constructor(private readonly rotating: TournamentRotatingService) {}

  @Get()
  @ApiOperation({
    summary: 'A rotating-partner division’s rounds, games of four and individual standings.',
  })
  @ApiOkResponse({ description: '`TournamentRotatingView`.' })
  @ApiNotFoundResponse({ description: 'No such published rotating-partner division.' })
  async view(
    @Req() request: FlagRequestContext,
    @Param() params: TournamentDivisionParamDto,
  ): Promise<TournamentRotatingView> {
    return translateTournamentError(async () =>
      this.rotating.view(params.tournamentId, params.divisionId, buildFlagContext(request)),
    );
  }
}
