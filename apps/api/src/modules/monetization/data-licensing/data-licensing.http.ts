/**
 * The two things every data licensing controller does with a request: hand
 * the sent fields to a contracts schema, and map a refusal to a status
 * (TASK-106d).
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { z } from 'zod';

import { DataLicensingRejectedError } from './data-licensing.types.js';

export async function run<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof DataLicensingRejectedError)) throw error;
    const body = { message: error.message, reason: error.reason };
    switch (error.reason) {
      case 'not_found':
        throw new NotFoundException(body);
      case 'invalid':
        throw new BadRequestException(body);
      case 'switched_off':
        throw new ForbiddenException({ message: error.message, reason: 'flag' });
      case 'not_configured':
      case 'source_unavailable':
      case 'payments_unavailable':
        throw new ServiceUnavailableException(body);
      default:
        throw new ConflictException(body);
    }
  }
}

/**
 * The contracts schema over a body the pipe has already shaped. Only the
 * fields sent reach zod: a `class-transformer` instance carries an own
 * `undefined` for every optional field, which a `.strict()` schema refuses.
 */
export function parse<T extends z.ZodType>(schema: T, body: object): z.infer<T> {
  const sent = Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined),
  ) as Record<string, unknown>;
  const parsed = schema.safeParse(JSON.parse(JSON.stringify(sent)));
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'That is not something data licensing accepts.',
      fieldErrors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}
