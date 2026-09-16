/**
 * What `/admin/venue-bookings` takes and answers (P55 · TASK-055, feature map
 * §40).
 *
 * The row is `VenueBookingResponse` plus the venue's name. Nothing is removed:
 * a booking looked at from the Super Admin console is the same booking the
 * venue answers, and a second, narrower shape would be a second place for
 * `capacityBlocked` to stop meaning what P54's capacity lock makes it mean.
 *
 * The param DTO is its own class rather than `VenueBookingParamDto`, which
 * extends the business-scoped one and would put a `businessId` in a path that
 * has none.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsISO8601, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { VENUE_BOOKING_STATUSES, type VenueBookingStatus } from '@jeiger/contracts';

import type { BookingWithEvent } from '../venue-booking.service.js';
import { toVenueBookingResponse } from '../venue-bookings.controller.js';
import { VenueBookingResponse } from './venue-booking.dto.js';

export class AdminVenueBookingParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  bookingId!: string;
}

export class AdminVenueBookingQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'One venue’s bookings; absent means every venue’s.',
  })
  @IsOptional()
  @IsUUID('4')
  businessId?: string;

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

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class AdminVenueBookingResponse extends VenueBookingResponse {
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Null when the venue can no longer be resolved; the booking is still listed.',
  })
  businessName!: string | null;
}

export class AdminVenueBookingListResponse {
  @ApiProperty({ type: [AdminVenueBookingResponse] }) items!: AdminVenueBookingResponse[];
  @ApiProperty() total!: number;
}

export function toAdminVenueBookingResponse(
  booking: BookingWithEvent,
  businessName: string | null,
): AdminVenueBookingResponse {
  return { ...toVenueBookingResponse(booking), businessName };
}
