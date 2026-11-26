/**
 * `/api/v1/tournaments/:tournamentId/offline-scores` — scores queued offline,
 * replayed and reconciled (`TRN-6`, `TRN-7`; TASK-248, PDD §8.14 "Offline
 * scoring", PRD §12 q1402).
 *
 * | Route | Who |
 * |---|---|
 * | `POST …/offline-scores` | a player of each match, or staff: replay a queue |
 * | `GET …/offline-scores` | the organizer or a director: the conflicts (or `?status=`) |
 * | `POST …/offline-scores/:scoreId/resolve` | the organizer or a director: apply or dismiss |
 *
 * Its own path, not under `…/matches`, whose `GET :matchId` would shadow a
 * literal. **No `@Requires()`**, the scoring routes' reasoning: scoring is no
 * tier's capability (q543) and the organizer passes the completion grant;
 * waived `universal` in the sweep. The replay is idempotent by each item's
 * client id; the resolution takes an `Idempotency-Key`, as a ruling does.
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
  TournamentOfflineResolutionSchema,
  TournamentOfflineScoreBatchSchema,
  type TournamentOfflineReplayView,
  type TournamentOfflineScoreView,
} from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { TournamentParamDto } from './dto/tournament.dto.js';
import {
  TournamentOfflineBatchDto,
  TournamentOfflineListQueryDto,
  TournamentOfflineResolutionDto,
  TournamentOfflineScoreParamDto,
} from './dto/tournament-r5.dto.js';
import { TournamentRejectedError, translateTournamentError } from './tournament.errors.js';
import { actorOf, type TournamentRequest } from './tournament-actor.js';
import { TournamentOfflineScoreService } from './tournament-offline.service.js';

function malformed(issues: readonly { readonly path: readonly PropertyKey[] }[]): never {
  throw new TournamentRejectedError('invalid_offline_score', 'This request is not well formed.', {
    issues: issues.map((issue) => issue.path.map(String).join('.')),
  });
}

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournaments/:tournamentId/offline-scores', version: '1' })
export class TournamentOfflineScoresController {
  constructor(private readonly offline: TournamentOfflineScoreService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Replay scores queued offline: each applied, matched, kept as a conflict or refused.',
  })
  @ApiOkResponse({ description: '`TournamentOfflineReplayView`, one result per item in order.' })
  @ApiUnprocessableEntityResponse({ description: '`invalid_offline_score`: a malformed batch.' })
  @ApiForbiddenResponse({ description: '`tournaments_offline_scoring` is off.' })
  async replay(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
    @Body() body: TournamentOfflineBatchDto,
  ): Promise<TournamentOfflineReplayView> {
    return translateTournamentError(async () => {
      const parsed = TournamentOfflineScoreBatchSchema.safeParse({ items: body.items });
      if (!parsed.success) malformed(parsed.error.issues);
      return this.offline.replay(actorOf(principal, request), params.tournamentId, parsed.data);
    });
  }

  @Get()
  @ApiOperation({
    summary: 'Queued scores of the tournament — the conflicts unless `status` says.',
  })
  @ApiOkResponse({ description: '`TournamentOfflineScoreView[]`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament.' })
  async list(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
    @Query() query: TournamentOfflineListQueryDto,
  ): Promise<TournamentOfflineScoreView[]> {
    return translateTournamentError(async () =>
      this.offline.list(
        actorOf(principal, request),
        params.tournamentId,
        query.status ?? 'conflict',
      ),
    );
  }

  @Post(':scoreId/resolve')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Apply a conflicting queued score (a report, ruling or correction) or dismiss it.',
  })
  @ApiOkResponse({ description: '`TournamentOfflineScoreView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament, or no such queued score.' })
  @ApiConflictResponse({ description: 'Already settled, or the match no longer takes it.' })
  @ApiUnprocessableEntityResponse({ description: 'No reason to apply, or an illegal score.' })
  async resolve(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentOfflineScoreParamDto,
    @Body() body: TournamentOfflineResolutionDto,
  ): Promise<TournamentOfflineScoreView> {
    return translateTournamentError(async () => {
      const parsed = TournamentOfflineResolutionSchema.safeParse({
        action: body.action,
        reason: body.reason ?? null,
      });
      if (!parsed.success) malformed(parsed.error.issues);
      return this.offline.resolve(
        actorOf(principal, request),
        params.tournamentId,
        params.scoreId,
        parsed.data,
      );
    });
  }
}
