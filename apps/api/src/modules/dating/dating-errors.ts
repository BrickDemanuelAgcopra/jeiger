/**
 * What the dating engine refuses with, and the status each refusal becomes.
 * The `rsvp-errors.ts` shape: services throw one class, controllers translate.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { DatingBacktrackRefusal } from '@jeiger/contracts';

export type DatingErrorCode =
  'mode' | 'capability' | 'invalid' | 'unavailable' | 'not_found' | 'conflict' | 'quota';

export class DatingRejectedError extends Error {
  constructor(
    readonly reason: DatingErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'DatingRejectedError';
  }
}

/** One field error, the `{field, code, message}` shape P45 settled. */
export interface DatingFieldError {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

export const invalidFilters = (fieldErrors: readonly DatingFieldError[]): DatingRejectedError =>
  new DatingRejectedError('invalid', 'Those filters are not well formed.', { fieldErrors });

export const modeOff = (): DatingRejectedError =>
  new DatingRejectedError('mode', 'Turn Date Mode on to see people.', { reason: 'mode' });

/* --------------------------------------------------------- swipes (P66) */

/** A target that is not a candidate for this viewer — absent, Date Mode off, or a block either way. */
export const targetNotFound = (): DatingRejectedError =>
  new DatingRejectedError('not_found', 'That person is not available.');

/**
 * The like quota said no. `resetsAt` is absent when the counter itself could
 * not be reached — the same `{ reason: 'quota' }` without a reset the
 * resolver answers, so a client renders one sentence for both.
 */
export const quotaRefused = (resetsAt: string | undefined): DatingRejectedError =>
  new DatingRejectedError('quota', 'You have used today’s likes.', {
    reason: 'quota',
    ...(resetsAt === undefined ? {} : { resetsAt }),
  });

/** `dating.daily_like_quota` has no row at any scope (PRD §12 q7, q372). */
export const likesUnconfigured = (): DatingRejectedError =>
  new DatingRejectedError('unavailable', 'Likes are not available right now.', {
    reason: 'unconfigured',
  });

/** The pair already holds the other swipe; only Backtrack reopens it. */
export const alreadySwiped = (): DatingRejectedError =>
  new DatingRejectedError('conflict', 'You have already swiped on this person.', {
    reason: 'already_swiped',
  });

export const backtrackRefused = (reason: DatingBacktrackRefusal): DatingRejectedError =>
  new DatingRejectedError(
    'conflict',
    reason === 'last_swipe_was_like'
      ? 'Backtrack undoes a pass, and your last swipe was a like.'
      : 'There is no pass to undo.',
    { reason },
  );

/** Run a service call and turn its refusal into the right status. */
export async function translateDatingError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof DatingRejectedError)) throw error;
    switch (error.reason) {
      case 'invalid': {
        throw new BadRequestException({
          message: error.message,
          reason: 'invalid',
          ...error.details,
        });
      }
      case 'mode':
      case 'capability':
      case 'quota': {
        throw new ForbiddenException({ message: error.message, ...error.details });
      }
      case 'not_found': {
        throw new NotFoundException({ message: error.message, ...error.details });
      }
      case 'conflict': {
        throw new ConflictException({ message: error.message, ...error.details });
      }
      case 'unavailable': {
        throw new ServiceUnavailableException({ message: error.message, ...error.details });
      }
    }
  }
}
