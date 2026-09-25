/**
 * What the Talk forum refuses with, and the status each becomes (P88b).
 *
 * The `broadcast-errors.ts` shape: the service throws one class, the
 * controllers translate.
 *
 * | reason | status | meaning |
 * |---|---|---|
 * | `flag` | 403 `{ reason: 'flag' }` | `talk_forum` is off here — a new thread or reply only |
 * | `not_found` | 404 | no such thread or reply, or one written by somebody you blocked or who blocked you |
 * | `invalid` | 422 `{ fieldErrors }` | the city, the category or the text, field by field |
 * | `quota` | 403 `{ reason: 'quota', resetsAt }` | the day's `forum.limits` allowance is spent |
 * | `not_author` | 403 `{ reason: 'not_author' }` | editing or deleting somebody else's post |
 * | `own_post` | 403 `{ reason: 'own_post' }` | reporting what you wrote |
 * | `locked` | 409 `{ reason: 'locked' }` | a moderator locked the thread |
 * | `gone` | 410 | the post was withdrawn or removed — there is nothing to change, answer or report |
 * | `throttled` | 429 `{ reason: 'throttled' }` | trust's `trust.report_rate_per_day` |
 * | `unavailable` | 503 | this process cannot file a report |
 *
 * `flag` is a 403 and not Q&A's 503, because the flag stops *new posts only*:
 * reading, editing and withdrawing your own, and reporting, all carry on, so
 * the refusal is about this act rather than the deployment — and a 5xx
 * arrives at a client with its message stripped (q680).
 */

import {
  ForbiddenException,
  GoneException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';

export type ForumRejection =
  | 'flag'
  | 'not_found'
  | 'invalid'
  | 'quota'
  | 'not_author'
  | 'own_post'
  | 'locked'
  | 'gone'
  | 'throttled'
  | 'unavailable';

/** One field's refusal — the structured shape a form maps onto its own row (P52). */
export interface ForumFieldError {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

export class ForumRejectedError extends Error {
  constructor(
    readonly reason: ForumRejection,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ForumRejectedError';
  }
}

export const forumOff = (): ForumRejectedError =>
  new ForumRejectedError('flag', 'The Talk forum is not taking new posts here.');

export const forumNotFound = (what: 'thread' | 'reply' = 'thread'): ForumRejectedError =>
  new ForumRejectedError('not_found', `There is no such ${what}.`);

export const invalidForumPost = (fieldErrors: readonly ForumFieldError[]): ForumRejectedError =>
  new ForumRejectedError('invalid', 'The post could not be saved as written.', { fieldErrors });

export const forumQuota = (kind: 'thread' | 'reply', max: number, resetsAt: Date) =>
  new ForumRejectedError(
    'quota',
    kind === 'thread'
      ? `You can start ${String(max)} threads a day.`
      : `You can post ${String(max)} replies a day.`,
    { max, resetsAt: resetsAt.toISOString() },
  );

/** Run a service call and turn its refusal into the right status. */
export async function translateForumError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ForumRejectedError)) throw error;
    const body = { message: error.message, ...error.details };
    switch (error.reason) {
      case 'not_found': {
        throw new NotFoundException(error.message);
      }
      case 'invalid': {
        throw new UnprocessableEntityException({ ...body, reason: 'invalid' });
      }
      case 'flag':
      case 'quota':
      case 'not_author':
      case 'own_post': {
        throw new ForbiddenException({ ...body, reason: error.reason });
      }
      case 'locked': {
        throw new HttpException({ ...body, reason: 'locked' }, HttpStatus.CONFLICT);
      }
      case 'gone': {
        throw new GoneException(error.message);
      }
      case 'throttled': {
        throw new HttpException({ ...body, reason: 'throttled' }, HttpStatus.TOO_MANY_REQUESTS);
      }
      case 'unavailable': {
        throw new ServiceUnavailableException(error.message);
      }
    }
  }
}
