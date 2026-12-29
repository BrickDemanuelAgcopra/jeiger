/**
 * `/businesses/:businessId/reservations/:reservationId/fee` — a venue deciding
 * the fee a reservation's policy fixed (TASK-330 · `RST-8`, PRD §12 q1518).
 *
 * Both routes ask `permission.reservation.manage` at the business: the people
 * who mark a booking a no-show are the people who decide what it costs. **No
 * `@Requires()`**: charging or waiving a fee for a booking already taken is
 * clearing work the venue has, never taking on new work, so a lapsed plan does
 * not strand a decision (TASK-081b's rule).
 *
 * The write is a person's act every time. Nothing here, and no job, charges a
 * guest on its own.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  ReservationFeeDecisionWriteSchema,
  fieldErrorsFromZod,
  type ReservationFeeView,
} from '@jeiger/contracts';

import { asSubmitted } from '../../common/dto/as-submitted.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { ReservationFeeService } from './reservation-fees/reservation-fee.service.js';
import { ReservationFeeDecisionDto } from './restaurant.dto.js';
import { answer } from './restaurant.errors.js';

const PERMISSION = 'permission.reservation.manage';
const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('business-reservations')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/reservations/:reservationId/fee', version: '1' })
export class BusinessReservationFeesController {
  constructor(private readonly fees: ReservationFeeService) {}

  @Get()
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'What a reservation’s policy says is owed, and what has been decided about it.',
    description:
      'A charge the bank had not answered is asked about on this read. `refusal` names why nothing can be decided now.',
  })
  @ApiOkResponse({ description: 'The fee due, the window, and every decision, newest first.' })
  view(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('reservationId', ParseUUIDPipe) reservationId: string,
  ): Promise<ReservationFeeView> {
    return answer(() => this.fees.view(businessId, reservationId));
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Charge the fee in full or in part, or waive it, with a reason.',
    description:
      'Charges the card the guest held the table with, never another. Refused past the window, above what the policy fixed, twice, with no price for the platform’s share, or for a venue that cannot be paid. A declined card leaves the fee open to another decision.',
  })
  @ApiOkResponse({ description: 'The fee as it now stands, with the decision just made.' })
  @ApiBadRequestResponse({ description: 'A reason is required; a waiver names no amount.' })
  @ApiConflictResponse({ description: 'The fee cannot be decided now; `refusal` says why.' })
  decide(
    @CurrentUser() principal: Principal,
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('reservationId', ParseUUIDPipe) reservationId: string,
    @Body() body: ReservationFeeDecisionDto,
  ): Promise<ReservationFeeView> {
    const parsed = ReservationFeeDecisionWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'That decision cannot be recorded as written.',
        fieldErrors: fieldErrorsFromZod(parsed.error),
      });
    }
    return answer(() => this.fees.decide(businessId, reservationId, parsed.data, principal.id));
  }
}
