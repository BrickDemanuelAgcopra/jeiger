/**
 * Table tennis team ties (`TRN-3`, `TRN-7`, `TRN-10`; TASK-245b, PRD §12
 * q1440–q1443).
 *
 * | Route | Who |
 * |---|---|
 * | `GET /tournaments/:id/matches/:matchId/tie` | staff, or a player of either team |
 * | `POST /tournaments/:id/matches/:matchId/tie/rubbers` | staff, or a player of either team, until the tie's result is reported |
 *
 * **No `@Requires()`**, the scoring routes' reasoning: the organizer passes on the
 * completion grant (`TournamentGate.assertMayRun`), staff act on their staff row,
 * and a player recording their own rubber is no tier's capability (q543);
 * `tournaments_team_ties` is asked in the service. Waived `universal` in the
 * `@Requires` sweep. A rubber is recorded once (`(match, rubber)` unique), so a
 * retry answers 409 `tie_rubber_refused` (`rubber_recorded`) and repeats nothing.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { TournamentTieRubberInputSchema, type TournamentTieView } from '@jeiger/contracts';

import { asSubmitted } from '../../common/dto/as-submitted.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { TournamentMatchParamDto, TournamentTieRubberDto } from './dto/tournament.dto.js';
import { TournamentRejectedError, translateTournamentError } from './tournament.errors.js';
import { actorOf, type TournamentRequest } from './tournament-actor.js';
import { TournamentTieService } from './tournament-tie.service.js';

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournaments/:tournamentId', version: '1' })
export class TournamentTieController {
  constructor(private readonly ties: TournamentTieService) {}

  @Get('matches/:matchId/tie')
  @ApiOperation({ summary: 'A table tennis team tie: its rubbers in order and how it stands.' })
  @ApiOkResponse({ description: '`TournamentTieView`.' })
  @ApiNotFoundResponse({ description: 'Not staff and not a player of either team.' })
  @ApiUnprocessableEntityResponse({ description: '`not_team_tie`.' })
  async tie(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
  ): Promise<TournamentTieView> {
    return translateTournamentError(async () =>
      this.ties.tie(actorOf(principal, request), params.tournamentId, params.matchId),
    );
  }

  @Post('matches/:matchId/tie/rubbers')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Record the next rubber of a team tie; the rubber that decides the tie reports its result.',
  })
  @ApiOkResponse({ description: '`TournamentTieView`.' })
  @ApiNotFoundResponse({ description: 'No such match, or not yours to record.' })
  @ApiConflictResponse({
    description:
      '`tie_rubber_refused` (after the clinch, out of order, already recorded) or `transition`.',
  })
  @ApiUnprocessableEntityResponse({ description: '`invalid_score` or `not_team_tie`.' })
  @ApiForbiddenResponse({
    description: 'The organizer’s capability, or `tournaments_team_ties`, is off.',
  })
  async record(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
    @Body() body: TournamentTieRubberDto,
  ): Promise<TournamentTieView> {
    return translateTournamentError(async () => {
      const parsed = TournamentTieRubberInputSchema.safeParse({
        ...asSubmitted(body),
        games: body.games.map((game) => ({ a: game.a, b: game.b })),
        winner: body.winner ?? null,
      });
      if (!parsed.success) {
        throw new TournamentRejectedError('invalid_score', 'This request is not well formed.', {
          issues: parsed.error.issues.map((issue) => issue.path.map(String).join('.')),
        });
      }
      return this.ties.record(
        actorOf(principal, request),
        params.tournamentId,
        params.matchId,
        parsed.data,
      );
    });
  }
}
