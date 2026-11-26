/**
 * `/api/v1/tournaments/:tournamentId/entries/:entryId/payments/:paymentId/…` —
 * offline money, marked by hand (TASK-244c, `TRN-5`; PRD §12 q1354).
 *
 * A director (a `tournament_staff` row with role `director`) or the organizer
 * marks an offline share paid, or its owed refund made, naming a reference —
 * recorded in the append-only `tournament_audit` (actor, action, entry, reason),
 * never as a gateway status. A card share is refused: the processor decides it.
 *
 * No `@Requires()`, the run routes' reasoning: the organizer passes on the
 * tournament's completion grant (`TournamentGate.assertMayRun`), and a director
 * holds no plan at all — they act on the organizer's tournament, so the staff
 * row and the tournaments flags in their own context are their gate. Waived
 * `universal` in the `@Requires` sweep. Anybody else gets the 404 a missing
 * entry gets. Both routes take an `Idempotency-Key` (payment endpoints).
 */

import { Body, Controller, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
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
import type { TournamentEntryView } from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { TournamentOfflinePaymentDto, TournamentPaymentParamDto } from './dto/tournament.dto.js';
import { translateTournamentError } from './tournament.errors.js';
import { actorOf, type TournamentRequest } from './tournament-actor.js';
import { TournamentPaymentService } from './tournament-payment.service.js';

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournaments/:tournamentId/entries/:entryId/payments', version: '1' })
export class TournamentPaymentsController {
  constructor(private readonly payments: TournamentPaymentService) {}

  @Post(':paymentId/mark-paid')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Mark an offline share paid, with its reference; the entry is confirmed when all are.',
  })
  @ApiOkResponse({ description: '`TournamentEntryView`.' })
  @ApiForbiddenResponse({ description: 'The organizer’s capability was refused.' })
  @ApiNotFoundResponse({ description: 'Not your tournament, or no such share.' })
  @ApiConflictResponse({ description: 'The hold lapsed (`hold_expired`), or it is paid already.' })
  @ApiUnprocessableEntityResponse({ description: 'A card share (`rail_unavailable`).' })
  async markPaid(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentPaymentParamDto,
    @Body() body: TournamentOfflinePaymentDto,
  ): Promise<TournamentEntryView> {
    return translateTournamentError(async () =>
      this.payments.markPaid(
        actorOf(principal, request),
        params.tournamentId,
        params.entryId,
        params.paymentId,
        body.reference.trim(),
      ),
    );
  }

  @Post(':paymentId/mark-refunded')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Record that an offline share’s owed refund was given back by hand.' })
  @ApiOkResponse({ description: '`TournamentEntryView`.' })
  @ApiForbiddenResponse({ description: 'The organizer’s capability was refused.' })
  @ApiNotFoundResponse({ description: 'Not your tournament, or no such share.' })
  @ApiConflictResponse({ description: 'No refund is owed on this share.' })
  @ApiUnprocessableEntityResponse({ description: 'A card share (`rail_unavailable`).' })
  async markRefunded(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentPaymentParamDto,
    @Body() body: TournamentOfflinePaymentDto,
  ): Promise<TournamentEntryView> {
    return translateTournamentError(async () =>
      this.payments.markRefunded(
        actorOf(principal, request),
        params.tournamentId,
        params.entryId,
        params.paymentId,
        body.reference.trim(),
      ),
    );
  }
}
