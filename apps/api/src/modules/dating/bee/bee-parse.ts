/**
 * A `@jeiger/contracts` schema applied at a Bee route, refusing with the
 * dating module's `{ field, code, message }` 400. Hand it a **plain object
 * built from the fields that were sent** — `class-transformer` gives a DTO an
 * own `undefined` for every optional field, which a `.strict()` parse refuses
 * (P88a).
 */

import { BadRequestException } from '@nestjs/common';
import type { z } from 'zod';

export function parseOrInvalid<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new BadRequestException({
    message: 'That is not well formed.',
    reason: 'invalid',
    fieldErrors: parsed.error.issues.map((issue) => ({
      field: issue.path.join('.'),
      code: issue.code,
      message: issue.message,
    })),
  });
}
