/**
 * Rain checks and lost-time credits — TASK-243f (`RST-7`; PRD §12 q1350,
 * ADR-181 §5).
 *
 * - `GET /businesses/:businessId/venue-rain-checks[?bookingId=]`,
 *   `POST …/closure`, `POST …/:rainCheckId/redeem` and
 *   `POST /businesses/:businessId/venue-bookings/:bookingId/rain-check` — the
 *   venue's staff: `permission.reservation.manage`. No `@Requires()`: issuing
 *   a credit for a booking already taken sells nothing (waived `universal`).
 * - `GET /events/:eventId/venue-rain-checks` — the organizer's own, at the
 *   event's venue (anybody else: the 404 a missing event gets).
 *
 * The flag `venue_rain_checks` is asked in the service.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import {
  fieldErrorsFromZod,
  VENUE_RAIN_CHECK_KINDS,
  VENUE_RAIN_CHECK_REASONS,
  VENUE_RAIN_CHECK_UNITS,
  VenueRainCheckClosureSchema,
  VenueRainCheckIssueSchema,
  VenueRainCheckRedeemSchema,
  type VenueRainCheck,
  type VenueRainCheckClosureResult,
} from '@jeiger/contracts';

import { asSubmitted } from '../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../common/exceptions/validation-failed.exception.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  EventVenueBookingParamDto,
  VenueBookingParamDto,
  VenueBookingsParamDto,
} from './dto/venue-booking.dto.js';
import { translateVenueBookingError } from './venue-booking-errors.js';
import { VenueRainCheckService } from './venue-rain-check.service.js';

const MANAGE = 'permission.reservation.manage';

export class VenueRainCheckParamDto extends VenueBookingsParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  rainCheckId!: string;
}

export class VenueRainCheckListQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Issued for, or spent on, this booking.' })
  @IsOptional()
  @IsUUID('4')
  bookingId?: string;
}

/** Validated by `VenueRainCheckIssueSchema`. */
export class IssueVenueRainCheckDto {
  @ApiProperty({ enum: VENUE_RAIN_CHECK_KINDS })
  @IsIn(VENUE_RAIN_CHECK_KINDS)
  kind!: string;

  @ApiProperty({ enum: VENUE_RAIN_CHECK_REASONS })
  @IsIn(VENUE_RAIN_CHECK_REASONS)
  reason!: string;

  @ApiProperty({ enum: VENUE_RAIN_CHECK_UNITS })
  @IsIn(VENUE_RAIN_CHECK_UNITS)
  unit!: string;

  @ApiProperty({ description: 'Minor units, places or minutes, by `unit`.' })
  @IsInt()
  amount!: number;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  restrictions?: string | null;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601()
  expiresAt!: string;
}

/** Validated by `VenueRainCheckClosureSchema`. */
export class VenueRainCheckClosureDto {
  @ApiProperty({ format: 'date-time' })
  @IsISO8601()
  from!: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601()
  to!: string;

  @ApiProperty({ enum: ['closure', 'weather'] })
  @IsIn(['closure', 'weather'])
  reason!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  restrictions?: string | null;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601()
  expiresAt!: string;
}

/** Validated by `VenueRainCheckRedeemSchema`. */
export class RedeemVenueRainCheckDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  bookingId!: string;

  @ApiProperty({ description: 'In the check’s unit.' })
  @IsInt()
  amount!: number;
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/venue-rain-checks', version: '1' })
export class BusinessVenueRainChecksController {
  constructor(private readonly rainChecks: VenueRainCheckService) {}

  @Get()
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'The venue’s rain checks: for one booking, or the latest hundred.' })
  @ApiOkResponse({ description: '`VenueRainCheck[]`.' })
  @ApiNotFoundResponse({ description: 'No such booking at this venue.' })
  async list(
    @Param() params: VenueBookingsParamDto,
    @Query() query: VenueRainCheckListQueryDto,
  ): Promise<VenueRainCheck[]> {
    return translateVenueBookingError(async () =>
      this.rainChecks.forBusiness(params.businessId, query.bookingId),
    );
  }

  @Post('closure')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'A closure: a rain check for every booking standing in the window.',
    description:
      'Worth what each booking paid the venue, otherwise its places. A booking that already ' +
      'has one is counted, not issued again. Refused while `venue_rain_checks` is off.',
  })
  @ApiOkResponse({ description: '`VenueRainCheckClosureResult`.' })
  async closure(
    @CurrentUser() principal: Principal,
    @Param() params: VenueBookingsParamDto,
    @Body() body: VenueRainCheckClosureDto,
  ): Promise<VenueRainCheckClosureResult> {
    const parsed = VenueRainCheckClosureSchema.safeParse({
      ...asSubmitted(body),
      restrictions: body.restrictions ?? null,
    });
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateVenueBookingError(async () =>
      this.rainChecks.closure(params.businessId, parsed.data, principal.id),
    );
  }

  @Post(':rainCheckId/redeem')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Redeem part or all of a rain check against a later booking of its holder here.',
  })
  @ApiOkResponse({ description: '`VenueRainCheck`, with what is left.' })
  @ApiNotFoundResponse({ description: 'No such rain check or booking at this venue.' })
  @ApiConflictResponse({
    description: 'Void, used up, expired, too much, or not the holder’s later standing booking.',
  })
  async redeem(
    @CurrentUser() principal: Principal,
    @Param() params: VenueRainCheckParamDto,
    @Body() body: RedeemVenueRainCheckDto,
  ): Promise<VenueRainCheck> {
    const parsed = VenueRainCheckRedeemSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateVenueBookingError(async () =>
      this.rainChecks.redeem(params.businessId, params.rainCheckId, parsed.data, principal.id),
    );
  }
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/venue-bookings/:bookingId/rain-check', version: '1' })
export class BusinessVenueBookingRainCheckController {
  constructor(private readonly rainChecks: VenueRainCheckService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Issue a rain check or lost-time credit for one booking.',
    description: 'Money, places or minutes (minutes are lost time). Never a cash refund.',
  })
  @ApiOkResponse({ description: '`VenueRainCheck`, as issued.' })
  @ApiNotFoundResponse({ description: 'No such booking at this venue.' })
  @ApiConflictResponse({ description: 'Already issued, or the booking was refunded.' })
  async issue(
    @CurrentUser() principal: Principal,
    @Param() params: VenueBookingParamDto,
    @Body() body: IssueVenueRainCheckDto,
  ): Promise<VenueRainCheck> {
    const parsed = VenueRainCheckIssueSchema.safeParse({
      ...asSubmitted(body),
      restrictions: body.restrictions ?? null,
    });
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateVenueBookingError(async () =>
      this.rainChecks.issue(params.businessId, params.bookingId, parsed.data, principal.id),
    );
  }
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/venue-rain-checks', version: '1' })
export class EventVenueRainChecksController {
  constructor(private readonly rainChecks: VenueRainCheckService) {}

  @Get()
  @ApiOperation({ summary: 'The rain checks you hold at this event’s venue.' })
  @ApiOkResponse({ description: '`VenueRainCheck[]`.' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async list(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueRainCheck[]> {
    return translateVenueBookingError(async () =>
      this.rainChecks.forOrganizer(principal.id, params.eventId),
    );
  }
}
