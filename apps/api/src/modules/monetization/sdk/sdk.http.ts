/**
 * The two things every SDK controller does with a request — hand the sent
 * fields to a contracts schema, and map a refusal to a status — and the engine
 * gateway's refusals as HTTP (TASK-107c; the brands' shape).
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { z } from 'zod';

import { SdkGatewayError, SdkRejectedError } from './sdk.types.js';

export async function run<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof SdkRejectedError)) throw error;
    const body = { message: error.message, reason: error.reason };
    switch (error.reason) {
      case 'not_found':
        throw new NotFoundException(body);
      case 'invalid':
      case 'reason_required':
        throw new BadRequestException({
          ...body,
          ...(error.fieldErrors.length > 0 ? { fieldErrors: error.fieldErrors } : {}),
        });
      case 'switched_off':
        throw new ForbiddenException({ message: error.message, reason: 'flag' });
      case 'payments_unavailable':
        throw new ServiceUnavailableException(body);
      default:
        throw new ConflictException(body);
    }
  }
}

/** A gateway refusal as the status ADR-172 §6 gives it. `switched_off` is `can()`'s `flag`. */
export function gatewayHttpException(error: SdkGatewayError): HttpException {
  const body = { message: error.message, reason: error.reason, ...error.details };
  switch (error.reason) {
    case 'invalid_credential':
      return new UnauthorizedException(body);
    case 'past_due':
      return new HttpException(body, HttpStatus.PAYMENT_REQUIRED);
    case 'rate_limited':
      return new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);
    case 'unmetered':
      return new ServiceUnavailableException(body);
    case 'switched_off':
      return new ForbiddenException({ ...body, reason: 'flag' });
    case 'licence_not_in_force':
    case 'licensee_not_active':
    case 'engine_not_licensed':
    case 'address_not_allowed':
      return new ForbiddenException(body);
  }
}

/**
 * The contracts schema over a body the pipe has already shaped. Only the
 * fields sent reach zod: a `class-transformer` instance carries an own
 * `undefined` for every optional field, which a `.strict()` schema refuses.
 */
export function parse<T extends z.ZodType>(schema: T, body: object, what: string): z.infer<T> {
  const sent = Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined),
  ) as Record<string, unknown>;
  const parsed = schema.safeParse(JSON.parse(JSON.stringify(sent)));
  if (!parsed.success) {
    throw new BadRequestException({
      message: `That is not ${what}.`,
      reason: 'invalid',
      fieldErrors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}
