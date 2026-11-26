/**
 * `/api/v1/tournaments/:tournamentId/divisions/:divisionId/swiss…` — Swiss
 * divisions (`TRN-3`; TASK-248, PDD §8.14 "Swiss", PRD §12 q1396–q1398).
 *
 * | Route | Who |
 * |---|---|
 * | `POST …/swiss/rounds` | the organizer or a director: pair the next round |
 * | `GET …/swiss` | anybody (`TournamentSwissPublicController`): rounds, byes, standings |
 *
 * **No `@Requires()`** on the pairing, the run routes' reasoning
 * (`TournamentMatchesController`): the organizer passes on the completion grant
 * (`TournamentGate.assertMayRun`) and a director acts on their staff row; the
 * `tournaments_swiss` flag is asked in the service. Waived `universal` in the
 * `@Requires` sweep. A second press finds the round paired (409
 * `swiss_round_not_ready`), so a retry pairs nothing twice.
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
import type { TournamentSwissView } from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { TournamentDivisionParamDto } from './dto/tournament.dto.js';
import { translateTournamentError } from './tournament.errors.js';
import { actorOf, type TournamentRequest } from './tournament-actor.js';
import { TournamentSwissService } from './tournament-swiss.service.js';

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournaments/:tournamentId/divisions/:divisionId/swiss', version: '1' })
export class TournamentSwissController {
  constructor(private readonly swiss: TournamentSwissService) {}

  @Post('rounds')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Pair the next Swiss round once the one before is final (never a needless rematch).',
  })
  @ApiOkResponse({ description: '`TournamentSwissView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament, or no such division.' })
  @ApiConflictResponse({
    description: '`swiss_round_not_ready`: a match is still open, or every round is paired.',
  })
  @ApiForbiddenResponse({
    description: 'The organizer’s capability, or `tournaments_swiss`, is off.',
  })
  async pair(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentDivisionParamDto,
  ): Promise<TournamentSwissView> {
    return translateTournamentError(async () =>
      this.swiss.pairRound(actorOf(principal, request), params.tournamentId, params.divisionId),
    );
  }
}

/** The public Swiss table (the public pages' rule): no account, no `@Requires()`. */
@ApiTags('tournaments')
@Public()
@Controller({ path: 'tournaments/:tournamentId/divisions/:divisionId/swiss', version: '1' })
export class TournamentSwissPublicController {
  constructor(private readonly swiss: TournamentSwissService) {}

  @Get()
  @ApiOperation({ summary: 'A Swiss division’s rounds, byes and standings with tie-breaks.' })
  @ApiOkResponse({ description: '`TournamentSwissView`.' })
  @ApiNotFoundResponse({ description: 'No such published Swiss division.' })
  async view(
    @Req() request: FlagRequestContext,
    @Param() params: TournamentDivisionParamDto,
  ): Promise<TournamentSwissView> {
    return translateTournamentError(async () =>
      this.swiss.view(params.tournamentId, params.divisionId, buildFlagContext(request)),
    );
  }
}
