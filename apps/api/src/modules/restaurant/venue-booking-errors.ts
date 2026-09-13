/**
 * Why a venue booking write was refused, and the HTTP status each reason is.
 *
 * `not_found` covers a booking of another business as well as one that does not
 * exist: which bookings a venue holds is nobody else's business, so the two are
 * one answer (the `EventAccess` posture).
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

export type VenueBookingRejection =
  'not_found' | 'illegal_transition' | 'capacity' | 'not_bookable' | 'invalid';

export class VenueBookingRejectedError extends Error {
  constructor(
    readonly reason: VenueBookingRejection,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'VenueBookingRejectedError';
  }
}

/** Run a service call and turn its refusal into the right status. */
export async function translateVenueBookingError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof VenueBookingRejectedError)) throw error;
    const body = { message: error.message, reason: error.reason, ...error.details };
    switch (error.reason) {
      case 'not_found':
        throw new NotFoundException(error.message);
      case 'illegal_transition':
      case 'capacity':
      case 'not_bookable':
        throw new ConflictException(body);
      default:
        throw new BadRequestException(body);
    }
  }
}
