/**
 * Golf match play and tee-sheet holds (`TRN-6`, `TRN-10`, `RST-7`; TASK-247b,
 * PRD §12 q1408–q1413).
 *
 * | Route | Who |
 * |---|---|
 * | `GET /tournaments/:id/matches/:matchId/golf-card` | staff, or a player of either side |
 * | `PUT /tournaments/:id/matches/:matchId/golf-card` | staff, or a player of either side, until a result is reported |
 * | `GET /tournaments/:id/venue-holds` | the organizer or a director |
 * | `POST /tournaments/:id/divisions/:divisionId/rounds/:round/venue-hold` | the organizer or a director |
 * | `DELETE /tournaments/:id/venue-holds/:bookingId` | the organizer or a director |
 *
 * **No `@Requires()`**, the scoring routes' reasoning: the organizer passes on the
 * completion grant (`TournamentGate.assertMayRun`), staff act on their staff row
 * with the sport's flags on in their own context, and a player recording their
 * own card is no tier's capability (q543). Asking a course is behind
 * `tournament_venue_holds`, asked in the service. Waived `universal` in the
 * `@Requires` sweep. The card carries a version (a stale write is 409
 * `scorecard_stale`), so a retry repeats nothing.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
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
import {
  TournamentGolfMatchCardInputSchema,
  TournamentVenueHoldInputSchema,
  type TournamentGolfMatchCardView,
  type TournamentVenueHoldView,
} from '@jeiger/contracts';

import { asSubmitted } from '../../common/dto/as-submitted.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { TournamentMatchParamDto, TournamentParamDto } from './dto/tournament.dto.js';
import {
  TournamentGolfMatchCardDto,
  TournamentRoundParamDto,
  TournamentVenueHoldDto,
  TournamentVenueHoldParamDto,
} from './dto/tournament-scorecard.dto.js';
import { TournamentRejectedError, translateTournamentError } from './tournament.errors.js';
import { actorOf, type TournamentRequest } from './tournament-actor.js';
import { TournamentGolfMatchService } from './tournament-golf-match.service.js';
import { TournamentVenueHoldService } from './tournament-venue-hold.service.js';

const RUN_REFUSAL = 'The organizer’s capability was refused (no completion grant covers it).';

function malformed(
  reason: 'invalid_scorecard' | 'venue_hold_invalid',
  issues: readonly { readonly path: readonly PropertyKey[] }[],
): never {
  throw new TournamentRejectedError(reason, 'This request is not well formed.', {
    issues: issues.map((issue) => issue.path.map(String).join('.')),
  });
}

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournaments/:tournamentId', version: '1' })
export class TournamentGolfMatchController {
  constructor(
    private readonly golf: TournamentGolfMatchService,
    private readonly holds: TournamentVenueHoldService,
  ) {}

  @Get('matches/:matchId/golf-card')
  @ApiOperation({ summary: 'A golf match-play match’s card: each side’s holes and how it stands.' })
  @ApiOkResponse({ description: '`TournamentGolfMatchCardView`.' })
  @ApiNotFoundResponse({ description: 'Not staff and not a player of either side.' })
  @ApiUnprocessableEntityResponse({ description: '`not_match_play`.' })
  async card(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
  ): Promise<TournamentGolfMatchCardView> {
    return translateTournamentError(async () =>
      this.golf.card(actorOf(principal, request), params.tournamentId, params.matchId),
    );
  }

  @Put('matches/:matchId/golf-card')
  @ApiOperation({
    summary: 'Record a golf match-play card; a card that decides the match reports its result.',
  })
  @ApiOkResponse({ description: '`TournamentGolfMatchCardView`.' })
  @ApiNotFoundResponse({ description: 'No such match, or not yours to record.' })
  @ApiConflictResponse({ description: '`scorecard_stale` or `transition` (already reported).' })
  @ApiUnprocessableEntityResponse({
    description: '`invalid_scorecard`, `course_required` or `not_match_play`.',
  })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async record(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentMatchParamDto,
    @Body() body: TournamentGolfMatchCardDto,
  ): Promise<TournamentGolfMatchCardView> {
    return translateTournamentError(async () => {
      // The players are plain objects (@IsObject, no nested DTO), so a shallow copy is enough.
      const parsed = TournamentGolfMatchCardInputSchema.safeParse(asSubmitted(body));
      if (!parsed.success) malformed('invalid_scorecard', parsed.error.issues);
      return this.golf.record(
        actorOf(principal, request),
        params.tournamentId,
        params.matchId,
        parsed.data,
      );
    });
  }

  @Get('venue-holds')
  @ApiOperation({ summary: 'The tournament’s requests to courses to keep a round’s tee times.' })
  @ApiOkResponse({ description: '`TournamentVenueHoldView[]`.' })
  @ApiNotFoundResponse({ description: 'Not the organizer or a director.' })
  async venueHolds(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
  ): Promise<TournamentVenueHoldView[]> {
    return translateTournamentError(async () =>
      this.holds.list(actorOf(principal, request), params.tournamentId),
    );
  }

  @Post('divisions/:divisionId/rounds/:round/venue-hold')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Ask the course to keep a golf round’s tee times or shotgun on its tee sheet.',
  })
  @ApiOkResponse({ description: '`TournamentVenueHoldView` (requested; the course decides).' })
  @ApiNotFoundResponse({ description: 'Not your tournament, or no such division or round.' })
  @ApiConflictResponse({ description: '`venue_hold_exists` or `transition`.' })
  @ApiUnprocessableEntityResponse({ description: '`venue_hold_invalid`, naming the problem.' })
  @ApiForbiddenResponse({ description: `${RUN_REFUSAL} Or \`tournament_venue_holds\` is off.` })
  async requestHold(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentRoundParamDto,
    @Body() body: TournamentVenueHoldDto,
  ): Promise<TournamentVenueHoldView> {
    return translateTournamentError(async () => {
      const parsed = TournamentVenueHoldInputSchema.safeParse(asSubmitted(body));
      if (!parsed.success) malformed('venue_hold_invalid', parsed.error.issues);
      return this.holds.request(
        actorOf(principal, request),
        params.tournamentId,
        params.divisionId,
        params.round,
        parsed.data,
      );
    });
  }

  @Delete('venue-holds/:bookingId')
  @ApiOperation({ summary: 'Withdraw a request, or an accepted hold (the sheet reopens).' })
  @ApiOkResponse({ description: '`TournamentVenueHoldView` (cancelled).' })
  @ApiNotFoundResponse({ description: 'No such request of this tournament.' })
  @ApiConflictResponse({ description: '`transition`: it can no longer be withdrawn.' })
  @ApiForbiddenResponse({ description: RUN_REFUSAL })
  async withdrawHold(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentVenueHoldParamDto,
  ): Promise<TournamentVenueHoldView> {
    return translateTournamentError(async () =>
      this.holds.withdraw(actorOf(principal, request), params.tournamentId, params.bookingId),
    );
  }
}
