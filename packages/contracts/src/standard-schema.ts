/**
 * Standard Schema — the one validation entry point.
 *
 * CLAUDE.md: schemas shared with web/mobile live here and "may be applied at
 * Nest boundaries via Standard Schema". That works because zod 4 implements
 * the `~standard` property (verified in the installed
 * `zod/v4/core/schemas.d.ts`), so a Nest pipe, a Next.js Server Action and a
 * React Hook Form resolver can all accept `StandardSchemaV1` and none of them
 * needs to import zod.
 *
 * The practical payoff: a validation failure produces `FieldError[]` in the
 * same shape no matter which of the three raised it.
 */

import type { StandardSchemaV1 } from '@standard-schema/spec';
import { z } from 'zod';
import type { FieldError } from './errors.js';

export type { StandardSchemaV1 };

/** The validated output type of any Standard Schema. */
export type InferOutput<TSchema extends StandardSchemaV1> = StandardSchemaV1.InferOutput<TSchema>;
/** The accepted input type of any Standard Schema. */
export type InferInput<TSchema extends StandardSchemaV1> = StandardSchemaV1.InferInput<TSchema>;

/**
 * Map Standard Schema issues onto the API's `FieldError[]`.
 *
 * `Issue.path` is `ReadonlyArray<PropertyKey | PathSegment>`; `toDotPath`
 * accepts exactly that union, so both plain keys and `{ key }` segments
 * flatten correctly.
 */
export function fieldErrorsFromIssues(issues: readonly StandardSchemaV1.Issue[]): FieldError[] {
  return issues.map((issue) => ({
    path: z.core.toDotPath(issue.path ?? []),
    // Standard Schema issues carry no machine code — only a message.
    code: 'invalid',
    message: issue.message,
  }));
}

/** Thrown by {@link assertStandard}; carries the structured errors, not just a string. */
export class StandardSchemaError extends Error {
  readonly fieldErrors: FieldError[];

  constructor(issues: readonly StandardSchemaV1.Issue[]) {
    super('Validation failed');
    this.name = 'StandardSchemaError';
    this.fieldErrors = fieldErrorsFromIssues(issues);
  }
}

/**
 * Validate `value` against any Standard Schema.
 *
 * `validate` may return synchronously or asynchronously depending on the
 * schema, so this is always awaited — treating a promise as a result is the
 * one way to silently accept invalid input.
 */
export async function parseStandard<TSchema extends StandardSchemaV1>(
  schema: TSchema,
  value: unknown,
): Promise<StandardSchemaV1.Result<InferOutput<TSchema>>> {
  return await schema['~standard'].validate(value);
}

/** Validate and return the output, throwing {@link StandardSchemaError} on failure. */
export async function assertStandard<TSchema extends StandardSchemaV1>(
  schema: TSchema,
  value: unknown,
): Promise<InferOutput<TSchema>> {
  const result = await parseStandard(schema, value);
  if (result.issues !== undefined) throw new StandardSchemaError(result.issues);
  return result.value;
}
