/**
 * The guest's side of the Restaurant Suite (P81 · `RST-1`; feature map §22
 * "Consumer" column: Book, Join): what can be booked, holding a table, a
 * booking link, the waitlist's summary and joining it.
 *
 * **No `@Requires()`, waived `universal` in the sweep, deliberately.** Booking
 * a table is something every account may do — feature map §29 sells
 * `reservations` to *businesses* — so `@Requires('reservations')` here would
 * refuse every guest at step 4. The capability in play is the business's, and
 * it is asked service-side of the business at the act (`RestaurantCapabilities`:
 * `can('reservations')` on the owner's plan), behind the `restaurant` flag asked
 * directly. The dashboard's routes carry `@Requires('reservations')`.
 *
 * The guest's paths are under `restaurants/`, not `businesses/:id/reservations`,
 * so none of them can be shadowed by the dashboard's `:reservationId` route.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  BookingLinkTarget,
  Reservation,
  ReservationAvailability,
  ReservationOptions,
  WaitlistJoinResult,
  WaitlistSummary,
} from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { AvailabilityQueryDto, ReservationHoldDto, WaitlistJoinDto } from './restaurant.dto.js';
import { answer } from './restaurant.errors.js';
import { ReservationAvailabilityService } from './reservations/reservation-availability.service.js';
import { ReservationSettingsService } from './reservations/reservation-settings.service.js';
import { ReservationService } from './reservations/reservation.service.js';
import { WaitlistService } from './waitlist/waitlist.service.js';

export type RestaurantHttpRequest = FlagRequestContext;

@ApiTags('restaurants')
@Controller({ path: 'restaurants', version: '1' })
export class RestaurantsController {
  constructor(
    private readonly availability: ReservationAvailabilityService,
    private readonly reservations: ReservationService,
    private readonly settings: ReservationSettingsService,
    private readonly waitlist: WaitlistService,
  ) {}

  @Get('booking-links/:code')
  @Public()
  @ApiOperation({
    summary: 'The restaurant a booking link books (feature map §22 "booking links").',
  })
  @ApiOkResponse({ description: '`{ businessId, businessName, label, code }`.' })
  async link(@Param('code') code: string): Promise<BookingLinkTarget> {
    return answer(() => this.settings.linkTarget(code));
  }

  @Get(':businessId/reservations/options')
  @Public()
  @ApiOperation({
    summary: 'Whether this restaurant takes reservations here, and on what terms.',
    description: 'Party sizes, how far ahead, the seating areas and the cancellation policy.',
  })
  @ApiOkResponse({ description: 'The options; `accepting: false` when nothing can be booked.' })
  async options(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Req() request: RestaurantHttpRequest,
  ): Promise<ReservationOptions> {
    return answer(() => this.availability.options(businessId, buildFlagContext(request)));
  }

  @Get(':businessId/reservations/availability')
  @Public()
  @ApiOperation({
    summary: 'Every time a party of this size could book on one date, with the areas that fit.',
  })
  @ApiOkResponse({ description: 'The slots, earliest first; none when not accepting.' })
  async slots(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: AvailabilityQueryDto,
    @Req() request: RestaurantHttpRequest,
  ): Promise<ReservationAvailability> {
    return answer(() =>
      this.availability.availability(
        businessId,
        query.date,
        query.partySize,
        buildFlagContext(request),
      ),
    );
  }

  @Post(':businessId/reservations')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Hold a table while the guest fills in their details.',
    description:
      'Held for `reservation.hold_minutes`; confirm it at `POST /me/reservations/:id/confirm`. ' +
      'Refused `slot_refused` (with the reason) when the time cannot be booked.',
  })
  @ApiOkResponse({ description: 'The held reservation.' })
  async hold(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Req() request: RestaurantHttpRequest,
    @Body() body: ReservationHoldDto,
  ): Promise<Reservation> {
    return answer(() =>
      this.reservations.hold(
        { userId: principal.id, flags: buildFlagContext(request) },
        businessId,
        body,
      ),
    );
  }

  @Get(':businessId/waitlist')
  @Public()
  @ApiOperation({ summary: 'Whether the waitlist is open, how many wait, and roughly how long.' })
  @ApiOkResponse({ description: 'The summary; the estimate is the heuristic.' })
  async waitlistSummary(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Req() request: RestaurantHttpRequest,
  ): Promise<WaitlistSummary> {
    return answer(() => this.waitlist.summary(businessId, buildFlagContext(request)));
  }

  @Post(':businessId/waitlist')
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Join the waitlist remotely.',
    description:
      'Answers the place in line and the quoted wait — the model’s, else the heuristic’s. ' +
      'A number given gets SMS updates.',
  })
  @ApiOkResponse({ description: 'The party.' })
  async join(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Req() request: RestaurantHttpRequest,
    @Body() body: WaitlistJoinDto,
  ): Promise<WaitlistJoinResult> {
    return answer(() =>
      this.waitlist.join(
        {
          userId: principal.id,
          flags: buildFlagContext(request),
          source: 'app',
          actor: { type: 'user', id: principal.id },
        },
        businessId,
        body,
      ),
    );
  }
}
