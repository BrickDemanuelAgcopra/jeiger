/**
 * Every refusal the AI receptionist's dashboard routes raise (P99a · `AIP-1`),
 * with a closed `reason` — the `RestaurantRejectedError` shape. The voice
 * webhooks never raise one of these to a caller: a refusal there is spoken.
 *
 * `not_found` covers another business's call as well as a missing one.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { z } from 'zod';

export type ReceptionistRejectReason =
  | 'not_found'
  | 'invalid'
  | 'not_eligible'
  | 'number_exists'
  | 'no_number'
  | 'no_country'
  | 'telephony_unavailable'
  | 'caller_unknown';

export class ReceptionistRejectedError extends Error {
  constructor(
    readonly reason: ReceptionistRejectReason,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'ReceptionistRejectedError';
  }
}

export function mapReceptionistError(error: unknown): unknown {
  if (!(error instanceof ReceptionistRejectedError)) return error;
  const body = { message: error.message, reason: error.reason, ...error.details };
  switch (error.reason) {
    case 'not_found':
      return new NotFoundException(body);
    case 'invalid':
      return new BadRequestException(body);
    case 'not_eligible':
      return new ForbiddenException(body);
    case 'telephony_unavailable':
      return new ServiceUnavailableException(body);
    case 'number_exists':
    case 'no_number':
    case 'no_country':
    case 'caller_unknown':
      return new ConflictException(body);
  }
}

/** Run a handler and map its refusal. */
export async function answer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw mapReceptionistError(error);
  }
}

/** Parse a body with its contracts schema; the first issue becomes a field error. */
export function parse<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new ReceptionistRejectedError('invalid', issue?.message ?? 'Invalid request.', {
    field: issue === undefined ? null : issue.path.map(String).join('.'),
  });
}
