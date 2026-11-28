/**
 * `/api/v1/events/:eventId/venue-waitlist` — the lane waitlist, TASK-243n
 * (`RST-6`; PRD §12 q1460–q1464).
 *
 * - `GET` — the event's place in the line (or its last entry), and whether it
 *   may join now;
 * - `POST` — join the line for the event's slot, when no lanes are free;
 * - `DELETE` — leave it (an offer standing is given back);
 * - `POST /claim` — keep the lanes offered: they become the event's hold.
 *
 * The organizer's alone (anybody else: the 404 a missing event gets). No
 * `@Requires()`: waiting for the venue the event already chose is how it uses
 * that venue, like the hold itself (`venue.book` was asked when the venue was
 * bound) — waived `universal` in the sweep. `venue_waitlist` is asked in the
 * service. A refused join is a 409 carrying `reason` (403 `off`); a claim with
 * no offer standing is a 409 `no_offer`.
 */

import {
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { VenueWaitlistView } from '@jeiger/contracts';

import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { EventVenueBookingParamDto } from './dto/venue-booking.dto.js';
import { translateVenueBookingError } from './venue-booking-errors.js';
import { VenueWaitlistRefusedError, VenueWaitlistService } from './venue-waitlist.service.js';

/** A refused join or claim is a 409 (403 when off) carrying the reason both clients word. */
async function translateWaitlist<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await translateVenueBookingError(run);
  } catch (error) {
    if (error instanceof VenueWaitlistRefusedError) {
      const body = { message: error.message, reason: error.refusal };
      if (error.refusal === 'off') throw new ForbiddenException(body);
      throw new ConflictException(body);
    }
    throw error;
  }
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/venue-waitlist', version: '1' })
export class EventVenueWaitlistController {
  constructor(private readonly waitlist: VenueWaitlistService) {}

  @Get()
  @ApiOperation({ summary: 'Your event’s place in the venue’s waitlist, and whether it may join.' })
  @ApiOkResponse({ description: '`VenueWaitlistView`.' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async view(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueWaitlistView> {
    return translateWaitlist(async () => this.waitlist.view(principal.id, params.eventId));
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Wait for lanes at the venue for your event’s slot, when none are free.',
  })
  @ApiOkResponse({ description: '`VenueWaitlistView`, with the entry.' })
  @ApiForbiddenResponse({ description: '`reason: off` — the waitlist is not open.' })
  @ApiConflictResponse({ description: 'A `VenueWaitlistJoinRefusal` in `reason`.' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async join(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueWaitlistView> {
    return translateWaitlist(async () => this.waitlist.join(principal.id, params.eventId));
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Leave the waitlist; lanes offered to you go to the next in line.' })
  @ApiOkResponse({ description: '`VenueWaitlistView`. Nothing to leave is not an error.' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async leave(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueWaitlistView> {
    return translateWaitlist(async () => this.waitlist.leave(principal.id, params.eventId));
  }

  @Post('claim')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Keep the lanes offered to you: they become your event’s hold.' })
  @ApiOkResponse({ description: '`VenueWaitlistView`.' })
  @ApiConflictResponse({ description: '`reason: no_offer` — no offer is standing.' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async claim(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueWaitlistView> {
    return translateWaitlist(async () => this.waitlist.claim(principal.id, params.eventId));
  }
}
