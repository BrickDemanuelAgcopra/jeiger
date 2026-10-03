/**
 * What calls refuse with, and the status each becomes (TASK-104a · `SOC-3`).
 *
 * The forum's shape: the service throws one class, the controllers translate.
 *
 * | reason | status | meaning |
 * |---|---|---|
 * | `flag` | 403 `{ reason: 'flag' }` | `calls` is off for this caller **here** — the geo deny |
 * | `not_found` | 404 | no such call or conversation, or one you are not a party to |
 * | `not_callable` | 403 `{ reason: 'not_callable' }` | not a two-person thread of a callable kind |
 * | `blocked` | 403 `{ reason: 'blocked' }` | a block stands between the two people |
 * | `restricted` | 403 `{ reason: 'restricted' }` | Trust & Safety restricted this account's messaging |
 * | `locked` | 403 `{ reason: 'locked' }` | the conversation's owner (a match) does not let this person write yet |
 * | `no_reply` | 403 `{ reason: 'no_reply' }` | `calls.require_reply`: the other person has not written yet |
 * | `video_off` | 403 `{ reason: 'video_off' }` | `calls.limits.video` is false here |
 * | `quota` | 403 `{ reason: 'quota', resetsAt }` | `calls.limits.perDay` is spent |
 * | `busy` | 409 `{ reason: 'busy' }` | the caller is already in a call |
 * | `wrong_party` | 403 `{ reason: 'wrong_party' }` | only the callee answers or declines |
 * | `call_ended` | 409 `{ reason: 'call_ended', call }` | the call has ended (perhaps just now, by its timer) |
 * | `not_ringing`, `not_active` | 409 `{ reason, call }` | the act does not fit the call's state |
 * | `invalid` | 422 `{ fieldErrors }` | a report's reason or note, as trust refused it |
 * | `throttled` | 429 `{ reason: 'throttled' }` | trust's `trust.report_rate_per_day` |
 * | `rtc_unavailable` | 503 | no relay provider is chosen, configured or answering |
 * | `unavailable` | 503 | this process cannot file a report |
 *
 * `flag` is a 403 rather than a 503 because it is about this person in this
 * country, not about the deployment; a 5xx also arrives at a client with its
 * message stripped (q680). The 409s carry the call as it now stands, so a
 * client that lost a race redraws from the answer instead of re-reading.
 */

import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';

export type CallRejection =
  | 'flag'
  | 'not_found'
  | 'not_callable'
  | 'blocked'
  | 'restricted'
  | 'locked'
  | 'no_reply'
  | 'video_off'
  | 'quota'
  | 'busy'
  | 'wrong_party'
  | 'call_ended'
  | 'not_ringing'
  | 'not_active'
  | 'invalid'
  | 'throttled'
  | 'rtc_unavailable'
  | 'unavailable';

export class CallRejectedError extends Error {
  constructor(
    readonly reason: CallRejection,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CallRejectedError';
  }
}

export const callsOff = (): CallRejectedError =>
  new CallRejectedError('flag', 'Calls are not available where you are.');

export const callNotFound = (): CallRejectedError =>
  new CallRejectedError('not_found', 'There is no such call.');

export async function translateCallError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof CallRejectedError)) throw error;
    const body = { message: error.message, ...error.details, reason: error.reason };
    switch (error.reason) {
      case 'not_found': {
        throw new NotFoundException(error.message);
      }
      case 'flag':
      case 'not_callable':
      case 'blocked':
      case 'restricted':
      case 'locked':
      case 'no_reply':
      case 'video_off':
      case 'quota':
      case 'wrong_party': {
        throw new ForbiddenException(body);
      }
      case 'busy':
      case 'call_ended':
      case 'not_ringing':
      case 'not_active': {
        throw new HttpException(body, HttpStatus.CONFLICT);
      }
      case 'invalid': {
        throw new UnprocessableEntityException(body);
      }
      case 'throttled': {
        throw new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);
      }
      case 'rtc_unavailable':
      case 'unavailable': {
        throw new ServiceUnavailableException(error.message);
      }
    }
  }
}
