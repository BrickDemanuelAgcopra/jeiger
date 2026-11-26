/**
 * `/api/v1/tournaments/:tournamentId/matches` — scoring, confirmation, disputes,
 * rulings, corrections, calls and courts (`TRN-6`, `TRN-7`; TASK-244d, PDD
 * §8.14 "Scoring", PRD §12 q1370).
 *
 * | Route | Who |
 * |---|---|
 * | `GET /matches`, `GET /matches/:matchId` | staff (every match) or a player (their own) |
 * | `POST …/:matchId/report` | a player of the match, or staff |
 * | `POST …/:matchId/confirm`, `…/dispute` | the side that did not report |
 * | `POST …/:matchId/ruling`, `…/correction`, `…/correction/uphold`, `…/correction/reject` | the organizer or a director |
 * | `PUT /matches/schedule`, `PUT …/:matchId/schedule` | the organizer or a director |
 * | `POST …/:matchId/call`, `…/start` | the organizer, a director or a scorer |
 * | `GET`/`PUT /tournaments/:id/court-groups` (TASK-246, q1384) | the organizer or a director |
 *
 * TASK-246 (q1385): a schedule item may name the match's work team
 * (`workEntryId`: `null` clears it, absent keeps it).
 *
 * **No `@Requires()`**, the run routes' reasoning (`TournamentsController`,
 * `TournamentPaymentsController`): the organizer passes on the tournament's
 * completion grant (`TournamentGate.assertMayRun`), a director or scorer holds no
 * plan and acts on their `tournament_staff` row with the tournaments flags on in
 * their own context, and a player scoring their own match is no tier's
 * capability (q543). Waived `universal` in the `@Requires` sweep. Anybody else
 * gets the 404 a missing match gets.
 *
 * The result writes take an `Idempotency-Key`: a retried report or confirmation
 * must not be a second row in an append-only log.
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
  TournamentCourtGroupsSchema,
  type MatchReport,
  type TournamentCourtGroupsView,
  type TournamentMatchDetailView,
} from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  TournamentCourtGroupsDto,
  TournamentMatchParamDto,
  TournamentMatchReasonDto,
  TournamentMatchReportDto,
  TournamentMatchRulingDto,
  TournamentMatchScheduleDto,
  TournamentParamDto,
  TournamentScheduleBatchDto,
} from './dto/tournament.dto.js';
import { TournamentRejectedError, translateTournamentError } from './tournament.errors.js';
import { actorOf, type TournamentRequest } from './tournament-actor.js';
import { TournamentMatchService, type ScheduleItem } from './tournament-match.service.js';

/** The report a body sent, built field by field (never the DTO instance itself). */
function reportOf(body: TournamentMatchReportDto): MatchReport {
  return {
    outcome: body.outcome,
    games: body.games.map((game) => ({ a: game.a, b: game.b })),
    winner: body.winner ?? null,
  };
}

function scheduleItemOf(matchId: string, body: TournamentMatchScheduleDto): ScheduleItem {
  return {
    matchId,
    courtLabel: body.courtLabel === null ? null : body.courtLabel.trim(),
    scheduledAt: body.scheduledAt === null ? null : new Date(body.scheduledAt),
    ...(body.workEntryId === undefined ? {} : { workEntryId: body.workEntryId }),
  };
}

const RUN_REFUSAL = 'The organizer’s capability was refused (no completion grant covers it).';

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournaments/:tournamentId/matches', version: '1' })
export class TournamentMatchesController {
  constructor(private readonly matches: TournamentMatchService) {}

  @Get()
  @ApiOperation({ summary: 'Every match for the staff; my own matches for a player.' })
  @ApiOkResponse({ description: '`TournamentMatchDetailView[]`.' })
  @ApiNotFoundResponse({ description: 'No such published tournament.' })
  async list(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
  ): Promise<TournamentMatchDetailView[]> {
    return translateTournamentError(async () =>
      this.matches.myMatches(actorOf(principal, request), params.tournamentId),
    );
  }

  @Put('schedule')
  @ApiOperation({
    summary: 'Set or clear many matches’ courts and times, checked together (TRN-6).',
  })
  @ApiOkResponse({ description: '`TournamentMatchDetailView[]`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament, or no such match.' })
  @ApiConflictResponse({
    description: 'A clash (`schedule_conflict`, each problem named) or a match already started.',
  })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async scheduleMany(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
    @Body() body: TournamentScheduleBatchDto,
  ): Promise<TournamentMatchDetailView[]> {
    return translateTournamentError(async () =>
      this.matches.schedule(
        actorOf(principal, request),
        params.tournamentId,
        body.items.map((item) => scheduleItemOf(item.matchId, item)),
      ),
    );
  }

  @Get(':matchId')
  @ApiOperation({ summary: 'One match, its result and what I may do with it.' })
  @ApiOkResponse({ description: '`TournamentMatchDetailView`.' })
  @ApiNotFoundResponse({ description: 'No such match, or not one of yours.' })
  async match(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
  ): Promise<TournamentMatchDetailView> {
    return translateTournamentError(async () =>
      this.matches.matchView(actorOf(principal, request), params.tournamentId, params.matchId),
    );
  }

  @Post(':matchId/report')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Report a score; the other side is asked to confirm it.' })
  @ApiOkResponse({ description: '`TournamentMatchDetailView`.' })
  @ApiNotFoundResponse({ description: 'No such match, or not one of yours.' })
  @ApiConflictResponse({ description: 'Already reported, or both sides are not known yet.' })
  @ApiUnprocessableEntityResponse({
    description: 'The score breaks the frozen ruleset (`invalid_score`, naming the problem).',
  })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async report(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
    @Body() body: TournamentMatchReportDto,
  ): Promise<TournamentMatchDetailView> {
    return translateTournamentError(async () =>
      this.matches.report(
        actorOf(principal, request),
        params.tournamentId,
        params.matchId,
        reportOf(body),
      ),
    );
  }

  @Post(':matchId/confirm')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Confirm the score the other side reported; the result is final.' })
  @ApiOkResponse({ description: '`TournamentMatchDetailView`.' })
  @ApiNotFoundResponse({ description: 'No such match, or not one of yours.' })
  @ApiConflictResponse({
    description: 'Nothing to confirm, or you reported it (`own_report`).',
  })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async confirm(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
  ): Promise<TournamentMatchDetailView> {
    return translateTournamentError(async () =>
      this.matches.confirm(actorOf(principal, request), params.tournamentId, params.matchId),
    );
  }

  @Post(':matchId/dispute')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Dispute the score the other side reported; a director rules on it.',
  })
  @ApiOkResponse({ description: '`TournamentMatchDetailView`.' })
  @ApiNotFoundResponse({ description: 'No such match, or not one of yours.' })
  @ApiConflictResponse({
    description:
      'Nothing to dispute, you reported it (`own_report`), or it confirmed itself ' +
      '(`confirm_window_closed`).',
  })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async dispute(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
    @Body() body: TournamentMatchReasonDto,
  ): Promise<TournamentMatchDetailView> {
    return translateTournamentError(async () =>
      this.matches.dispute(
        actorOf(principal, request),
        params.tournamentId,
        params.matchId,
        body.reason.trim(),
      ),
    );
  }

  @Post(':matchId/ruling')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Decide a reported or disputed match’s result, with the reason.' })
  @ApiOkResponse({ description: '`TournamentMatchDetailView`.' })
  @ApiNotFoundResponse({ description: 'No such match, or you are not its director.' })
  @ApiConflictResponse({ description: 'The match is not waiting for a ruling.' })
  @ApiUnprocessableEntityResponse({ description: 'The score breaks the frozen ruleset.' })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async rule(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
    @Body() body: TournamentMatchRulingDto,
  ): Promise<TournamentMatchDetailView> {
    return translateTournamentError(async () =>
      this.matches.rule(
        actorOf(principal, request),
        params.tournamentId,
        params.matchId,
        reportOf(body),
        body.reason.trim(),
      ),
    );
  }

  @Post(':matchId/correction')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'Correct a final result, with the reason. Matches not yet started are re-seated; when ' +
      'a started match would change, the correction is recorded and waits for a ruling.',
  })
  @ApiOkResponse({ description: '`TournamentMatchDetailView`.' })
  @ApiNotFoundResponse({ description: 'No such match, or you are not its director.' })
  @ApiConflictResponse({
    description:
      'Not final, or a correction already waits; `ruling_required` (recorded, naming ' +
      '`affectedMatchIds`) when a later match it changes has started.',
  })
  @ApiUnprocessableEntityResponse({ description: 'The score breaks the frozen ruleset.' })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async correct(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
    @Body() body: TournamentMatchRulingDto,
  ): Promise<TournamentMatchDetailView> {
    return translateTournamentError(async () =>
      this.matches.correct(
        actorOf(principal, request),
        params.tournamentId,
        params.matchId,
        reportOf(body),
        body.reason.trim(),
      ),
    );
  }

  @Post(':matchId/correction/uphold')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'Uphold a correction waiting for a ruling: it becomes the result; matches already ' +
      'started stand as played.',
  })
  @ApiOkResponse({ description: '`TournamentMatchDetailView`.' })
  @ApiNotFoundResponse({ description: 'No such match, or you are not its director.' })
  @ApiConflictResponse({ description: 'No correction is waiting.' })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async upholdCorrection(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
    @Body() body: TournamentMatchReasonDto,
  ): Promise<TournamentMatchDetailView> {
    return translateTournamentError(async () =>
      this.matches.upholdCorrection(
        actorOf(principal, request),
        params.tournamentId,
        params.matchId,
        body.reason.trim(),
      ),
    );
  }

  @Post(':matchId/correction/reject')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Reject a correction waiting for a ruling: the result stands.' })
  @ApiOkResponse({ description: '`TournamentMatchDetailView`.' })
  @ApiNotFoundResponse({ description: 'No such match, or you are not its director.' })
  @ApiConflictResponse({ description: 'No correction is waiting.' })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async rejectCorrection(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
    @Body() body: TournamentMatchReasonDto,
  ): Promise<TournamentMatchDetailView> {
    return translateTournamentError(async () =>
      this.matches.rejectCorrection(
        actorOf(principal, request),
        params.tournamentId,
        params.matchId,
        body.reason.trim(),
      ),
    );
  }

  @Put(':matchId/schedule')
  @ApiOperation({ summary: 'Set or clear one match’s court and time (TRN-6).' })
  @ApiOkResponse({ description: '`TournamentMatchDetailView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament, or no such match.' })
  @ApiConflictResponse({
    description: 'A clash (`schedule_conflict`, each problem named) or the match already started.',
  })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async scheduleOne(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
    @Body() body: TournamentMatchScheduleDto,
  ): Promise<TournamentMatchDetailView> {
    return translateTournamentError(async () => {
      const [view] = await this.matches.schedule(actorOf(principal, request), params.tournamentId, [
        scheduleItemOf(params.matchId, body),
      ]);
      if (view === undefined) throw new Error('a scheduled match answered no view');
      return view;
    });
  }

  @Post(':matchId/call')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Call a scheduled match to its court; its players are told.' })
  @ApiOkResponse({ description: '`TournamentMatchDetailView`.' })
  @ApiNotFoundResponse({ description: 'No such match, or you are not its staff.' })
  @ApiConflictResponse({ description: 'The match is not scheduled.' })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async call(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
  ): Promise<TournamentMatchDetailView> {
    return translateTournamentError(async () =>
      this.matches.call(actorOf(principal, request), params.tournamentId, params.matchId),
    );
  }

  @Post(':matchId/start')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark a called match as being played.' })
  @ApiOkResponse({ description: '`TournamentMatchDetailView`.' })
  @ApiNotFoundResponse({ description: 'No such match, or you are not its staff.' })
  @ApiConflictResponse({ description: 'The match has not been called.' })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async start(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
  ): Promise<TournamentMatchDetailView> {
    return translateTournamentError(async () =>
      this.matches.start(actorOf(principal, request), params.tournamentId, params.matchId),
    );
  }
}

/**
 * TASK-246 (q1384): `/api/v1/tournaments/:tournamentId/court-groups` — the courts
 * that share one floor, which the scheduler never uses at once. The organizer
 * (on the completion grant) or a director; no `@Requires()`, the run routes'
 * reasoning above, waived `universal` in the sweep.
 */
@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournaments/:tournamentId/court-groups', version: '1' })
export class TournamentCourtGroupsController {
  constructor(private readonly matches: TournamentMatchService) {}

  @Get()
  @ApiOperation({ summary: 'The tournament’s shared-floor court groups.' })
  @ApiOkResponse({ description: '`TournamentCourtGroupsView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament.' })
  async read(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
  ): Promise<TournamentCourtGroupsView> {
    return translateTournamentError(async () =>
      this.matches.courtGroups(actorOf(principal, request), params.tournamentId),
    );
  }

  @Put()
  @ApiOperation({
    summary: 'Set the courts that share one floor; the next schedule call never uses two at once.',
  })
  @ApiOkResponse({ description: '`TournamentCourtGroupsView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament.' })
  @ApiUnprocessableEntityResponse({
    description: 'A group of fewer than two courts, a court twice in a group, or a blank label.',
  })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async write(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
    @Body() body: TournamentCourtGroupsDto,
  ): Promise<TournamentCourtGroupsView> {
    return translateTournamentError(async () => {
      const parsed = TournamentCourtGroupsSchema.safeParse(
        body.courtGroups.map((group) => [...group]),
      );
      if (!parsed.success) {
        throw new TournamentRejectedError('invalid_settings', 'These court groups do not fit.', {
          path: parsed.error.issues[0]?.path.join('.') ?? '',
        });
      }
      return this.matches.setCourtGroups(
        actorOf(principal, request),
        params.tournamentId,
        parsed.data,
      );
    });
  }
}
