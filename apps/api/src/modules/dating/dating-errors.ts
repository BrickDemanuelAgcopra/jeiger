/**
 * What the dating engine refuses with, and the status each refusal becomes.
 * The `rsvp-errors.ts` shape: services throw one class, controllers translate.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type {
  BeeRespondRefusal,
  DateModeRequirement,
  DatingBacktrackRefusal,
  InstantMatchRefusal,
  MatchExtendRefusal,
  MatchRematchRefusal,
} from '@jeiger/contracts';

export type DatingErrorCode =
  | 'mode'
  | 'capability'
  | 'invalid'
  | 'unavailable'
  | 'not_found'
  | 'conflict'
  | 'quota'
  // P69. A Share Date link that was revoked or has expired.
  | 'gone';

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

/**
 * Date Mode is off for this request. `requires` (PRD §12 q453) says the switch
 * is on but the region wants a photo verification first — still the pipeline's
 * `mode` step, because `DENY_REASONS` is closed, with a detail a client reads
 * through `dateModeRequirementOf` to link to verification.
 */
export const modeOff = (requires?: DateModeRequirement): DatingRejectedError =>
  requires === undefined
    ? new DatingRejectedError('mode', 'Turn Date Mode on to see people.', { reason: 'mode' })
    : new DatingRejectedError('mode', 'Verify your photo to use dating here.', {
        reason: 'mode',
        requires,
      });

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

/* ------------------------------------ Liked You, Notes, SuperSwipe, Spotlight, Discover (P68) */

/**
 * A wallet refusal, in the guard's own shapes: a capability the pipeline
 * refuses is 403 `{reason}` (`flag`/`geo`/`mode`/`role`), an empty wallet is
 * 403 `{reason: 'quota', resetsAt?, purchasable: true}` — the like-quota
 * sentence with the one addition a pack makes possible.
 */
export const consumableDenied = (reason: 'flag' | 'geo' | 'mode' | 'role'): DatingRejectedError =>
  new DatingRejectedError('capability', 'That is not available to you.', { reason });

export const consumableExhausted = (
  kind: 'superswipe' | 'spotlight' | 'note',
  resetsAt: string | null,
): DatingRejectedError =>
  new DatingRejectedError(
    'quota',
    kind === 'superswipe'
      ? 'You have no SuperSwipes left.'
      : kind === 'note'
        ? 'You have no Notes left.'
        : 'You have no Spotlights left.',
    { reason: 'quota', kind, purchasable: true, ...(resetsAt === null ? {} : { resetsAt }) },
  );

/** The pair already holds a like that carried something else, or nothing. */
export const alreadyLiked = (): DatingRejectedError =>
  new DatingRejectedError('conflict', 'You have already liked this person.', {
    reason: 'already_liked',
  });

/** Over `messaging.note_max_length`. */
export const noteTooLong = (max: number): DatingRejectedError =>
  new DatingRejectedError('invalid', `A Note can be at most ${String(max)} characters.`, {
    fieldErrors: [
      { field: 'text', code: 'too_long', message: `At most ${String(max)} characters.` },
    ],
  });

/** The Note review hook (P71's Review Before You Send) asked for a change or refused. */
export const noteRefused = (
  outcome: 'block' | 'require_edit',
  message: string,
): DatingRejectedError =>
  new DatingRejectedError('invalid', message, {
    reason: outcome === 'block' ? 'note_blocked' : 'note_requires_edit',
    fieldErrors: [{ field: 'text', code: outcome, message }],
  });

/** `dating.spotlight_minutes` / `dating.spotlight_multiplier` have no row (PRD §12 q390). */
export const spotlightUnconfigured = (): DatingRejectedError =>
  new DatingRejectedError('unavailable', 'Spotlight is not available right now.', {
    reason: 'unconfigured',
  });

/** A surface behind a flag that is off here (`liked_you`, `discover`). */
export const surfaceOff = (): DatingRejectedError =>
  new DatingRejectedError('capability', 'That is not available to you.', { reason: 'flag' });

/* -------------------------------------------------- Instant Match (P87c) */

/** No such event, or one this viewer may not see — the same sentence for both. */
export const instantMatchEventNotFound = (): DatingRejectedError =>
  new DatingRejectedError('not_found', 'No such event.');

/**
 * The event's own half of the rule said no (`instantMatchDecision`). The
 * window travels with it so a screen can say *when* rather than only "not
 * now"; `no_window` carries none, because an event with no start has none.
 */
export const instantMatchRefused = (
  reason: InstantMatchRefusal,
  window: { readonly opensAt: string; readonly closesAt: string } | null,
): DatingRejectedError =>
  new DatingRejectedError(
    'conflict',
    reason === 'event_not_eligible'
      ? 'Instant Match does not run at this event.'
      : reason === 'no_window'
        ? 'This event has no start time, so there is nothing to scan around.'
        : reason === 'not_open'
          ? 'Instant Match has not opened at this event yet.'
          : reason === 'closed'
            ? 'Instant Match has closed at this event.'
            : reason === 'scanner_not_attending'
              ? 'You need to be on this event’s attendee list.'
              : 'They are no longer on this event’s attendee list.',
    { reason, ...(window === null ? {} : window) },
  );

/**
 * A code that names nothing **on this event** — forged, another event's, or
 * one the owner has since replaced. All four answer the same thing, because
 * telling them apart is telling somebody which guesses were close (ADR-054).
 */
export const datingCodeNotFound = (): DatingRejectedError =>
  new DatingRejectedError('not_found', 'That code is not one of ours.');

/** Somebody else already scanned it. A code is one showing and one match. */
export const datingCodeUsed = (): DatingRejectedError =>
  new DatingRejectedError('conflict', 'That code has already been used — ask for a new one.', {
    reason: 'code_used',
  });

/* ----------------------------------------------------------- Bee (P105b) */

/** Not one of this person's proposals, or no such proposal — the same sentence for both. */
export const beeProposalNotFound = (): DatingRejectedError =>
  new DatingRejectedError('not_found', 'No such proposal.');

export const beeRespondRefused = (reason: BeeRespondRefusal): DatingRejectedError =>
  new DatingRejectedError(
    'conflict',
    reason === 'expired'
      ? 'This proposal has expired.'
      : reason === 'already_answered'
        ? 'You have already answered this proposal.'
        : 'This proposal is closed.',
    { reason },
  );

export const beeAnswersInvalid = (fieldErrors: readonly DatingFieldError[]): DatingRejectedError =>
  new DatingRejectedError('invalid', 'Those answers do not fit the questions.', { fieldErrors });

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
      case 'gone': {
        throw new GoneException({ message: error.message, ...error.details });
      }
    }
  }
}
