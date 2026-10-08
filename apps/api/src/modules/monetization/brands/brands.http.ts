/**
 * The two things every brand controller does with a request: hand the sent
 * fields to a contracts schema, and map a refusal to a status (TASK-107a, the
 * affiliates' shape).
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { z } from 'zod';

import {
  BrandPayoutNotFoundError,
  BrandPayoutNotRetryableError,
} from '../../commerce/brand-rev-share/brand-rev-share.port.js';
import { BrandRejectedError } from './brands.types.js';

export async function run<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (caught) {
    const error = asBrandRejection(caught);
    if (!(error instanceof BrandRejectedError)) throw error;
    switch (error.reason) {
      case 'not_found':
        throw new NotFoundException({ message: error.message, reason: error.reason });
      case 'invalid':
      case 'reason_required':
      case 'not_operator_setting':
        throw new BadRequestException({
          message: error.message,
          reason: error.reason,
          ...(error.fieldErrors.length > 0 ? { fieldErrors: error.fieldErrors } : {}),
        });
      case 'switched_off':
        throw new ForbiddenException({ message: error.message, reason: 'flag' });
      default:
        throw new ConflictException({ message: error.message, reason: error.reason });
    }
  }
}

/** TASK-107i · the payout port's two refusals, in the brands' vocabulary. */
function asBrandRejection(error: unknown): unknown {
  if (error instanceof BrandPayoutNotFoundError) {
    return new BrandRejectedError('not_found', error.message);
  }
  if (error instanceof BrandPayoutNotRetryableError) {
    return new BrandRejectedError('not_retryable', error.message);
  }
  return error;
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
      message: 'That is not something the brand manager accepts.',
      reason: 'invalid',
      fieldErrors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}
