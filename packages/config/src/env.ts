/**
 * Fail-fast validation of the environment against a schema from
 * `env.schema.ts`.
 *
 * "Fail fast" means the process must die at boot, not on the first request
 * that happens to need a missing key — a container that starts healthy without
 * its Stripe webhook secret is worse than one that never starts. So the error
 * lists *every* problem at once and names the keys, because a deployment loop
 * that reveals one missing variable per restart is how an outage gets long.
 *
 * Secret values are never included in the message: a validation error is the
 * one moment an env var is most likely to end up in a log aggregator.
 */

import { z } from 'zod';

export class EnvValidationError extends Error {
  override readonly name = 'EnvValidationError';

  /** Keys the schema requires that the environment does not set at all. */
  readonly missing: readonly string[];

  /** Keys that are set but do not satisfy the schema. */
  readonly invalid: readonly string[];

  constructor(missing: readonly string[], invalid: readonly string[], detail: string) {
    const parts = [
      missing.length > 0 ? `missing: ${missing.join(', ')}` : '',
      invalid.length > 0 ? `invalid: ${invalid.join(', ')}` : '',
    ].filter(Boolean);
    super(`Environment validation failed — ${parts.join('; ')}\n${detail}`);
    this.missing = missing;
    this.invalid = invalid;
  }
}

/** `process.env` is the archetype, but a Nest ConfigModule hands us a plain object. */
export type EnvSource = Record<string, string | undefined>;

const pathOf = (issue: z.core.$ZodIssue): string =>
  issue.path.map((segment) => String(segment)).join('.');

/**
 * Validate `source` against `schema`, or throw an {@link EnvValidationError}
 * naming every key that is missing or wrong.
 *
 * @throws {EnvValidationError}
 */
export function parseEnv<Schema extends z.ZodType>(
  schema: Schema,
  source: EnvSource = process.env,
): z.infer<Schema> {
  const result = schema.safeParse(source);
  if (result.success) return result.data;

  const missing = new Set<string>();
  const invalid = new Set<string>();

  for (const issue of result.error.issues) {
    const key = pathOf(issue);
    // zod reports an absent key as an invalid_type whose input is undefined;
    // anything else means the key is present but unusable.
    if (issue.code === 'invalid_type' && source[key] === undefined) {
      missing.add(key);
    } else {
      invalid.add(key);
    }
  }

  throw new EnvValidationError(
    [...missing].toSorted(),
    [...invalid].toSorted(),
    z.prettifyError(result.error),
  );
}

/**
 * A `validate` function for `@nestjs/config`'s ConfigModule.
 *
 * ConfigModule calls it with the merged configuration and uses whatever it
 * returns, so the parsed (coerced, typed) object becomes what `ConfigService`
 * serves — ports are numbers, CSV lists are arrays, and nothing downstream
 * re-parses a string.
 */
export function createEnvValidator<Schema extends z.ZodType>(schema: Schema) {
  return (config: EnvSource): z.infer<Schema> => parseEnv(schema, config);
}
