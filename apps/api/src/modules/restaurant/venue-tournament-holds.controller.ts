/**
 * `/businesses/:businessId/tournament-holds` — a golf course answers a
 * tournament's request to keep a round's tee times or shotgun (TASK-247b,
 * `TRN-6`, `RST-7`; PRD §12 q1412).
 *
 * The gates are `VenueBookingsController`'s, for the same reasons: who
 * (`permission.reservation.manage` at the business), whether the business may
 * take bookings at all (`@Requires('venue.book')` on the decisions, with the
 * listing's categories on the request first), and the request belongs to this
 * business (the service, a 404 otherwise). The list carries the permission and
 * no `@Requires()`: reading requests already received sells nothing.
 *
 * Its own path and wire (`VenueTournamentHold`) because the bookings list's wire
 * names an event, which a tournament's booking has none of — widening it would
 * break every console already parsing it strictly.
 */

import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { VenueTournamentHold } from '@jeiger/contracts';

import { WithBusinessCategoryContext } from '../business/category-context.guard.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  VenueBookingNoteDto,
  VenueBookingParamDto,
  VenueBookingsParamDto,
} from './dto/venue-booking.dto.js';
import { translateVenueBookingError } from './venue-booking-errors.js';
import { VenueTournamentHoldService } from './venue-tournament-hold.service.js';
import type { VenueTournamentHoldFact } from './venue-tournament-holds.port.js';

const MANAGE = 'permission.reservation.manage';

/** A request as the course reads it. */
export function toVenueTournamentHold(hold: VenueTournamentHoldFact): VenueTournamentHold {
  return {
    bookingId: hold.bookingId,
    tournamentId: hold.tournamentId,
    label: hold.label,
    venueTypeId: hold.venueTypeId,
    start: hold.start,
    startsAt: hold.startsAt.toISOString(),
    endsAt: hold.endsAt.toISOString(),
    players: hold.players,
    status: hold.status,
    held: hold.held,
    decidedAt: hold.decidedAt?.toISOString() ?? null,
    notes: hold.notes,
    // TASK-247c (q1416): omitted for a tee sheet's hold, so an older console still parses it.
    ...(hold.lanes === undefined ? {} : { lanes: [...hold.lanes] }),
  };
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/tournament-holds', version: '1' })
export class VenueTournamentHoldsController {
  constructor(private readonly holds: VenueTournamentHoldService) {}

  @Get()
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Tournaments’ requests to keep a round on this course’s tee sheet.' })
  @ApiOkResponse({ description: '`VenueTournamentHold[]`.' })
  async list(@Param() params: VenueBookingsParamDto): Promise<VenueTournamentHold[]> {
    return (await this.holds.forBusiness(params.businessId)).map(toVenueTournamentHold);
  }

  @Post(':bookingId/accept')
  @HttpCode(200)
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({
    summary: 'Accept the request: its window is closed on the tee sheet for the tournament.',
  })
  @ApiOkResponse({ description: '`VenueTournamentHold`.' })
  @ApiNotFoundResponse({ description: 'No such request at this business.' })
  @ApiConflictResponse({ description: '`illegal_transition`, `unit_taken` or `not_bookable`.' })
  async accept(
    @CurrentUser() principal: Principal,
    @Param() params: VenueBookingParamDto,
    @Body() body: VenueBookingNoteDto,
  ): Promise<VenueTournamentHold> {
    return translateVenueBookingError(async () =>
      toVenueTournamentHold(
        await this.holds.decide(
          params.businessId,
          params.bookingId,
          'accept',
          body.notes ?? null,
          principal.id,
        ),
      ),
    );
  }

  @Post(':bookingId/decline')
  @HttpCode(200)
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({ summary: 'Decline the request.' })
  @ApiOkResponse({ description: '`VenueTournamentHold`.' })
  @ApiNotFoundResponse({ description: 'No such request at this business.' })
  @ApiConflictResponse({ description: '`illegal_transition`.' })
  async decline(
    @CurrentUser() principal: Principal,
    @Param() params: VenueBookingParamDto,
    @Body() body: VenueBookingNoteDto,
  ): Promise<VenueTournamentHold> {
    return translateVenueBookingError(async () =>
      toVenueTournamentHold(
        await this.holds.decide(
          params.businessId,
          params.bookingId,
          'decline',
          body.notes ?? null,
          principal.id,
        ),
      ),
    );
  }
}
