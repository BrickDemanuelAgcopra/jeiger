/** Refusals of the webhook routes (P91c · `INT-1`), and their HTTP shapes. */

import {
  ConflictException,
  ForbiddenException,
  type HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { WebhookRejectReason } from '@jeiger/contracts';

/**
 * 404 `not_found` (no such endpoint or delivery for this owner) · 422 `invalid`
 * (`fieldErrors` names each refused field) · 409 `limit_reached`
 * (`webhooks.max_endpoints_per_owner`) · 409 `wrong_state` (a redelivery of a
 * delivery still pending) · 403 `flag` (`outbound_webhooks` is off). One list
 * in contracts, so a surface's wording sweeps what the API can say (P93c).
 */
export type WebhookRejection = WebhookRejectReason;

export interface WebhookFieldError {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

export class WebhookRejectedError extends Error {
  constructor(
    readonly reason: WebhookRejection,
    message: string,
    readonly fieldErrors: readonly WebhookFieldError[] = [],
  ) {
    super(message);
    this.name = 'WebhookRejectedError';
  }
}

export function invalidWebhook(field: string, code: string, message: string): WebhookRejectedError {
  return new WebhookRejectedError('invalid', 'The webhook could not be saved as written.', [
    { field, code, message },
  ]);
}

function toHttp(error: WebhookRejectedError): HttpException {
  const body = {
    message: error.message,
    reason: error.reason,
    ...(error.fieldErrors.length === 0 ? {} : { fieldErrors: error.fieldErrors }),
  };
  switch (error.reason) {
    case 'not_found': {
      return new NotFoundException(body);
    }
    case 'invalid': {
      return new UnprocessableEntityException(body);
    }
    case 'flag': {
      return new ForbiddenException(body);
    }
    case 'limit_reached':
    case 'wrong_state': {
      return new ConflictException(body);
    }
  }
}

export async function translateWebhookError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof WebhookRejectedError) throw toHttp(error);
    throw error;
  }
}
