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
import type {
  DatingBacktrackRefusal,
  MatchExtendRefusal,
  MatchRematchRefusal,
} from '@jeiger/contracts';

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

/* --------------------------------------------------------- matches (P67) */

/** Not this person's match, or no such match — the same sentence for both. */
export const matchNotFound = (): DatingRejectedError =>
  new DatingRejectedError('not_found', 'No such match.');

export const extendRefused = (reason: MatchExtendRefusal): DatingRejectedError =>
  new DatingRejectedError(
    'conflict',
    reason === 'limit_reached'
      ? 'This match has been extended as many times as it can be.'
      : reason === 'already_moved'
        ? 'The first move has been made; there is nothing to extend.'
        : reason === 'paused'
          ? 'This match is paused while Date Mode is off.'
          : reason === 'expired'
            ? 'This match has expired. Rematch to reopen it.'
            : 'Only an active match can be extended.',
    { reason },
  );

export const rematchRefused = (reason: MatchRematchRefusal): DatingRejectedError =>
  new DatingRejectedError(
    'conflict',
    reason === 'unmatched'
      ? 'This match was ended and cannot be reopened.'
      : 'Only an expired match can be rematched.',
    { reason },
  );

/** `match.extend_limit` has no row at any scope (PRD §12 q7). */
export const extendUnconfigured = (): DatingRejectedError =>
  new DatingRejectedError('unavailable', 'Extending a match is not available right now.', {
    reason: 'unconfigured',
  });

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
