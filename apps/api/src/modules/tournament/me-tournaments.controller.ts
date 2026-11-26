/**
 * `/api/v1/me/tournaments` and `/api/v1/me/tournament-entries` — a person's own
 * tournaments (`TRN-1`, `TRN-4`; TASK-244b): the ones they organize (with every
 * entry and the staff, drafts included) and the entries they are on.
 *
 * The reads carry no `@Requires()` and need no waiver. Organizing reads are the
 * organizer's alone (anybody else: 404), so a lapsed plan still shows what was made.
 *
 * TASK-244h (PRD §12 q1363): the organizer's offline-fee bills and standing,
 * and paying one now on the saved card (`Idempotency-Key`, a payment
 * endpoint). Paying what is owed is never gated: a lapsed plan or a switched-off
 * flag must not keep anybody past due, so `payFeeBill` is waived `acquisition`
 * (billing) in the `@Requires` sweep.
 */

import { Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type {
  MyTournamentEntryView,
  MyTournamentFeeBillsView,
  TournamentFeeBillView,
  TournamentView,
} from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';

import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  TournamentFeeBillParamDto,
  TournamentPageQueryDto,
  TournamentParamDto,
} from './dto/tournament.dto.js';
import { translateTournamentError } from './tournament.errors.js';
import {
  TournamentOrganizerService,
  type TournamentManageView,
} from './tournament-organizer.service.js';
import { TournamentFeeBillService } from './tournament-fee-bill.service.js';
import { TournamentRegistrationService } from './tournament-registration.service.js';

const DEFAULT_LIMIT = 25;

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'me', version: '1' })
export class MeTournamentsController {
  constructor(
    private readonly organizer: TournamentOrganizerService,
    private readonly registration: TournamentRegistrationService,
    private readonly feeBills: TournamentFeeBillService,
  ) {}

  @Get('tournaments')
  @ApiOperation({ summary: 'The tournaments I organize, newest first.' })
  @ApiOkResponse({ description: '`{ items: TournamentView[], total }`.' })
  async organized(
    @CurrentUser() principal: Principal,
    @Query() query: TournamentPageQueryDto,
  ): Promise<{ readonly items: TournamentView[]; readonly total: number }> {
    return this.organizer.listMine(principal.id, query.limit ?? DEFAULT_LIMIT, query.offset ?? 0);
  }

  @Get('tournaments/:tournamentId')
  @ApiOperation({ summary: 'One tournament I organize, with every entry and the staff.' })
  @ApiOkResponse({ description: '`{ tournament, entries, staff }`.' })
  @ApiNotFoundResponse({ description: 'Not a tournament you organize.' })
  async manage(
    @CurrentUser() principal: Principal,
    @Param() params: TournamentParamDto,
  ): Promise<TournamentManageView> {
    return translateTournamentError(async () =>
      this.organizer.manage(principal.id, params.tournamentId),
    );
  }

  @Get('tournament-entries')
  @ApiOperation({ summary: 'Every tournament entry I am on.' })
  @ApiOkResponse({ description: '`MyTournamentEntryView[]`.' })
  async entries(@CurrentUser() principal: Principal): Promise<MyTournamentEntryView[]> {
    return this.registration.mine(principal.id);
  }

  @Get('tournament-fee-bills')
  @ApiOperation({
    summary: 'My bills for the platform fees of offline entries, newest first, and my standing.',
  })
  @ApiOkResponse({ description: '`MyTournamentFeeBillsView`.' })
  async myFeeBills(@CurrentUser() principal: Principal): Promise<MyTournamentFeeBillsView> {
    return this.feeBills.mine(principal.id);
  }

  @Post('tournament-fee-bills/:billId/pay')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Pay a pending or failed fee bill now on my saved card.' })
  @ApiOkResponse({ description: '`TournamentFeeBillView`.' })
  @ApiNotFoundResponse({ description: 'Not a bill of yours.' })
  @ApiConflictResponse({ description: 'Nothing is owed, or a payment is in progress.' })
  @ApiUnprocessableEntityResponse({
    description: 'The card was declined, or there is none (`fee_bill_declined`).',
  })
  async payFeeBill(
    @CurrentUser() principal: Principal,
    @Param() params: TournamentFeeBillParamDto,
  ): Promise<TournamentFeeBillView> {
    return translateTournamentError(async () => this.feeBills.payNow(principal.id, params.billId));
  }
}
