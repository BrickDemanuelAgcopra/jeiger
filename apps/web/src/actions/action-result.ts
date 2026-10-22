/**
 * What every Server Action in this app returns.
 *
 * A discriminated union rather than a thrown error, because a thrown error in a
 * Server Action becomes a generic "an error occurred" in production — React
 * deliberately strips the message so a server stack cannot reach a browser. A
 * form that needs to say "that address is already registered" has to *return*
 * that, not throw it.
 *
 * ## `fieldErrors` is the API's own shape
 *
 * `FieldError` from `@jeiger/contracts` is what `apps/api` emits for a
 * validation failure and what `fieldErrorsFromZod` produces for one caught
 * here. One shape means a form binds an error to a control without knowing
 * which of the two rejected it — which is the whole point of the type existing.
 *
 * This module has **no `'use server'` directive and no imports from
 * `lib/server`**: it is types and one pure helper, imported by both the actions
 * and the Client Components that render their results. A `'use server'` file
 * may only export async functions, so the types could not live there.
 */

import { fieldErrorsFromZod, type FieldError } from '@jeiger/contracts';
import type { z } from 'zod';

export interface ActionSuccess<T> {
  readonly ok: true;
  readonly data: T;
}

export interface ActionFailure {
  readonly ok: false;
  /** Shown near the submit button. Already localised by the action. */
  readonly message: string;
  /** Attached to individual controls. Empty when the failure is not per-field. */
  readonly fieldErrors: readonly FieldError[];
  /**
   * The API's machine-readable code, when there was one.
   *
   * A form branches on this — `rate_limited` gets a different treatment from
   * `validation_failed` — and never on the message text, which is localised and
   * may be reworded at any time.
   */
  readonly code?: string;
  /**
   * Scalar facts a refusal carries that a form renders, such as a quota's
   * `resetsAt` (P72). Strings only: anything richer belongs in `fieldErrors`.
   */
  readonly details?: Readonly<Record<string, string>>;
}

export type ActionResult<T> = ActionSuccess<T> | ActionFailure;

export function success<T>(data: T): ActionSuccess<T> {
  return { ok: true, data };
}

export function failure(
  message: string,
  options: {
    readonly fieldErrors?: readonly FieldError[];
    readonly code?: string;
    readonly details?: Readonly<Record<string, string>>;
  } = {},
): ActionFailure {
  return {
    ok: false,
    message,
    fieldErrors: options.fieldErrors ?? [],
    ...(options.code === undefined ? {} : { code: options.code }),
    ...(options.details === undefined ? {} : { details: options.details }),
  };
}

/** A zod rejection as a failure, with the field paths preserved. */
export function fromZod(error: z.ZodError, message: string): ActionFailure {
  return failure(message, { fieldErrors: fieldErrorsFromZod(error), code: 'validation_failed' });
}

/**
 * A zod rejection as a failure, with zod's own messages replaced by one
 * sentence per box (TASK-130a).
 *
 * zod words a built-in check for a developer ("Too small: expected number to be
 * >=1"); `sentences` says it to the person, keyed by the path the form binds
 * with `errorFor`. A refinement (`custom`) already speaks a sentence the schema
 * wrote for people — "Sales must open before they close." — and keeps it, as
 * does an issue on a path the map does not name.
 */
export function fromZodWorded(
  error: z.ZodError,
  message: string,
  sentences: Readonly<Record<string, string>>,
): ActionFailure {
  const fieldErrors = fieldErrorsFromZod(error).map((fieldError) => {
    const sentence = sentences[fieldError.path];
    return fieldError.code === 'custom' || sentence === undefined
      ? fieldError
      : { path: fieldError.path, code: fieldError.code, message: sentence };
  });
  return failure(message, { fieldErrors, code: 'validation_failed' });
}

/** The initial state a `useActionState` form starts in. */
export const IDLE: ActionResult<never> | undefined = undefined;
