/**
 * TASK-211 · `RPS-5` (PRD §12 q1335 D1, q1338): "will you pay for the date?"
 *
 * | route | who |
 * |---|---|
 * | `GET  /events/:eventId/rps/payment` | either of the date's two people: where they stand |
 * | `POST /events/:eventId/rps/confirm` | the person asked: Yes or No |
 * | `POST /events/:eventId/rps/split` | the loser, after a No: the share they will pay (50–100) |
 * | `POST /events/:eventId/rps/cancel` | the loser: Cancel the date |
 *
 * No `@Requires()`: each POST **answers a result**, the way a pick plays a game
 * already started (`GamesController`'s waiver), so the requires sweep waives
 * all three as `universal`. Gating them on `rps.challenge` would refuse the
 * invitee — who never chose the scheme — the only way to say no to paying.
 * The authorisation that matters is the service's: only the person a row
 * names may answer it, and everybody else gets 409. Each POST needs an
 * `Idempotency-Key`, because a Yes is what lets settlement charge a card.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { GameThrottle } from '../../security/throttle-buckets.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { RpsPaymentService } from './binding/rps-payment.service.js';
import { translateCostShareError } from './costshare-errors.js';
import { CostShareEventParamDto } from './dto/cost-share.dto.js';
import {
  RpsPaymentConfirmDto,
  RpsPaymentSplitDto,
  RpsPaymentViewResponse,
} from './dto/rps-payment.dto.js';

const NOT_ASKED =
  'Nothing waits on you: you are not the person asked (the winner, or not part of the date), ' +
  'it was already answered, or the date has moved on.';

@ApiTags('cost-share')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/rps', version: '1' })
export class RpsPaymentController {
  constructor(private readonly payments: RpsPaymentService) {}

  @Get('payment')
  @ApiOperation({
    summary: 'Where the caller stands on who pays after the game (RPS-5, TASK-211).',
    description:
      '`asked`: a question waits for the caller; `choosing`: the loser said No and picks a split ' +
      'or cancels; `waiting`: the other person is answering; `none`: nothing is open.',
  })
  @ApiOkResponse({ type: RpsPaymentViewResponse })
  @ApiNotFoundResponse({
    description: 'No such event, or the caller is not one of its two people.',
  })
  async view(
    @CurrentUser() principal: Principal,
    @Param() params: CostShareEventParamDto,
  ): Promise<RpsPaymentViewResponse> {
    return translateCostShareError(async () => this.payments.view(principal.id, params.eventId));
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @GameThrottle()
  @ApiOperation({
    summary: 'Yes or No to the question the caller was asked (RPS-5, TASK-211).',
    description:
      'The loser on the result, the winner on a split, either person on the outage 50/50. Yes ' +
      'confirms the event (both Yes for the 50/50), and only then does settlement charge.',
  })
  @ApiOkResponse({ type: RpsPaymentViewResponse })
  @ApiConflictResponse({ description: NOT_ASKED })
  async confirm(
    @CurrentUser() principal: Principal,
    @Param() params: CostShareEventParamDto,
    @Body() body: RpsPaymentConfirmDto,
  ): Promise<RpsPaymentViewResponse> {
    return translateCostShareError(async () =>
      this.payments.confirm(principal.id, params.eventId, body.pay),
    );
  }

  @Post('split')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @GameThrottle()
  @ApiOperation({
    summary: 'The loser, after a No, proposes the share they will pay (RPS-5, TASK-211).',
    description: 'One of `costshare.pct_steps` from 50 up. The winner is asked to confirm it.',
  })
  @ApiOkResponse({ type: RpsPaymentViewResponse })
  @ApiBadRequestResponse({ description: '`splitSteps`: the shares that may be picked.' })
  @ApiConflictResponse({ description: NOT_ASKED })
  async split(
    @CurrentUser() principal: Principal,
    @Param() params: CostShareEventParamDto,
    @Body() body: RpsPaymentSplitDto,
  ): Promise<RpsPaymentViewResponse> {
    return translateCostShareError(async () =>
      this.payments.split(principal.id, params.eventId, body.loserPct),
    );
  }

  @Post('cancel')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @GameThrottle()
  @ApiOperation({
    summary: 'The loser cancels the date instead of paying (RPS-5, TASK-211).',
    description:
      'The event’s own cancel: nothing is charged, both people are told, and the audit names the loser.',
  })
  @ApiOkResponse({ type: RpsPaymentViewResponse })
  @ApiNotFoundResponse({ description: 'No such event.' })
  @ApiConflictResponse({ description: `${NOT_ASKED} Also: past the cancel cutoff.` })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param() params: CostShareEventParamDto,
  ): Promise<RpsPaymentViewResponse> {
    return translateCostShareError(async () => this.payments.cancel(principal.id, params.eventId));
  }
}
