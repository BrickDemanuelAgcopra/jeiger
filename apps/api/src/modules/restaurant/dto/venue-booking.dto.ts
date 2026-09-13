/**
 * The wire shapes of P44's venue booking routes. The contracts are
 * `VenueBooking*Schema` in `@jeiger/contracts`; these are their class-validator
 * and Swagger mirrors, as every controller in `apps/api` has.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { VENUE_BOOKING_STATUSES, type VenueBookingStatus } from '@jeiger/contracts';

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
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) decidedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class VenueBookingListResponse {
  @ApiProperty({ type: [VenueBookingResponse] }) items!: VenueBookingResponse[];
  @ApiProperty() total!: number;
}
