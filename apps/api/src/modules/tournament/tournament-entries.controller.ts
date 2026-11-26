/**
 * `/api/v1/tournaments/:tournamentId/…/entries` — a player's side of a division
 * (`TRN-4`; TASK-244b): register, answer a doubles invitation, take a waitlist
 * offer, withdraw.
 *
 * No `@Requires()`: §29 sells running a tournament, never entering one, so a
 * feature key here would refuse every player at `can()`'s plan step (the q543
 * rule). The `tournaments` flag and the sport's are asked in
 * `TournamentRegistrationService` in the player's own context at every act that
 * begins something; withdrawing and declining are never gated. Waived
 * `universal` in the sweep, like `RsvpController`.
 *
 * Registering is an invitation endpoint when it names a partner, so it takes an
 * `Idempotency-Key` (CLAUDE.md: payment and invitation endpoints).
 */

import { Body, Controller, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { TournamentEntryView } from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  TournamentDivisionParamDto,
  TournamentEntryParamDto,
  TournamentRegisterDto,
} from './dto/tournament.dto.js';
import { translateTournamentError } from './tournament.errors.js';
import {
  TournamentRegistrationService,
  type TournamentEntrant,
} from './tournament-registration.service.js';

function entrantOf(principal: Principal, request: FlagRequestContext): TournamentEntrant {
  return { userId: principal.id, flags: buildFlagContext(request) };
}

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournaments/:tournamentId', version: '1' })
export class TournamentEntriesController {
  constructor(private readonly registration: TournamentRegistrationService) {}

  @Post('divisions/:divisionId/entries')
  @HttpCode(HttpStatus.CREATED)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Enter a division: confirmed, pending a partner’s answer, or waitlisted when full.',
  })
  @ApiCreatedResponse({ description: '`TournamentEntryView`.' })
  @ApiNotFoundResponse({ description: 'No such published tournament or division.' })
  @ApiConflictResponse({ description: 'Registration is closed, or you are already entered.' })
  @ApiUnprocessableEntityResponse({ description: 'A partner is missing or cannot be named.' })
  async register(
    @CurrentUser() principal: Principal,
    @Req() request: FlagRequestContext,
    @Param() params: TournamentDivisionParamDto,
    @Body() body: TournamentRegisterDto,
  ): Promise<TournamentEntryView> {
    return translateTournamentError(async () =>
      this.registration.register(
        entrantOf(principal, request),
        params.tournamentId,
        params.divisionId,
        body.partnerUserId === undefined ? {} : { partnerUserId: body.partnerUserId },
      ),
    );
  }

  @Post('entries/:entryId/partner/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Accept a doubles partner invitation.' })
  @ApiOkResponse({ description: '`TournamentEntryView`.' })
  @ApiNotFoundResponse({ description: 'No invitation of yours on this entry.' })
  @ApiConflictResponse({ description: 'Already answered, lapsed, or the draw is made.' })
  async acceptPartner(
    @CurrentUser() principal: Principal,
    @Req() request: FlagRequestContext,
    @Param() params: TournamentEntryParamDto,
  ): Promise<TournamentEntryView> {
    return translateTournamentError(async () =>
      this.registration.answerPartner(
        entrantOf(principal, request),
        params.tournamentId,
        params.entryId,
        true,
      ),
    );
  }

  @Post('entries/:entryId/partner/decline')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Decline a doubles partner invitation; the entry is withdrawn.' })
  @ApiOkResponse({ description: '`TournamentEntryView`.' })
  @ApiNotFoundResponse({ description: 'No invitation of yours on this entry.' })
  @ApiConflictResponse({ description: 'Already answered or lapsed.' })
  async declinePartner(
    @CurrentUser() principal: Principal,
    @Req() request: FlagRequestContext,
    @Param() params: TournamentEntryParamDto,
  ): Promise<TournamentEntryView> {
    return translateTournamentError(async () =>
      this.registration.answerPartner(
        entrantOf(principal, request),
        params.tournamentId,
        params.entryId,
        false,
      ),
    );
  }

  @Post('entries/:entryId/offer/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Take the place the waitlist offered, while the offer stands.' })
  @ApiOkResponse({ description: '`TournamentEntryView`.' })
  @ApiNotFoundResponse({ description: 'Not your entry.' })
  @ApiConflictResponse({ description: 'No offer, or it lapsed.' })
  async acceptOffer(
    @CurrentUser() principal: Principal,
    @Req() request: FlagRequestContext,
    @Param() params: TournamentEntryParamDto,
  ): Promise<TournamentEntryView> {
    return translateTournamentError(async () =>
      this.registration.acceptOffer(
        entrantOf(principal, request),
        params.tournamentId,
        params.entryId,
      ),
    );
  }

  @Post('entries/:entryId/withdraw')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Withdraw your entry; the place goes to the waitlist.' })
  @ApiOkResponse({ description: '`TournamentEntryView`.' })
  @ApiNotFoundResponse({ description: 'Not your entry.' })
  @ApiConflictResponse({ description: 'Already withdrawn.' })
  async withdraw(
    @CurrentUser() principal: Principal,
    @Req() request: FlagRequestContext,
    @Param() params: TournamentEntryParamDto,
  ): Promise<TournamentEntryView> {
    return translateTournamentError(async () =>
      this.registration.withdraw(
        entrantOf(principal, request),
        params.tournamentId,
        params.entryId,
      ),
    );
  }
}
