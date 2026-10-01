/**
 * What an organizer broadcast refuses with, and the status each becomes (P88a).
 *
 * The `event-errors.ts` shape: the service throws one class, the controller
 * translates. The order the service asks in is the order a person can act on:
 *
 * | reason | status | meaning |
 * |---|---|---|
 * | `flag` | 403 `{ reason: 'flag' }` | `organizer_broadcasts` is off here |
 * | `bad_audience` | 400 | that audience is not one this subject answers |
 * | `not_found` | 404 | no such group or event, or one this module cannot address |
 * | `not_permitted` | 403 `{ reason: 'not_permitted' }` | the owner's rule says no |
 * | `invalid` | 422 `{ fieldErrors }` | the copy or the segment, field by field |
 * | `empty_audience` | 422 | nobody to send it to |
 * | `export_too_large` | 422 | more rows than one export carries |
 * | `throttled` | 429 `{ reason: 'throttled', scope, resetsAt }` | the window is full |
 */

import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

export type BroadcastRejection =
  | 'flag'
  | 'bad_audience'
  | 'not_found'
  | 'not_permitted'
  | 'invalid'
  | 'empty_audience'
  | 'export_too_large'
  | 'segments_full'
  | 'throttled';

/** One field's refusal — the structured shape a form maps onto its own row (P52). */
export interface BroadcastFieldError {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

export class BroadcastRejectedError extends Error {
  constructor(
    readonly reason: BroadcastRejection,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'BroadcastRejectedError';
  }
}

export const broadcastsOff = (): BroadcastRejectedError =>
  new BroadcastRejectedError('flag', 'Broadcasts are not available here.');

export const broadcastNotFound = (): BroadcastRejectedError =>
  new BroadcastRejectedError('not_found', 'There is nothing here to broadcast to.');

/** A broadcast id that names nothing this caller may read — one 404 for both. */
export const broadcastMissing = (): BroadcastRejectedError =>
  new BroadcastRejectedError('not_found', 'There is no such broadcast.');

export const broadcastNotPermitted = (): BroadcastRejectedError =>
  new BroadcastRejectedError('not_permitted', 'You may not send broadcasts here.');

export const badAudience = (subjectType: string, audience: string): BroadcastRejectedError =>
  new BroadcastRejectedError('bad_audience', `A ${subjectType} has no "${audience}" audience.`, {
    subjectType,
    audience,
  });

export const invalidBroadcast = (
  fieldErrors: readonly BroadcastFieldError[],
): BroadcastRejectedError =>
  new BroadcastRejectedError('invalid', 'The broadcast could not be sent as written.', {
    fieldErrors,
  });

export const emptyAudience = (): BroadcastRejectedError =>
  new BroadcastRejectedError('empty_audience', 'Nobody is in this audience yet.');

export const exportTooLarge = (max: number): BroadcastRejectedError =>
  new BroadcastRejectedError(
    'export_too_large',
    `This audience is larger than one export carries (${String(max)} people).`,
    { max },
  );

export const broadcastThrottled = (
  scope: 'subject' | 'sender',
  resetsAt: Date,
  limit: { max: number; windowHours: number },
): BroadcastRejectedError =>
  new BroadcastRejectedError(
    'throttled',
    scope === 'subject'
      ? `This audience has already had ${String(limit.max)} broadcasts in ${String(limit.windowHours)} hours.`
      : `You have already sent ${String(limit.max)} broadcasts in ${String(limit.windowHours)} hours.`,
    { scope, resetsAt: resetsAt.toISOString(), ...limit },
  );

/* P100e · saved segments. */

export const segmentsOff = (): BroadcastRejectedError =>
  new BroadcastRejectedError('flag', 'Saved segments are not available here.');

/** A segment id that names nothing this caller may read — one 404 for both. */
export const segmentMissing = (): BroadcastRejectedError =>
  new BroadcastRejectedError('not_found', 'There is no such segment.');

export const invalidSegment = (
  fieldErrors: readonly BroadcastFieldError[],
): BroadcastRejectedError =>
  new BroadcastRejectedError('invalid', 'The segment could not be saved as written.', {
    fieldErrors,
  });

export const segmentsFull = (max: number): BroadcastRejectedError =>
  new BroadcastRejectedError(
    'segments_full',
    `This already has ${String(max)} saved segments; delete one to save another.`,
    { max },
  );

/** Run a service call and turn its refusal into the right status. */
export async function translateBroadcastError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof BroadcastRejectedError)) throw error;
    const body = { message: error.message, ...error.details };
    switch (error.reason) {
      case 'flag': {
        throw new ForbiddenException({ ...body, reason: 'flag' });
      }
      case 'not_permitted': {
        throw new ForbiddenException({ ...body, reason: 'not_permitted' });
      }
      case 'not_found': {
        throw new NotFoundException(error.message);
      }
      case 'bad_audience': {
        throw new BadRequestException({ ...body, reason: 'bad_audience' });
      }
      case 'throttled': {
        throw new HttpException({ ...body, reason: 'throttled' }, HttpStatus.TOO_MANY_REQUESTS);
      }
      case 'invalid':
      case 'empty_audience':
      case 'export_too_large':
      case 'segments_full': {
        throw new UnprocessableEntityException({ ...body, reason: error.reason });
      }
    }
  }
}
