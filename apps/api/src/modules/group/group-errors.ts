/**
 * Two rejection families, one HTTP mapping.
 *
 * `GroupRejectedError` and `MembershipRejectedError` are thrown by the
 * services, which know nothing about HTTP — the split every module here makes.
 * Four controllers would otherwise each carry the same `switch`, and the one
 * that forgot a reason would answer 400 to something that is a 404.
 *
 * The mapping is by *reason*, and the three that are not 400 each say why:
 *
 * - **404** for `not_found`, and for `not_joinable` — a group somebody may not
 *   join is one they should not be able to distinguish from one that does not
 *   exist, and the join route is reachable by anybody authenticated.
 * - **409** for `slug_taken`, `already_member` and `illegal_transition`: each is
 *   a state conflict rather than a malformed request, and a client retrying the
 *   same body will get the same answer for ever.
 * - **403** for `banned` and `privacy_locked`: both are "you may not", and both
 *   are deliberately *named* rather than hidden. Somebody banned from a group
 *   is entitled to know that is why rather than being told the group is full,
 *   and an organizer refused a return to public needs to be told the change was
 *   permanent or they will file a bug.
 *
 * Everything else is a 400 with the service's own message, which is written for
 * the person who will read it.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';

import { DiscussionRejectedError } from './discussions/discussion.service.js';

import { GroupRejectedError } from './listing/group.service.js';
import { MembershipRejectedError } from './membership/group-membership.service.js';

const NOT_FOUND: ReadonlySet<string> = new Set(['not_found', 'not_joinable']);
const CONFLICT: ReadonlySet<string> = new Set([
  'slug_taken',
  'already_member',
  'illegal_transition',
]);
const FORBIDDEN: ReadonlySet<string> = new Set(['banned', 'privacy_locked', 'not_organizer']);

/** Run a service call and turn its rejection into the right status. */
export async function translateGroupError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof DiscussionRejectedError) throw discussionException(error);
    if (error instanceof GroupRejectedError || error instanceof MembershipRejectedError) {
      if (NOT_FOUND.has(error.reason)) throw new NotFoundException(error.message);
      if (CONFLICT.has(error.reason)) throw new ConflictException(error.message);
      if (FORBIDDEN.has(error.reason)) throw new ForbiddenException(error.message);

      /*
       * `AllExceptionsFilter` lifts everything beyond Nest's own keys into
       * `details`, so passing the service's `details` through is what puts the
       * limit, the missing questions or the offending URL in front of a client
       * that has to render a field error.
       */
      throw new BadRequestException({
        message: error.message,
        reason: error.reason,
        ...error.details,
      });
    }
    throw error;
  }
}

/**
 * P50's discussion refusals: 404 for anything about seeing, 403 for not being
 * allowed to take part, 409 for a post in the wrong state, 429 for the posting
 * limit (with `retryAfter`), 400 otherwise.
 */
function discussionException(error: DiscussionRejectedError): HttpException {
  const body = { message: error.message, reason: error.reason, ...error.details };
  switch (error.reason) {
    case 'not_found': {
      return new NotFoundException(error.message);
    }
    case 'not_member':
    case 'not_author':
    case 'disabled': {
      return new ForbiddenException(body);
    }
    case 'locked':
    case 'illegal_transition': {
      return new ConflictException(body);
    }
    case 'throttled': {
      return new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);
    }
    default: {
      return new BadRequestException(body);
    }
  }
}
