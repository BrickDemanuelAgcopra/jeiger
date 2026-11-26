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
 * `Idempotency-Key` (CLAUDE.md: payment and invitation endpoints), and so does
 * the card checkout of a paid entry's share (TASK-244c), which carries no
 * `@Requires()` either: entering, and paying to enter, are nobody's plan. The
 * checkout's optional body names a partner's share the captain pays (TASK-244h).
 *
 * TASK-244i (q1366): registering may name the partner by address
 * (`partnerEmail`), which emails a single-use link; `POST …/invitations/claim`
 * binds that invitation to the signed-in account holding the token and accepts
 * it. Both are invitation endpoints: `Idempotency-Key`, and the claim — a
 * bearer token somebody could guess at — is on `InvitationThrottle()`.
 *
 * TASK-246 (q1383): a team division registers with `teamName`, and its roster is
 * managed here — `POST …/entries/:entryId/roster` (the captain, the organizer or
 * a director invites a player or coach; an invitation endpoint, so
 * `Idempotency-Key`), `…/roster/accept` and `…/roster/decline` (the invitee) and
 * `DELETE …/roster/:userId` (leave, or take somebody off). The organizer's path
 * asks `assertMayRun` in the service, so the controller-wide waiver still holds.
 */

import { Body, Controller, Delete, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { TournamentCheckoutView, TournamentEntryView } from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { InvitationThrottle } from '../../security/throttle-buckets.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  TournamentCheckoutDto,
  TournamentClaimDto,
  TournamentDivisionParamDto,
  TournamentEntryParamDto,
  TournamentParamDto,
  TournamentRegisterDto,
  TournamentRosterAddDto,
  TournamentRosterMemberParamDto,
} from './dto/tournament.dto.js';
import { translateTournamentError } from './tournament.errors.js';
import { actorOf, type TournamentRequest } from './tournament-actor.js';
import { TournamentPaymentService } from './tournament-payment.service.js';
import {
  TournamentRegistrationService,
  type TournamentEntrant,
} from './tournament-registration.service.js';
import { TournamentRosterService } from './tournament-roster.service.js';

function entrantOf(principal: Principal, request: FlagRequestContext): TournamentEntrant {
  return { userId: principal.id, flags: buildFlagContext(request) };
}

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournaments/:tournamentId', version: '1' })
export class TournamentEntriesController {
  constructor(
    private readonly registration: TournamentRegistrationService,
    private readonly payments: TournamentPaymentService,
    private readonly roster: TournamentRosterService,
  ) {}

  @Post('divisions/:divisionId/entries')
  @HttpCode(HttpStatus.CREATED)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'Enter a division: confirmed (or, when paid, pending payment), pending a partner’s ' +
      'answer, or waitlisted when full.',
  })
  @ApiCreatedResponse({ description: '`TournamentEntryView`.' })
  @ApiNotFoundResponse({ description: 'No such published tournament or division.' })
  @ApiConflictResponse({ description: 'Registration is closed, or you are already entered.' })
  @ApiUnprocessableEntityResponse({
    description:
      'A partner is missing or cannot be named, the rail is not offered (`rail_unavailable`), ' +
      'or the organizer cannot take cards (`payee_unpayable`).',
  })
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
        {
          ...(body.partnerUserId === undefined ? {} : { partnerUserId: body.partnerUserId }),
          ...(body.partnerEmail === undefined ? {} : { partnerEmail: body.partnerEmail }),
          ...(body.paymentRail === undefined ? {} : { paymentRail: body.paymentRail }),
          ...(body.teamName === undefined ? {} : { teamName: body.teamName }),
        },
      ),
    );
  }

  @Post('entries/:entryId/checkout')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'Pay a share of a paid entry by card — your own, or as captain a partner’s: answers the ' +
      'client secret Stripe Elements confirms.',
  })
  @ApiOkResponse({ description: '`TournamentCheckoutView`.' })
  @ApiNotFoundResponse({ description: 'No share of yours (or, as captain, of your entry).' })
  @ApiConflictResponse({ description: 'The hold lapsed (`hold_expired`), or nothing is owed.' })
  @ApiUnprocessableEntityResponse({
    description: 'Paid offline, the organizer cannot take cards, or payments are frozen.',
  })
  @ApiServiceUnavailableResponse({ description: 'Card payments are not configured here.' })
  async checkout(
    @CurrentUser() principal: Principal,
    @Req() request: FlagRequestContext,
    @Param() params: TournamentEntryParamDto,
    @Body() body: TournamentCheckoutDto,
  ): Promise<TournamentCheckoutView> {
    return translateTournamentError(async () =>
      this.payments.checkout(
        entrantOf(principal, request),
        params.tournamentId,
        params.entryId,
        new Date(),
        body.paymentId,
      ),
    );
  }

  @Post('invitations/claim')
  @HttpCode(HttpStatus.OK)
  @InvitationThrottle()
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'Claim a doubles partner invitation sent by email, with its token, and accept it as ' +
      'the signed-in account.',
  })
  @ApiOkResponse({ description: '`TournamentEntryView`.' })
  @ApiNotFoundResponse({ description: 'No open invitation with that token (unknown or used).' })
  @ApiConflictResponse({
    description: 'The invitation lapsed, you are already entered, or the draw is made.',
  })
  @ApiUnprocessableEntityResponse({ description: 'The captain cannot claim their own entry.' })
  async claim(
    @CurrentUser() principal: Principal,
    @Req() request: FlagRequestContext,
    @Param() params: TournamentParamDto,
    @Body() body: TournamentClaimDto,
  ): Promise<TournamentEntryView> {
    return translateTournamentError(async () =>
      this.registration.claim(entrantOf(principal, request), params.tournamentId, body.token),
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

  @Post('entries/:entryId/roster')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'Invite a player or a coach onto a team’s roster by account (the captain, the organizer ' +
      'or a director); they accept or decline.',
  })
  @ApiOkResponse({ description: '`TournamentEntryView`.' })
  @ApiNotFoundResponse({ description: 'No such team entry of yours to manage.' })
  @ApiConflictResponse({
    description: 'The player is on another team of the division, or the roster is closed.',
  })
  @ApiUnprocessableEntityResponse({
    description:
      'The roster is full (`roster_full`, `coaches_full`), not a team, or the account is on it.',
  })
  async addToRoster(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentEntryParamDto,
    @Body() body: TournamentRosterAddDto,
  ): Promise<TournamentEntryView> {
    return translateTournamentError(async () =>
      this.roster.add(actorOf(principal, request), params.tournamentId, params.entryId, {
        userId: body.userId,
        role: body.role,
      }),
    );
  }

  @Post('entries/:entryId/roster/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Accept an invitation onto a team’s roster.' })
  @ApiOkResponse({ description: '`TournamentEntryView`.' })
  @ApiNotFoundResponse({ description: 'No roster invitation of yours on this entry.' })
  @ApiConflictResponse({
    description: 'Already answered, lapsed, the roster closed, or you play for another team.',
  })
  async acceptRoster(
    @CurrentUser() principal: Principal,
    @Req() request: FlagRequestContext,
    @Param() params: TournamentEntryParamDto,
  ): Promise<TournamentEntryView> {
    return translateTournamentError(async () =>
      this.roster.answer(entrantOf(principal, request), params.tournamentId, params.entryId, true),
    );
  }

  @Post('entries/:entryId/roster/decline')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Decline an invitation onto a team’s roster.' })
  @ApiOkResponse({ description: '`TournamentEntryView`.' })
  @ApiNotFoundResponse({ description: 'No roster invitation of yours on this entry.' })
  @ApiConflictResponse({ description: 'Already answered.' })
  async declineRoster(
    @CurrentUser() principal: Principal,
    @Req() request: FlagRequestContext,
    @Param() params: TournamentEntryParamDto,
  ): Promise<TournamentEntryView> {
    return translateTournamentError(async () =>
      this.roster.answer(entrantOf(principal, request), params.tournamentId, params.entryId, false),
    );
  }

  @Delete('entries/:entryId/roster/:userId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Leave a team’s roster (your own account), or take a player or coach off it (the ' +
      'captain, the organizer or a director).',
  })
  @ApiOkResponse({ description: '`TournamentEntryView`.' })
  @ApiNotFoundResponse({ description: 'No such member, or not yours to remove.' })
  @ApiConflictResponse({ description: 'The roster is closed.' })
  async removeFromRoster(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentRosterMemberParamDto,
  ): Promise<TournamentEntryView> {
    return translateTournamentError(async () =>
      this.roster.remove(
        actorOf(principal, request),
        params.tournamentId,
        params.entryId,
        params.userId,
      ),
    );
  }
}
