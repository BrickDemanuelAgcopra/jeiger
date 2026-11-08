/**
 * An error as one line of copy.
 *
 * Every screen needs this and it must not differ between them, because the
 * distinction it encodes is the one `http.ts` draws:
 *
 * - An **`ApiError`** carries the server's own words — "that email is already
 *   registered", "verify your email first", "try again in 4 minutes". A client
 *   that substituted "Invalid credentials" would collapse three different
 *   problems with three different next steps into one dead end.
 * - A **`NetworkError`** has nothing specific to say, and its message is
 *   deliberately generic rather than the underlying text: on Android that text
 *   names internal hostnames.
 * - Anything else is a bug in this app, and says so without a stack trace.
 */

import { detailFieldErrorsOf } from '@jeiger/contracts';

import { ApiError, NetworkError } from './client';

export function describeError(caught: unknown): string {
  if (caught instanceof ApiError) return caught.message;
  if (caught instanceof NetworkError) return caught.message;
  return 'Something went wrong. Try again.';
}

/**
 * A field-level message from a 422, by field path.
 *
 * The API answers a validation failure with `fieldErrors`, each carrying the
 * dotted path into the request body — which is exactly what a form needs to
 * attach a message to a control rather than showing one banner for six
 * problems.
 */
export function fieldErrorsOf(caught: unknown): Readonly<Record<string, string>> {
  if (!(caught instanceof ApiError)) return {};

  const errors: Record<string, string> = {};
  // A module's own refusal keeps its field errors under `details` (the
  // exception filter's rule, `detailFieldErrorsOf`); the envelope's own list
  // wins where both name a box. TASK-228: the participant row's 400 put
  // "not well formed" on screen with no box marked, because only the
  // envelope's list was read.
  for (const issue of detailFieldErrorsOf(caught.envelope.details))
    errors[issue.path] = issue.message;
  for (const issue of caught.fieldErrors) errors[issue.path] = issue.message;
  return errors;
}
