/**
 * The tournament module's refusals and how each reaches the wire (`TRN-*`,
 * TASK-244b). One error class with a closed reason, mapped to a status in one
 * place, so a service never throws an HTTP exception and a controller never
 * decides what a rule meant.
 */

import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

export type TournamentRefusal =
  /** Not there, not yours, not published, or the switch is off for you: one 404. */
  | 'not_found'
  /** `can()` refused; `details.reason` is the pipeline's step. */
  | 'capability'
  /** The state machine does not allow this from where the row is. */
  | 'transition'
  /** Registration is not open for this division. */
  | 'registration_closed'
  | 'already_entered'
  | 'offer_expired'
  | 'invite_expired'
  /** A division with a fee > 0 (TASK-244c brings paid entry). */
  | 'paid_entry_not_available'
  | 'no_ruleset'
  | 'ruleset_mismatch'
  | 'invalid_settings'
  | 'invalid_format_settings'
  | 'capacity_over_limit'
  | 'divisions_over_limit'
  | 'no_divisions'
  | 'too_few_entries'
  | 'partner_required'
  | 'partner_invalid'
  | 'window_invalid';

const NOT_FOUND: ReadonlySet<TournamentRefusal> = new Set(['not_found']);
const CONFLICT: ReadonlySet<TournamentRefusal> = new Set([
  'transition',
  'registration_closed',
  'already_entered',
  'offer_expired',
  'invite_expired',
]);

export class TournamentRejectedError extends Error {
  constructor(
    readonly reason: TournamentRefusal,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'TournamentRejectedError';
  }
}

/** The HTTP exception a refusal answers with. */
export function httpErrorOf(error: TournamentRejectedError): Error {
  if (error.reason === 'capability') {
    // `RequiresGuard`'s shape, so a client renders a service-side refusal the same way.
    return new ForbiddenException({ message: error.message, ...error.details });
  }
  const body = { message: error.message, reason: error.reason, ...error.details };
  if (NOT_FOUND.has(error.reason)) return new NotFoundException(body);
  if (CONFLICT.has(error.reason)) return new ConflictException(body);
  return new UnprocessableEntityException(body);
}

/** Run a handler and turn a refusal into its HTTP answer. */
export async function translateTournamentError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof TournamentRejectedError) throw httpErrorOf(error);
    throw error;
  }
}
