/**
 * Every refusal the Restaurant Suite raises, and the status a client can act
 * on (P81 · `RST-1`). One error type with a closed `reason` — the
 * `ServicesRejectedError` shape. P44's venue bookings keep their own
 * (`VenueBookingRejectedError`).
 *
 * `not_found` covers another business's row as well as a missing one: which
 * bookings a venue holds is nobody else's business.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { z } from 'zod';

export type RestaurantRejectReason =
  | 'not_found'
  | 'disabled'
  | 'invalid'
  | 'not_accepting'
  | 'not_eligible'
  /*
   * TASK-268: an add-on act that reaches guests, on a listing still waiting
   * for review (`pending`). 409: it is a state that passes, not a plan.
   */
  | 'not_live'
  | 'own_business'
  | 'unconfigured'
  | 'no_timezone'
  | 'slot_refused'
  | 'hold_expired'
  | 'too_many_holds'
  | 'too_many_reservations'
  | 'card_required'
  | 'unknown_card'
  | 'invalid_transition'
  | 'not_modifiable'
  | 'too_early'
  | 'waitlist_closed'
  | 'waitlist_full'
  | 'already_waiting'
  | 'nobody_waiting'
  | 'link_inactive'
  /*
   * P97a's floor (`RST-2`): a table, section or floor plan that is not this
   * business's is `not_found`; one that cannot take the act right now — seated,
   * set aside, too small — is 409 with the contracts' refusal and the tables it
   * names, so a console can outline them.
   */
  | 'table_refused'
  | 'table_in_use'
  | 'floor_limit'
  | 'duplicate_name'
  | 'not_assignable'
  /*
   * P85d's survey link, in the order ADR-054 fixed and P46 wrote down: a token
   * that is not ours (or is somebody else's) is the same 404 as none, a spent
   * one is 409 and an expired one is 410. Reading never spends — only
   * answering does — so a guest who follows their link twice sees the survey
   * both times and is refused only on the second *answer*.
   */
  | 'survey_answered'
  | 'survey_expired'
  /*
   * P97b's texting (`RST-2`): a subject that gave no number, or closed longer
   * ago than `guest_manager.texting.windowHours`, is 409; a business past its
   * daily cap is 429, which a console shows as "try again tomorrow".
   */
  | 'no_phone'
  | 'text_window_closed'
  | 'text_limit'
  /*
   * P98a's menus and ordering (`RST-3`): a business past a menu limit or a
   * provider this platform has not switched on is 409; Menu Vision that cannot
   * run here is 503 and a photograph it could not read into a menu is 422; a
   * callback whose signature does not verify is 403 (nothing is echoed).
   */
  | 'menu_limit'
  | 'provider_unavailable'
  | 'duplicate_link'
  | 'import_closed'
  | 'vision_unavailable'
  | 'vision_unreadable'
  | 'callback_refused'
  /*
   * TASK-106i's reconciliation (q882): a provider no live integration partner
   * is, and a statement reference already recorded, are both 409.
   */
  | 'no_ordering_partner'
  | 'duplicate_statement';

export class RestaurantRejectedError extends Error {
  constructor(
    readonly reason: RestaurantRejectReason,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'RestaurantRejectedError';
  }
}

/** The HTTP answer for a refusal. Anything else propagates unchanged. */
export function mapRestaurantError(error: unknown): unknown {
  if (!(error instanceof RestaurantRejectedError)) return error;
  const body = { message: error.message, reason: error.reason, ...error.details };
  switch (error.reason) {
    case 'not_found':
    case 'link_inactive':
      return new NotFoundException(body);
    case 'disabled':
    case 'not_accepting':
    case 'not_eligible':
    case 'own_business':
    case 'waitlist_closed':
      return new ForbiddenException(body);
    case 'invalid':
    case 'slot_refused':
    case 'card_required':
    case 'unknown_card':
      return new BadRequestException(body);
    case 'unconfigured':
    case 'no_timezone':
    case 'vision_unavailable':
      return new ServiceUnavailableException(body);
    case 'vision_unreadable':
      return new UnprocessableEntityException(body);
    case 'callback_refused':
      return new ForbiddenException({ message: error.message, reason: error.reason });
    case 'survey_expired':
      return new GoneException(body);
    case 'text_limit':
      return new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);
    default:
      return new ConflictException(body);
  }
}

/** Run a handler and map its refusal. */
export async function answer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw mapRestaurantError(error);
  }
}

/** Parse a body with its contracts schema; the first issue becomes a field error. */
export function parse<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new RestaurantRejectedError('invalid', issue?.message ?? 'Invalid request.', {
    field: issue === undefined ? null : issue.path.map(String).join('.'),
  });
}
