import 'server-only';

/**
 * Turning an `ApiError` into an `ActionFailure` every form can render.
 *
 * ## Why it is here rather than in an actions file
 *
 * A `'use server'` module may export **only async functions** — Next enforces
 * it at build time, because every export becomes a callable server endpoint. A
 * shared synchronous helper living in one of them fails the build with
 * "Server Actions must be async functions", which is exactly what happened the
 * first time this was written into `listing.actions.ts`.
 *
 * So the one piece of logic every action shares lives in `lib/server/`, behind
 * `server-only` — which it has to be anyway, because `ApiError` carries the
 * API's envelope and nothing on the client should be constructing one.
 *
 * ## The API's own message, not a generic one
 *
 * `ErrorEnvelope` is a shared contract, so a 422 arrives with `fieldErrors`
 * that land on the right inputs and a 403 arrives with a `code` a form can
 * branch on. The fallback sentence is for a transport failure, where there is
 * no envelope and the Node error text would name internal hostnames.
 */

import { failure, type ActionResult } from '@/actions/action-result';
import { ApiError } from '@/lib/server/api-client';

export function apiFailure(error: unknown): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure('That change could not be saved. Please try again.');
}
