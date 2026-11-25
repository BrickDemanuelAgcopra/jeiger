/**
 * `/api/v1/events/:eventId/venue-league` — league billing, TASK-243m (`RST-6`,
 * `RST-7`; PRD §12 q1351, ADR-181 §5).
 *
 * `GET` answers the event's series' league, or whether one may be started and
 * why not; `POST` turns the series into a league (books its weeks, charges each
 * on the saved card before it starts); `POST …/cancel` stops it. The
 * organizer's alone (anybody else: the 404 a missing event gets).
 *
 * No `@Requires()`: booking and paying the venue the event already chose is not
 * a capability sold separately — waived `universal` in the sweep, like the hold
 * and the payment. The flag `venue_leagues` is asked in the service.
 */

import {
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { VenueLeagueView } from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { EventVenueBookingParamDto } from './dto/venue-booking.dto.js';
import { translateVenueBookingError } from './venue-booking-errors.js';
import { VenueLeagueRejectedError, VenueLeagueService } from './venue-league.service.js';

async function translateLeague<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await translateVenueBookingError(run);
  } catch (error) {
    if (error instanceof VenueLeagueRejectedError) {
      const body = { message: error.message, reason: error.reason };
      if (error.reason === 'not_found') throw new NotFoundException(body);
      if (error.reason === 'off') throw new ForbiddenException(body);
      throw new ConflictException(body);
    }
    throw error;
  }
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/venue-league', version: '1' })
export class EventVenueLeagueController {
  constructor(private readonly leagues: VenueLeagueService) {}

  @Get()
  @ApiOperation({ summary: 'The series’ league, or whether one may be started.' })
  @ApiOkResponse({ description: '`VenueLeagueView`.' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async view(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueLeagueView> {
    return translateLeague(async () => this.leagues.view(principal.id, params.eventId));
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Turn the weekly series into a league: book every week, charge each.' })
  @ApiOkResponse({ description: '`VenueLeagueView` with the league and its weeks.' })
  @ApiConflictResponse({ description: 'Why not, in `reason` (`VenueLeagueRefusal`).' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async start(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueLeagueView> {
    return translateLeague(async () => this.leagues.start(principal.id, params.eventId));
  }

  @Post('cancel')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Stop the league: later weeks are not charged and their bookings are withdrawn.',
  })
  @ApiOkResponse({ description: '`VenueLeagueView` with the cancelled league.' })
  @ApiNotFoundResponse({ description: 'Not your event, or no running league.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueLeagueView> {
    return translateLeague(async () => this.leagues.cancel(principal.id, params.eventId));
  }
}
