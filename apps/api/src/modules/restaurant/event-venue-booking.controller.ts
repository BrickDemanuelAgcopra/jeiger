/**
 * `GET /events/:eventId/venue-booking` — the organizer's view of PDD §8.5: did
 * the venue accept, decline or propose another time (`EVT-4`)?
 *
 * Read-only and for the organizer alone. Anybody else — a participant, a
 * stranger, the venue — gets the 404 an event that does not exist would give:
 * the venue sees the booking from its own side, and a participant's business is
 * the event, not its negotiation with a venue. The organizer answers a
 * proposed time by changing the event (P43's `PATCH /events/:eventId`), which
 * is gated where it is written.
 */

import { Controller, Get, Param } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { EventVenueBookingParamDto, VenueBookingResponse } from './dto/venue-booking.dto.js';
import { translateVenueBookingError } from './venue-booking-errors.js';
import { VenueBookingService } from './venue-booking.service.js';
import { toVenueBookingResponse } from './venue-bookings.controller.js';

@ApiTags('venue-bookings')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/venue-booking', version: '1' })
export class EventVenueBookingController {
  constructor(private readonly bookings: VenueBookingService) {}

  @Get()
  @ApiOperation({ summary: 'The newest venue booking for an event you organize.' })
  @ApiOkResponse({ type: VenueBookingResponse })
  @ApiNotFoundResponse({ description: 'Not your event, or it has no venue booking.' })
  async get(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueBookingResponse> {
    return translateVenueBookingError(async () =>
      toVenueBookingResponse(await this.bookings.forOrganizer(params.eventId, principal.id)),
    );
  }
}
