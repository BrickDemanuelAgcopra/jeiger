import 'server-only';

/**
 * How an ads refusal reaches a form (P93a; shared by the listing's and the
 * organization's ads actions since P101i). The module's `reason` if it gave
 * one, else the envelope code; its field errors, plus `parseOrRefuse`'s
 * `details.issues` (`{ path, message }`) and a module's `details.fieldErrors`
 * (`{ field, code, message }`). Here rather than in an actions file
 * because a `'use server'` module may export only its actions.
 */

import { detailFieldErrorsOf, type FieldError } from '@jeiger/contracts';

import { failure, type ActionFailure } from '@/actions/action-result';
import { ApiError } from '@/lib/server/api-client';

/** `parseOrRefuse`'s `details.issues` as field errors. */
export function adsIssuesOf(details: Readonly<Record<string, unknown>> | undefined): FieldError[] {
  const list = details?.['issues'];
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { path, message } = entry as Record<string, unknown>;
    return typeof path === 'string' && typeof message === 'string'
      ? [{ path, code: 'invalid', message }]
      : [];
  });
}

/** The failure for a refused call: the reason if the module gave one, else the envelope code. */
export function adsRefused(error: unknown): ActionFailure {
  if (!(error instanceof ApiError)) {
    return failure('That could not be saved. Please try again.', { code: 'unavailable' });
  }
  const reason = error.envelope.details?.['reason'];
  const code = typeof reason === 'string' ? reason : error.code;
  return failure(error.envelope.message, {
    code,
    fieldErrors: [
      ...error.fieldErrors,
      ...adsIssuesOf(error.envelope.details),
      // P101l · the audience service answers its rule problems as `{ field, code, message }`.
      ...detailFieldErrorsOf(error.envelope.details),
    ],
  });
}
