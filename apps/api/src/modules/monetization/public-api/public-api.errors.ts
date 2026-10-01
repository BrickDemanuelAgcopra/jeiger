/**
 * The public API's refusals, and their HTTP answers.
 *
 * A service throws `PublicApiRejectedError` with a reason; `translatePublicApiError`
 * turns it into the status a client can act on, with the reason under
 * `details.reason` (the filter keeps every key but `message`). The developer
 * portal and the admin console share it, so one refusal reads the same on both.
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
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ApiOwnerType, DenyReason, PublicApiRejectReason } from '@jeiger/contracts';

import { ApiBillingRejectedError } from '../../commerce/api-billing/api-billing.port.js';

/**
 * The refusals, one list in contracts (`PUBLIC_API_REJECT_REASONS`, P93c) so
 * the portal's wording sweeps what this module can say. Statuses:
 * 404 `not_found` · 422 `invalid` (`details.fieldErrors`) · 400 `bad_cursor` ·
 * 401 `invalid_credential` · 402 `past_due` · 403 `access_denied`
 * (`details.denied` is `can()`'s step), `scope`, `suspended`,
 * `address_not_allowed`, `version_retired`, `billing_member_not_allowed` ·
 * 409 `slug_taken`, `plan_unavailable`, `version_unsupported`
 * (`details.supported`), `limit_reached`, `wrong_state`, `not_payable` ·
 * 429 `rate_limited` · 503 `unmetered`.
 */
export type PublicApiRejection = PublicApiRejectReason;

export class PublicApiRejectedError extends Error {
  constructor(
    readonly reason: PublicApiRejection,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'PublicApiRejectedError';
  }
}

/** P100h · worded for the owner: a network's access is its founder's plan, and only while it is approved. */
export function accessDenied(
  ownerType: ApiOwnerType,
  denied: DenyReason,
  upgradePath?: string,
): PublicApiRejectedError {
  return new PublicApiRejectedError(
    'access_denied',
    ownerType === 'business'
      ? 'This business’s plan does not include API access.'
      : 'This network is not approved, or its founder’s plan does not include API access.',
    { denied, ...(upgradePath === undefined ? {} : { upgradePath }) },
  );
}

export function toHttpException(error: PublicApiRejectedError): HttpException {
  const body = { message: error.message, reason: error.reason, ...error.details };
  switch (error.reason) {
    case 'not_found': {
      return new NotFoundException(body);
    }
    case 'invalid': {
      return new UnprocessableEntityException(body);
    }
    case 'bad_cursor': {
      return new BadRequestException(body);
    }
    case 'invalid_credential': {
      return new UnauthorizedException(body);
    }
    case 'past_due': {
      return new HttpException(body, HttpStatus.PAYMENT_REQUIRED);
    }
    case 'billing_member_not_allowed':
    case 'access_denied':
    case 'scope':
    case 'suspended':
    case 'address_not_allowed':
    case 'version_retired': {
      return new ForbiddenException(body);
    }
    case 'rate_limited': {
      return new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);
    }
    case 'unmetered': {
      return new ServiceUnavailableException(body);
    }
    case 'slug_taken':
    case 'plan_unavailable':
    case 'version_unsupported':
    case 'limit_reached':
    case 'not_payable':
    case 'wrong_state': {
      return new ConflictException(body);
    }
  }
}

export async function translatePublicApiError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PublicApiRejectedError) throw toHttpException(error);
    // P91b: commerce's refusal of a pay-by-hand, answered as the ads module answers it.
    if (error instanceof ApiBillingRejectedError) {
      const body = { message: error.message, reason: error.reason };
      if (error.reason === 'not_configured') throw new ServiceUnavailableException(body);
      if (error.reason === 'unknown_method') throw new NotFoundException(body);
      throw new ForbiddenException(body);
    }
    throw error;
  }
}
