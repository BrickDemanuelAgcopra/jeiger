/**
 * Every refusal the services module raises, and the status a client can act on.
 * One error type with a closed `reason`, the `AdsRejectedError` shape.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ServicesRejectReason } from '@jeiger/contracts';

/** The contracts' closed list, which every surface's wording sweep reads (P93b). */
export type { ServicesRejectReason };

export class ServicesRejectedError extends Error {
  constructor(
    readonly reason: ServicesRejectReason,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'ServicesRejectedError';
  }
}

/** The HTTP answer for a refusal. Anything else propagates unchanged. */
export function mapServicesError(error: unknown): unknown {
  if (!(error instanceof ServicesRejectedError)) return error;
  const body = { message: error.message, reason: error.reason, ...error.details };
  switch (error.reason) {
    case 'not_found':
    case 'not_nearby':
      return new NotFoundException(body);
    case 'disabled':
    case 'category_not_eligible':
    case 'photo_not_owned':
    case 'not_accepting':
    case 'not_eligible':
    case 'appointments_off':
      return new ForbiddenException(body);
    case 'invalid':
    case 'invalid_answers':
    case 'nothing_to_send':
    case 'slot_refused':
      return new BadRequestException(body);
    case 'unconfigured':
    case 'no_timezone':
      return new ServiceUnavailableException(body);
    default:
      return new ConflictException(body);
  }
}

/** Run a handler and map its refusal. */
export async function answer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw mapServicesError(error);
  }
}
