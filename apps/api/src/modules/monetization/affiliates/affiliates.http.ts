/**
 * The two things every affiliate controller does with a request: hand the sent
 * fields to a contracts schema, and map a refusal to a status (TASK-106c).
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { z } from 'zod';

import { AffiliateRejectedError } from './affiliates.types.js';

export async function run<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof AffiliateRejectedError)) throw error;
    switch (error.reason) {
      case 'not_found':
      case 'unknown_code':
        throw new NotFoundException({ message: error.message, reason: error.reason });
      case 'invalid':
      case 'unknown_target':
        throw new BadRequestException({ message: error.message, reason: error.reason });
      case 'switched_off':
        throw new ForbiddenException({ message: error.message, reason: 'flag' });
      default:
        throw new ConflictException({ message: error.message, reason: error.reason });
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
      message: 'That is not something the affiliate program accepts.',
      fieldErrors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}
