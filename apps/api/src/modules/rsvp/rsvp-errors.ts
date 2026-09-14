/**
 * The RSVP module's refusals, and the one place they become HTTP.
 *
 * - **404** `not_found` — including an event the caller may not see, or may not
 *   manage, which must not be distinguishable from one that does not exist.
 * - **400** `invalid`, `too_many_guests`, `answer_required` — the body, against
 *   the event's settings and the `rsvp.*` rules.
 * - **403** `capability` — the PDD §6 pipeline refused (`registration.forms`,
 *   or a capacity above the plan's `attendees.max`), in `RequiresGuard`'s shape.
 * - **409** everything a retry of the same body cannot fix: RSVPs not open, not
 *   yet open, closed, a kind that takes none, full, capacity below the
 *   headcount, a status move nobody may make.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { RsvpErrorCode } from '@jeiger/contracts';

export class RsvpRejectedError extends Error {
  constructor(
    readonly reason: RsvpErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'RsvpRejectedError';
  }
}

export const rsvpNotFound = (): RsvpRejectedError =>
  new RsvpRejectedError('not_found', 'No such event.');

/** Run a service call and turn its refusal into the right status. */
export async function translateRsvpError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof RsvpRejectedError)) throw error;
    const body = { message: error.message, reason: error.reason, ...error.details };
    switch (error.reason) {
      case 'not_found': {
        throw new NotFoundException(error.message);
      }
      case 'invalid':
      case 'too_many_guests':
      case 'answer_required': {
        throw new BadRequestException(body);
      }
      case 'capability': {
        throw new ForbiddenException({ message: error.message, ...error.details });
      }
      case 'rsvp_not_open':
      case 'rsvp_not_yet_open':
      case 'rsvp_closed':
      case 'event_not_rsvpable':
      case 'capacity_reached':
      case 'capacity_below_headcount':
      case 'illegal_transition': {
        throw new ConflictException(body);
      }
    }
  }
}
