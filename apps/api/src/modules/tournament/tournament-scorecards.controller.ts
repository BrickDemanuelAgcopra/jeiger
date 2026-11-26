/**
 * `/api/v1/tournaments/:tournamentId/divisions/:divisionId/…` — golf and
 * bowling divisions (`TRN-3`, `TRN-10`; TASK-247, PDD §8.14 "Aggregate
 * divisions", PRD §12 q1387–q1395).
 *
 * | Route | Who |
 * |---|---|
 * | `PUT …/course` | the organizer or a director (golf) |
 * | `POST …/rounds/:round/start-list` | the organizer or a director |
 * | `GET …/scorecards` | staff, or a player of the division |
 * | `PUT …/scorecards/:entryId/rounds/:round` | staff, or a player of the entry |
 * | `POST …/stepladder` | the organizer or a director (bowling) |
 * | `POST …/stepladder/games` | staff |
 * | `GET …/leaderboard` | anybody (`TournamentLeaderboardPublicController`) |
 *
 * **No `@Requires()`**, the scoring routes' reasoning
 * (`TournamentMatchesController`): the organizer passes on the completion grant
 * (`TournamentGate.assertMayRun`), staff act on their staff row with the sport's
 * flags on in their own context, and a player recording their own card is no
 * tier's capability (q543). Waived `universal` in the `@Requires` sweep.
 *
 * The card and stepladder writes carry a version (a stale write is 409
 * `scorecard_stale`), so a retry repeats nothing; the stepladder's writes also
 * take an `Idempotency-Key`, as the match results do.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  TournamentScorecardInputSchema,
  TournamentStartListInputSchema,
  type TournamentGolfCourseView,
  type TournamentLeaderboardView,
  type TournamentScorecardView,
  type TournamentScorecardsView,
} from '@jeiger/contracts';

import { asSubmitted } from '../../common/dto/as-submitted.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { TournamentDivisionParamDto } from './dto/tournament.dto.js';
import {
  TournamentGolfCourseDto,
  TournamentRoundParamDto,
  TournamentScorecardDto,
  TournamentScorecardParamDto,
  TournamentStartListDto,
  TournamentStepladderGameDto,
} from './dto/tournament-scorecard.dto.js';
import { TournamentRejectedError, translateTournamentError } from './tournament.errors.js';
import { actorOf, type TournamentRequest } from './tournament-actor.js';
import { TournamentScorecardService } from './tournament-scorecard.service.js';

const RUN_REFUSAL = 'The organizer’s capability was refused (no completion grant covers it).';

function malformed(issues: readonly { readonly path: readonly PropertyKey[] }[]): never {
  throw new TournamentRejectedError('invalid_scorecard', 'This request is not well formed.', {
    issues: issues.map((issue) => issue.path.map(String).join('.')),
  });
}

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournaments/:tournamentId/divisions/:divisionId', version: '1' })
export class TournamentScorecardsController {
  constructor(private readonly scorecards: TournamentScorecardService) {}

  @Put('course')
  @ApiOperation({ summary: 'Set a golf division’s course: ratings, par and stroke index (q1388).' })
  @ApiOkResponse({ description: '`TournamentGolfCourseView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament, or no such golf division.' })
  @ApiConflictResponse({ description: 'Cards are recorded against the course already.' })
  @ApiUnprocessableEntityResponse({ description: '`invalid_course`.' })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async course(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentDivisionParamDto,
    @Body() body: TournamentGolfCourseDto,
  ): Promise<TournamentGolfCourseView> {
    return translateTournamentError(async () =>
      this.scorecards.setCourse(
        actorOf(principal, request),
        params.tournamentId,
        params.divisionId,
        body.course,
      ),
    );
  }

  @Post('rounds/:round/start-list')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Make a round’s start list: tee times, a shotgun, or squads on lane pairs.',
  })
  @ApiOkResponse({ description: '`TournamentScorecardsView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament, or no such division or round.' })
  @ApiUnprocessableEntityResponse({ description: '`start_list_invalid`, naming the problem.' })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async startList(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentRoundParamDto,
    @Body() body: TournamentStartListDto,
  ): Promise<TournamentScorecardsView> {
    return translateTournamentError(async () => {
      const parsed = TournamentStartListInputSchema.safeParse(asSubmitted(body));
      if (!parsed.success) malformed(parsed.error.issues);
      return this.scorecards.setStartList(
        actorOf(principal, request),
        params.tournamentId,
        params.divisionId,
        params.round,
        parsed.data,
      );
    });
  }

  @Get('scorecards')
  @ApiOperation({ summary: 'Every card of the division, and which ones I may record.' })
  @ApiOkResponse({ description: '`TournamentScorecardsView`.' })
  @ApiNotFoundResponse({ description: 'Not staff and not a player of the division.' })
  async list(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentDivisionParamDto,
  ): Promise<TournamentScorecardsView> {
    return translateTournamentError(async () =>
      this.scorecards.scorecards(
        actorOf(principal, request),
        params.tournamentId,
        params.divisionId,
      ),
    );
  }

  @Put('scorecards/:entryId/rounds/:round')
  @ApiOperation({
    summary: 'Record a card: scores and the handicap inputs as entered (never issued).',
  })
  @ApiOkResponse({ description: '`TournamentScorecardView`.' })
  @ApiNotFoundResponse({ description: 'No such entry or round, or not yours to record.' })
  @ApiConflictResponse({ description: '`scorecard_stale`: the card moved since it was read.' })
  @ApiUnprocessableEntityResponse({ description: '`invalid_scorecard` or `course_required`.' })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async record(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentScorecardParamDto,
    @Body() body: TournamentScorecardDto,
  ): Promise<TournamentScorecardView> {
    return translateTournamentError(async () => {
      const parsed = TournamentScorecardInputSchema.safeParse(asSubmitted(body));
      if (!parsed.success) malformed(parsed.error.issues);
      return this.scorecards.record(
        actorOf(principal, request),
        params.tournamentId,
        params.divisionId,
        params.entryId,
        params.round,
        parsed.data,
      );
    });
  }

  @Post('stepladder')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Seed a bowling stepladder from the complete qualifying leaderboard.' })
  @ApiOkResponse({ description: '`TournamentLeaderboardView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament, or no such division.' })
  @ApiConflictResponse({ description: '`stepladder_exists` or `stepladder_not_ready`.' })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async seedStepladder(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentDivisionParamDto,
  ): Promise<TournamentLeaderboardView> {
    return translateTournamentError(async () =>
      this.scorecards.seedStepladder(
        actorOf(principal, request),
        params.tournamentId,
        params.divisionId,
      ),
    );
  }

  @Post('stepladder/games')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Record the stepladder’s next game (totals; the roll-off on a tie).' })
  @ApiOkResponse({ description: '`TournamentLeaderboardView`.' })
  @ApiNotFoundResponse({ description: 'Not staff, or no such division.' })
  @ApiConflictResponse({ description: 'Decided already, not seeded, or `scorecard_stale`.' })
  @ApiUnprocessableEntityResponse({ description: '`invalid_stepladder_game`.' })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async stepladderGame(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentDivisionParamDto,
    @Body() body: TournamentStepladderGameDto,
  ): Promise<TournamentLeaderboardView> {
    return translateTournamentError(async () =>
      this.scorecards.recordStepladderGame(
        actorOf(principal, request),
        params.tournamentId,
        params.divisionId,
        { a: body.a, b: body.b, winner: body.winner ?? null, version: body.version },
      ),
    );
  }
}

/** The public leaderboard (the public pages' rule): no account, no `@Requires()`. */
@ApiTags('tournaments')
@Public()
@Controller({ path: 'tournaments/:tournamentId/divisions/:divisionId', version: '1' })
export class TournamentLeaderboardPublicController {
  constructor(private readonly scorecards: TournamentScorecardService) {}

  @Get('leaderboard')
  @ApiOperation({
    summary: 'A golf or bowling division’s leaderboards, computed from its cards (TRN-3).',
  })
  @ApiOkResponse({ description: '`TournamentLeaderboardView`.' })
  @ApiNotFoundResponse({ description: 'No such published golf or bowling division.' })
  async leaderboard(
    @Req() request: FlagRequestContext,
    @Param() params: TournamentDivisionParamDto,
  ): Promise<TournamentLeaderboardView> {
    return translateTournamentError(async () =>
      this.scorecards.leaderboard(
        params.tournamentId,
        params.divisionId,
        buildFlagContext(request),
      ),
    );
  }
}
