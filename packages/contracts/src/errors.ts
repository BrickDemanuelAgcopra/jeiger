/**
 * The single error shape every JEIGER API returns.
 *
 * PDD §8.3 requires that validation failures come back as *structured field
 * errors* so the cost-share apportionment form can highlight the offending
 * participant row. Rather than have one envelope for validation and another for
 * everything else, there is one envelope and `fieldErrors` is empty when the
 * failure is not per-field.
 */

import { z } from 'zod';

/**
 * Machine-readable error codes.
 *
 * Clients branch on `code`; `message` is for humans and may be localised or
 * reworded at any time, so nothing may depend on its text.
 */
export const ERROR_CODES = [
  'validation_failed',
  'unauthenticated',
  'forbidden',
  'not_found',
  'conflict',
  /*
   * 410. Distinct from `conflict` because the remedy is different and a client
   * needs to tell them apart: a conflict is something to try differently, while
   * `gone` is a credential or a window that will never work again — an expired
   * invitation, pay link, gift code or survey link. Added at P85d, which found
   * that `CODE_BY_STATUS` had no 410 entry at all, so five flows had been
   * answering a 410 with `internal_error` since P19.
   */
  'gone',
  'rate_limited',
  'payment_required',
  'idempotency_conflict',
  'internal_error',
  'service_unavailable',
] as const;

export const ErrorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

/**
 * One field-level failure.
 *
 * `path` is the dotted path into the request body (`participants.2.share_pct`),
 * which is what a form library needs to attach the message to a control.
 */
export const FieldErrorSchema = z
  .object({
    path: z.string(),
    code: z.string(),
    message: z.string(),
  })
  .strict();
export type FieldError = z.infer<typeof FieldErrorSchema>;

export const ErrorEnvelopeSchema = z
  .object({
    code: ErrorCodeSchema,
    message: z.string(),
    fieldErrors: z.array(FieldErrorSchema).default([]),
    /**
     * Machine-readable specifics, when the `code` is not specific enough.
     *
     * `code` says what *kind* of failure this is and is the field a client
     * branches on first; `details` carries the one or two values a particular
     * refusal needs to be actionable — `reason` for a PDD §6 deny
     * (`flag | geo | mode | plan | role | quota`), `retryAfterSeconds` for a
     * throttled one-time code, `blockedReason` for a mode whose precondition is
     * missing. Without it, a service that carefully raises
     * `{ message, reason: 'mode' }` has the reason silently dropped on the way
     * out, and every 403 looks the same to the client.
     *
     * Deliberately open-shaped and deliberately **4xx only**: a 5xx never
     * carries one, because the specifics of a fault of ours are reconnaissance.
     * The values that may appear are documented per endpoint in the OpenAPI
     * document, not enumerated here — a closed union would have to be extended
     * by every module that adds a refusal.
     */
    details: z.record(z.string(), z.unknown()).optional(),
    /** Correlates the response with the request's log line and trace (PDD §17). */
    requestId: z.string().optional(),
  })
  .strict();
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

/**
 * Flatten a `ZodError` into `fieldErrors`.
 *
 * Used by the API's exception filter and by Server Actions, so a schema
 * rejection produces the same payload wherever it is caught.
 *
 * Segments are joined with `.` throughout, including array indices —
 * `participants.1.share_pct`, never `participants[1].share_pct`. Zod's own
 * `toDotPath` uses bracket notation for indices, but `apps/api` validates most
 * request bodies with `class-validator`, whose nested errors carry the index as
 * a plain property name. Emitting one shape from both is what lets a form bind
 * an error to a control without knowing which validator rejected it — which is
 * the whole point of there being a single `FieldError` type.
 */
export function fieldErrorsFromZod(error: z.ZodError): FieldError[] {
  return error.issues.map((issue) => ({
    path: issue.path.map((segment) => String(segment)).join('.'),
    code: issue.code,
    message: issue.message,
  }));
}

/** Build the envelope for a schema rejection. */
export function validationError(error: z.ZodError, message = 'Validation failed'): ErrorEnvelope {
  return {
    code: 'validation_failed',
    message,
    fieldErrors: fieldErrorsFromZod(error),
  };
}
