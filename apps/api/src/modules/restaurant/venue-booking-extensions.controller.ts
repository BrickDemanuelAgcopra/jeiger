/**
 * Session extensions — TASK-243o (`RST-6`; PRD §12 q1430, q1431).
 *
 * - `GET|POST /events/:eventId/venue-booking/extensions` — the organizer's
 *   side: the extensions of the event's booking, and one more. The organizer's
 *   alone (anybody else: the 404 a missing event gets).
 * - `GET|POST /businesses/:businessId/venue-bookings/:bookingId/extensions` —
 *   the venue's side, under `permission.reservation.manage` like every other
 *   decision on its book.
 *
 * No `@Requires()` on either write: lengthening a booking already accepted is
 * how the organizer and the venue use what they agreed, not a capability a
 * plan sells — waived `universal` in the sweep, like the hold and the payment.
 * The flag `venue_session_extensions` is asked in the service.
 *
 * A refused extension is a 409 carrying `reason` (a `VenueExtensionRefusal`);
 * the flag off is a 403 with `reason: 'off'`.
 */

import {
  Body,
  ConflictException,
  Controller,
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
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import {
  fieldErrorsFromZod,
  VENUE_EXTENSION_MINUTES_MAX,
  VENUE_EXTENSION_MINUTES_MIN,
  VenueBookingExtendWriteSchema,
  type VenueBookingExtension,
} from '@jeiger/contracts';

import { ValidationFailedException } from '../../common/exceptions/validation-failed.exception.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { EventVenueBookingParamDto, VenueBookingParamDto } from './dto/venue-booking.dto.js';
import { translateVenueBookingError } from './venue-booking-errors.js';
import {
  VenueBookingExtensionService,
  VenueExtensionRefusedError,
} from './venue-booking-extension.service.js';

const MANAGE = 'permission.reservation.manage';

export class VenueBookingExtendDto {
  @ApiProperty({
    minimum: VENUE_EXTENSION_MINUTES_MIN,
    maximum: VENUE_EXTENSION_MINUTES_MAX,
    description: 'How many more minutes, in steps of five.',
  })
  @IsInt()
  @Min(VENUE_EXTENSION_MINUTES_MIN)
  @Max(VENUE_EXTENSION_MINUTES_MAX)
  minutes!: number;
}

/** The step and bounds the contracts schema adds, as the same 400 the pipe gives. */
function minutesOf(body: VenueBookingExtendDto): number {
  const parsed = VenueBookingExtendWriteSchema.safeParse({ minutes: body.minutes });
  if (!parsed.success) {
    throw new ValidationFailedException(
      fieldErrorsFromZod(parsed.error).map(({ path, code, message }) => ({
        path: path === '' ? 'minutes' : path,
        code,
        message,
      })),
    );
  }
  return parsed.data.minutes;
}

/** A refused extension is a 409 (403 when off) carrying the reason both consoles word. */
async function translateExtension<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await translateVenueBookingError(run);
  } catch (error) {
    if (error instanceof VenueExtensionRefusedError) {
      const body = { message: error.message, reason: error.refusal };
      if (error.refusal === 'off') throw new ForbiddenException(body);
      throw new ConflictException(body);
    }
    throw error;
  }
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/venue-booking/extensions', version: '1' })
export class EventVenueExtensionsController {
  constructor(private readonly extensions: VenueBookingExtensionService) {}

  @Get()
  @ApiOperation({ summary: 'The extensions of your event’s venue booking, oldest first.' })
  @ApiOkResponse({ description: '`VenueBookingExtension[]`.' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async list(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueBookingExtension[]> {
    return translateExtension(async () =>
      this.extensions.listForOrganizer(principal.id, params.eventId),
    );
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Extend your event’s accepted lane or court booking when the same units are free.',
  })
  @ApiOkResponse({ description: '`VenueBookingExtension`.' })
  @ApiForbiddenResponse({ description: '`reason: off` — extensions are not open.' })
  @ApiConflictResponse({ description: 'A `VenueExtensionRefusal` in `reason`.' })
  @ApiNotFoundResponse({ description: 'Not your event, or it has no venue booking.' })
  async extend(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
    @Body() body: VenueBookingExtendDto,
  ): Promise<VenueBookingExtension> {
    const minutes = minutesOf(body);
    return translateExtension(async () =>
      this.extensions.extendForOrganizer(principal.id, params.eventId, minutes),
    );
  }
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/venue-bookings/:bookingId/extensions', version: '1' })
export class BusinessVenueExtensionsController {
  constructor(private readonly extensions: VenueBookingExtensionService) {}

  @Get()
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'This booking’s extensions, oldest first.' })
  @ApiOkResponse({ description: '`VenueBookingExtension[]`.' })
  @ApiNotFoundResponse({ description: 'No such booking at this venue.' })
  async list(@Param() params: VenueBookingParamDto): Promise<VenueBookingExtension[]> {
    return translateExtension(async () =>
      this.extensions.listForVenue(params.businessId, params.bookingId),
    );
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Extend an accepted lane or court booking when the same units are free.',
  })
  @ApiOkResponse({ description: '`VenueBookingExtension`.' })
  @ApiConflictResponse({ description: 'A `VenueExtensionRefusal` in `reason`.' })
  @ApiNotFoundResponse({ description: 'No such booking at this venue.' })
  async extend(
    @CurrentUser() principal: Principal,
    @Param() params: VenueBookingParamDto,
    @Body() body: VenueBookingExtendDto,
  ): Promise<VenueBookingExtension> {
    const minutes = minutesOf(body);
    return translateExtension(async () =>
      this.extensions.extendForVenue(params.businessId, params.bookingId, minutes, principal.id),
    );
  }
}
