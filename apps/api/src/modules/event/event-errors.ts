/**
 * The event module's refusals, and the one place they become HTTP.
 *
 * One error class for the whole aggregate rather than one per service, because
 * the services are slices of one aggregate and a caller of `POST /events` gets
 * refusals from three of them in one request. The mapping is by reason:
 *
 * - **404** `not_found` — including an event the caller may not see, which must
 *   not be distinguishable from one that does not exist.
 * - **409** `illegal_transition`, `duplicate_participant`, `draft_converted` —
 *   state conflicts a retry of the same body cannot fix.
 * - **403** `capability` — the PDD §6 pipeline refused a secondary capability
 *   (online, hybrid, paid) or the monthly quota. The body carries
 *   `reason`/`upgradePath`/`resetsAt` in exactly the shape `RequiresGuard`
 *   gives, so a client renders one upgrade prompt for both.
 * - **403** `not_permitted` — a group permission the caller lacks, named.
 * - **403** `invitee_not_eligible` — P61: `date_event.require_match` refused a
 *   Date Event invitee; `refusal` says why (`DATE_EVENT_INVITEE_REFUSALS`).
 *   TASK-170: also an account an organizer may not add (not live, a host, or
 *   blocked either way) — with no `refusal`, so it says nothing about why.
 * - **429** `throttled` — the per-organizer invite ceiling, with `retryAfter`.
 * - **409** `integration_unavailable`, `integration_required` — P49: the Zoom or
 *   Google Calendar connection an action needs is not configured or not made.
 * - **502** `provider_failed` — P49: the provider refused or failed the call.
 * - **503** `ai_unavailable` — P84a: AI is switched off, no prompt is
 *   registered, the model was refused, too slow, or answered something the
 *   parser would not take. One reason for all of them, because none is
 *   anything the organizer could do differently — and it **throws** rather
 *   than answering an empty draft, which is what hands the `event.ai_generate`
 *   allowance back (`EntitlementInterceptor` releases on a throw and only on
 *   a throw).
 * - **501** `not_implemented` — a seam with no binding yet.
 * - **400** everything else, with the service's `details` for field errors.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';

import { EventDraftRejectedError } from './drafts/event-draft.service.js';

export type EventRejection =
  | 'not_found'
  | 'invalid'
  | 'illegal_transition'
  | 'incomplete'
  | 'capability'
  | 'not_permitted'
  | 'too_many'
  | 'duplicate_participant'
  | 'throttled'
  | 'draft_converted'
  | 'group_unavailable'
  | 'not_cancellable'
  | 'not_implemented'
  // P49: a Zoom or Google Calendar connection is not configured, not made, or refused.
  | 'integration_unavailable'
  | 'integration_required'
  // P49: the provider failed a call JEIGER made for the caller.
  | 'provider_failed'
  // P61: `date_event.require_match` refused a Date Event invitee.
  | 'invitee_not_eligible'
  // P84a: the model could not be asked, or would not answer usefully.
  | 'ai_unavailable';

export class EventRejectedError extends Error {
  constructor(
    readonly reason: EventRejection,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'EventRejectedError';
  }
}

const CONFLICT: ReadonlySet<EventRejection> = new Set([
  'illegal_transition',
  'duplicate_participant',
  'draft_converted',
  'integration_unavailable',
  'integration_required',
]);

/** Run a service call and turn its rejection into the right status. */
export async function translateEventError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof EventDraftRejectedError) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      throw new BadRequestException({ message: error.message, reason: error.reason });
    }
    if (!(error instanceof EventRejectedError)) throw error;

    const body = { message: error.message, ...error.details };
    switch (error.reason) {
      case 'not_found': {
        throw new NotFoundException(error.message);
      }
      case 'capability': {
        // `details.reason` is the pipeline's deny reason, as `RequiresGuard` gives it.
        throw new ForbiddenException(body);
      }
      case 'not_permitted': {
        throw new ForbiddenException({ ...body, reason: 'not_permitted' });
      }
      case 'invitee_not_eligible': {
        throw new ForbiddenException({ ...body, reason: 'invitee_not_eligible' });
      }
      case 'throttled': {
        throw new HttpException({ ...body, reason: 'throttled' }, HttpStatus.TOO_MANY_REQUESTS);
      }
      case 'provider_failed': {
        throw new HttpException({ ...body, reason: 'provider_failed' }, HttpStatus.BAD_GATEWAY);
      }
      case 'ai_unavailable': {
        throw new HttpException(
          { ...body, reason: 'ai_unavailable' },
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      case 'not_implemented': {
        throw new HttpException({ ...body, reason: 'not_implemented' }, HttpStatus.NOT_IMPLEMENTED);
      }
      default: {
        if (CONFLICT.has(error.reason)) {
          throw new ConflictException({ ...body, reason: error.reason });
        }
        throw new BadRequestException({ ...body, reason: error.reason });
      }
    }
  }
}
