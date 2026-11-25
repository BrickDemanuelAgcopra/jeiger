/**
 * Quotes on a booking request — TASK-243e (`RST-4`, `RST-6`, `RST-7`; PRD §12
 * q1350, ADR-181 §4).
 *
 * - `GET|POST /businesses/:businessId/venue-bookings/:bookingId/quote` — the
 *   venue: `permission.reservation.manage`, and on the write `@Requires('venue.book')`
 *   with the listing's categories on the request, as the venue's accept carries
 *   (quoting is taking a booking).
 * - `GET /events/:eventId/venue-quote`, `POST …/accept`, `POST …/decline` — the
 *   organizer's alone (anybody else: the 404 a missing event gets). No
 *   `@Requires()`: answering the venue the organizer already asked sells
 *   nothing (waived `universal`); accepting runs the venue's own acceptance.
 *
 * The flag `venue_quotes` is asked in the service.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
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
import {
  IsArray,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { fieldErrorsFromZod, VenueQuoteWriteSchema, type VenueQuote } from '@jeiger/contracts';

import { asSubmitted } from '../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../common/exceptions/validation-failed.exception.js';
import { WithBusinessCategoryContext } from '../business/category-context.guard.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { EventVenueBookingParamDto, VenueBookingParamDto } from './dto/venue-booking.dto.js';
import { translateVenueBookingError } from './venue-booking-errors.js';
import { VenueQuoteService } from './venue-quote.service.js';

const MANAGE = 'permission.reservation.manage';

/** Validated by `VenueQuoteWriteSchema`. */
export class SendVenueQuoteDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object' },
    description: '`{ label, quantity, unitPriceMinor, startsAt, endsAt }` per line.',
  })
  @IsArray()
  lines!: unknown[];

  @ApiProperty({ description: '0: the whole is due on acceptance.' })
  @IsInt()
  depositMinor!: number;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  @IsOptional()
  @IsISO8601()
  depositDueAt?: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  @IsOptional()
  @IsISO8601()
  balanceDueAt?: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  @IsOptional()
  @IsISO8601()
  finalHeadcountAt?: string | null;

  @ApiProperty({
    type: 'array',
    items: { type: 'object' },
    description: '`{ daysBefore, refundPercent }` per step.',
  })
  @IsArray()
  cancellation!: unknown[];

  @ApiProperty({ format: 'date-time' })
  @IsISO8601()
  expiresAt!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    description:
      'TASK-243l: a golf shotgun start, `{ holes: 9 | 18, starts: [{ hole, groups }] }`.',
  })
  @IsOptional()
  @IsObject()
  shotgun?: unknown;
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/venue-bookings/:bookingId/quote', version: '1' })
export class BusinessVenueQuoteController {
  constructor(private readonly quotes: VenueQuoteService) {}

  @Get()
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'The latest quote on a request, or an empty body before one.' })
  @ApiOkResponse({ description: '`VenueQuote`, or an empty body.' })
  async get(@Param() params: VenueBookingParamDto): Promise<VenueQuote | null> {
    return translateVenueBookingError(async () =>
      this.quotes.forBusiness(params.businessId, params.bookingId),
    );
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({
    summary: 'Quote a request: lines, deposit, dates and a cancellation schedule.',
    description: 'Withdraws a quote already sent. Refused while `venue_quotes` is off.',
  })
  @ApiOkResponse({ description: '`VenueQuote`, as sent.' })
  @ApiConflictResponse({ description: '`illegal_transition`: the request was already answered.' })
  async send(
    @CurrentUser() principal: Principal,
    @Param() params: VenueBookingParamDto,
    @Body() body: SendVenueQuoteDto,
  ): Promise<VenueQuote> {
    const parsed = VenueQuoteWriteSchema.safeParse({
      ...asSubmitted(body),
      depositDueAt: body.depositDueAt ?? null,
      balanceDueAt: body.balanceDueAt ?? null,
      finalHeadcountAt: body.finalHeadcountAt ?? null,
      note: body.note ?? null,
      shotgun: body.shotgun ?? null,
    });
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateVenueBookingError(async () =>
      this.quotes.send(params.businessId, params.bookingId, parsed.data, principal.id),
    );
  }
}

@ApiTags('venue-bookings')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/venue-quote', version: '1' })
export class EventVenueQuoteController {
  constructor(private readonly quotes: VenueQuoteService) {}

  @Get()
  @ApiOperation({ summary: 'The venue’s quote on this event’s request, or an empty body.' })
  @ApiOkResponse({ description: '`VenueQuote`, or an empty body.' })
  @ApiNotFoundResponse({ description: 'Not your event.' })
  async get(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueQuote | null> {
    return translateVenueBookingError(async () =>
      this.quotes.forOrganizer(principal.id, params.eventId),
    );
  }

  @Post('accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Accept the quote: the booking is accepted and its deposit falls due.',
  })
  @ApiOkResponse({ description: '`VenueQuote`, accepted.' })
  @ApiNotFoundResponse({ description: 'Not your event, or no quote waiting.' })
  @ApiConflictResponse({ description: 'Expired, already answered, or the venue is now full.' })
  async accept(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueQuote> {
    return translateVenueBookingError(async () => this.quotes.accept(principal.id, params.eventId));
  }

  @Post('decline')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Decline the quote; the request stays open for another.' })
  @ApiOkResponse({ description: '`VenueQuote`, declined.' })
  @ApiNotFoundResponse({ description: 'Not your event, or no quote waiting.' })
  async decline(
    @CurrentUser() principal: Principal,
    @Param() params: EventVenueBookingParamDto,
  ): Promise<VenueQuote> {
    return translateVenueBookingError(async () =>
      this.quotes.decline(principal.id, params.eventId),
    );
  }
}
