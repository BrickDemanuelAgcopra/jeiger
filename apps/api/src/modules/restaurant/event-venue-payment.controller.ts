/**
 * `/api/v1/events/:eventId/venue-payment` — the organizer prepays the court,
 * TASK-241d (`EVT-22`; PRD §12 q1348, ADR-180 §5).
 *
 * `GET` answers what is owed (settling a charge whose envelope was lost);
 * `POST` starts the card step and answers the Stripe client secret Elements
 * confirms. The organizer's alone (anybody else: the 404 a missing event gets).
 *
 * No `@Requires()`: paying a venue the organizer already chose is not a
 * capability sold separately — waived `universal` in the sweep. The flag
 * `venue_facility_payment` decided whether anything is owed at all.
 */

import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  ConflictException,
  ServiceUnavailableException,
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
import type { VenueFacilityPayment } from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { EventVenueBookingParamDto } from './dto/venue-booking.dto.js';
import { translateVenueBookingError } from './venue-booking-errors.js';
import {
  VenueBookingPaymentService,
  VenuePaymentRejectedError,
} from './venue-booking-payment.service.js';

async function translatePayment<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await translateVenueBookingError(run);
  } catch (error) {
    if (error instanceof VenuePaymentRejectedError) {
      if (error.reason === 'not_configured') {
        throw new ServiceUnavailableException({ message: error.message, reason: error.reason });
      }
      throw new ConflictException({ message: error.message, reason: error.reason });
    }
    throw error;
  }
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/venue-payment', version: '1' })
export class EventVenuePaymentController {
  constructor(private readonly payments: VenueBookingPaymentService) {}

  @Get()
  @ApiOperation({ summary: 'What the organizer owes the venue for the courts, if anything.' })
  @ApiOkResponse({ description: '`VenueFacilityPayment`, or an empty body when nothing is owed.' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async get(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueFacilityPayment | null> {
    return translatePayment(async () => this.payments.forOrganizer(principal.id, params.eventId));
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Start paying the venue: answers the client secret Elements confirms.' })
  @ApiOkResponse({ description: '`VenueFacilityPayment` with `clientSecret`.' })
  @ApiConflictResponse({ description: '`not_due` or `payments_frozen` in `reason`.' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async pay(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueFacilityPayment> {
    // The interceptor replays a repeated Idempotency-Key; the charge itself is
    // keyed on the payment row, so a second card step resumes the same intent.
    return translatePayment(async () => this.payments.checkout(principal.id, params.eventId));
  }
}
