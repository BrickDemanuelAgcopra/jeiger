/**
 * Cost-share's refusals, and the one place they become HTTP.
 *
 * - **404** `not_found` — including an event the caller may not see or change,
 *   which must not be distinguishable from one that does not exist.
 * - **409** `illegal_transition` — the event is not in a state the move leaves
 *   from. A retry of the same body cannot fix it.
 * - **403** `capability` — the PDD §6 pipeline refused a scheme's capability,
 *   in `RequiresGuard`'s shape (`reason`, `upgradePath`, `resetsAt`).
 * - **400** `invalid` — with `errors`, PDD §8.3's structured field errors, so
 *   the form marks the rows.
 * - **409** `invitation_used` — an invitation link that has already been
 *   answered (P46). Distinct from `illegal_transition` so the form can say
 *   "you already answered" rather than "this event cannot be answered".
 * - **410** `invitation_expired` — the link is past the event's
 *   `invite_expires_at`, or the event expired (P46).
 *
 * A **forged** token is a plain 404, indistinguishable from an event that does
 * not exist: which of the two it is would tell a guesser they had the event id.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import type { CostShareFieldError } from '@jeiger/contracts';

export type CostShareRejection =
  | 'not_found'
  | 'invalid'
  | 'illegal_transition'
  | 'capability'
  | 'invitation_used'
  | 'invitation_expired';

export class CostShareRejectedError extends Error {
  constructor(
    readonly reason: CostShareRejection,
    message: string,
    readonly details?: Record<string, unknown> & {
      readonly errors?: readonly CostShareFieldError[];
    },
  ) {
    super(message);
    this.name = 'CostShareRejectedError';
  }
}

/** Run a service call and turn its refusal into the right status. */
export async function translateCostShareError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof CostShareRejectedError)) throw error;
    const body = { message: error.message, reason: error.reason, ...error.details };
    switch (error.reason) {
      case 'not_found': {
        throw new NotFoundException(error.message);
      }
      case 'illegal_transition': {
        throw new ConflictException(body);
      }
      case 'capability': {
        // `details.reason` is the pipeline's deny reason, as `RequiresGuard` gives it.
        throw new ForbiddenException({ message: error.message, ...error.details });
      }
      case 'invalid': {
        throw new BadRequestException(body);
      }
      case 'invitation_used': {
        throw new ConflictException(body);
      }
      case 'invitation_expired': {
        throw new GoneException(body);
      }
    }
  }
}
