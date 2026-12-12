/**
 * The wire shapes of P44's venue booking routes. The contracts are
 * `VenueBooking*Schema` in `@jeiger/contracts`; these are their class-validator
 * and Swagger mirrors, as every controller in `apps/api` has.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  BUSINESS_THREAD_SUBJECT_TYPES,
  VENUE_BOOKING_STATUSES,
  VENUE_REQUEST_TRIGGERS,
  type BusinessThreadSubjectType,
  type VenueBookingStatus,
  type VenueRequestTrigger,
} from '@jeiger/contracts';

/* -------------------------------------------------------------- parameters */

export class VenueBookingsParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;
}

export class VenueBookingParamDto extends VenueBookingsParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  bookingId!: string;
}

export class EventVenueBookingParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  eventId!: string;
}

/* ------------------------------------------------------------------ queries */

export class VenueBookingListQueryDto {
  @ApiPropertyOptional({ enum: VENUE_BOOKING_STATUSES })
  @IsOptional()
  @IsIn(VENUE_BOOKING_STATUSES)
  status?: VenueBookingStatus;

  @ApiPropertyOptional({ format: 'date-time', description: 'Bookings whose slot ends after this.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'Bookings whose slot starts before this.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({ default: 25, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/* ------------------------------------------------------------------- bodies */

export class VenueBookingNoteDto {
  @ApiPropertyOptional({ maxLength: 1000, description: 'Reaches the organizer.' })
  @IsOptional()
  @IsString()
  @Length(1, 1000)
  notes?: string;
}

/** TASK-241a: an acceptance may name the units it gives the booking. */
export class VenueBookingAcceptDto extends VenueBookingNoteDto {
  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'The units (courts, tables, rooms) to give it; the first free ones when absent.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  unitIds?: string[];
}

/** `GET …/venue-bookings/calendar` (TASK-241a): a window, both ends required. */
export class VenueCalendarQueryDto {
  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  from!: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  to!: string;
}

/** TASK-288: `GET …/venue-bookings/lookup?reference=JB-1A2B3C4D`. */
export class VenueBookingLookupQueryDto {
  @ApiProperty({ example: 'JB-1A2B3C4D' })
  @IsString()
  @MaxLength(20)
  reference!: string;
}

export class BookingSlotDto {
  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  start!: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  end!: string;
}

export class VenueBookingProposeTimeDto extends VenueBookingNoteDto {
  @ApiProperty({ type: BookingSlotDto })
  @ValidateNested()
  @Type(() => BookingSlotDto)
  slot!: BookingSlotDto;
}

/* ---------------------------------------------------------------- responses */

export class BookingSlotResponse {
  @ApiProperty({ format: 'date-time' }) start!: string;
  @ApiProperty({ format: 'date-time' }) end!: string;
}

export class VenuePreorderItemResponse {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() quantity!: number;
  @ApiProperty({ nullable: true, type: Number }) unitPriceMinor!: number | null;
  @ApiProperty({ nullable: true, type: String }) currency!: string | null;
}

export class VenueBookingResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Resolved through `EVENT_BOOKINGS` at read time; null for an event that has none.',
  })
  eventTitle!: string | null;
  @ApiProperty({ format: 'uuid' }) businessId!: string;
  @ApiProperty({ format: 'date-time' }) slotStart!: string;
  @ApiProperty({ format: 'date-time' }) slotEnd!: string;
  @ApiProperty() partySize!: number;
  @ApiProperty({ enum: VENUE_BOOKING_STATUSES }) status!: VenueBookingStatus;
  @ApiProperty({ type: BookingSlotResponse, nullable: true })
  proposedSlot!: BookingSlotResponse | null;
  @ApiProperty({ description: 'True exactly while accepted.' }) capacityBlocked!: boolean;
  @ApiProperty({ type: [VenuePreorderItemResponse] }) preorder!: VenuePreorderItemResponse[];
  @ApiProperty({ nullable: true, type: String }) notes!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) conversationId!: string | null;
  @ApiPropertyOptional({ type: [String], format: 'uuid', description: 'TASK-241a: units held.' })
  unitIds?: string[];
  @ApiPropertyOptional({
    format: 'date-time',
    nullable: true,
    type: String,
    description: 'TASK-241c: a hold’s deadline.',
  })
  holdExpiresAt?: string | null;
  @ApiPropertyOptional({ description: 'TASK-241c: confirmed by instant booking.' })
  instant?: boolean;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) decidedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class VenueBookingListResponse {
  @ApiProperty({ type: [VenueBookingResponse] }) items!: VenueBookingResponse[];
  @ApiProperty() total!: number;
}

export class InboxRoutingSubjectResponse {
  @ApiProperty({ enum: Object.values(BUSINESS_THREAD_SUBJECT_TYPES) })
  subjectType!: BusinessThreadSubjectType;

  @ApiProperty({ description: 'False for a notice: there is nothing to accept.' })
  decidable!: boolean;
}

/** `GET /businesses/:businessId/venue-bookings/routing` — the read-only routing panel. */
export class VenueBookingRoutingResponse {
  @ApiProperty({
    enum: VENUE_REQUEST_TRIGGERS,
    description: 'Where `venue.request_on_send` lands for this business.',
  })
  requestTrigger!: VenueRequestTrigger;

  @ApiProperty({ type: [InboxRoutingSubjectResponse] })
  subjects!: InboxRoutingSubjectResponse[];

  @ApiProperty({ description: 'The permission that sees a thread.' }) threadPermission!: string;
  @ApiProperty({ description: 'The permission that may answer one.' }) decisionPermission!: string;
  @ApiProperty({ description: 'How many accounts hold it here.' }) threadHolders!: number;
  @ApiProperty({ description: 'How many accounts hold it here.' }) decisionHolders!: number;
  @ApiProperty() venueCapable!: boolean;
  @ApiProperty({ nullable: true, type: Number }) capacity!: number | null;
}
