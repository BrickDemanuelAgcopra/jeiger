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
import type { DenyReason } from '@jeiger/contracts';

import { ApiBillingRejectedError } from '../../commerce/api-billing/api-billing.port.js';

export type PublicApiRejection =
  /** 404 — no such plan, application, credential or record. */
  | 'not_found'
  /** 422 — a body the rules refuse (`details.fieldErrors`). */
  | 'invalid'
  /** 409 — a plan slug already taken. */
  | 'slug_taken'
  /** 409 — a plan not on sale, or an application's plan changed to one. */
  | 'plan_unavailable'
  /** 409 — a write names a version `api.supported_versions` does not list. */
  | 'version_unsupported'
  /** 403 — a call from an application pinned to a version no longer served. */
  | 'version_retired'
  /** 409 — `public_api.applications_max_per_business` or `…credentials_max_per_application`. */
  | 'limit_reached'
  /** 409 — a transition the state does not allow (revoke a revoked key, suspend a suspended app). */
  | 'wrong_state'
  /** 403 — the business may not hold API access (`api.access`); `details.denied` is `can()`'s step. */
  | 'access_denied'
  /** 401 — no credential, or one that is unknown, revoked or expired. */
  | 'invalid_credential'
  /** 403 — the credential lacks the route's scope. */
  | 'scope'
  /** 403 — the application is suspended. */
  | 'suspended'
  /** 403 — the caller's address is not on the key's allow-list. */
  | 'address_not_allowed'
  /** 429 — the tier's per-minute limit. */
  | 'rate_limited'
  /** 503 — the counting store cannot be reached, so the call cannot be metered. */
  | 'unmetered'
  /** 400 — a cursor this API did not issue. */
  | 'bad_cursor'
  /** 402 — P91b: the application has a failed invoice; pay it to resume calls. */
  | 'past_due'
  /** 403 — P91b: the member chosen to pay does not manage billing at the business. */
  | 'billing_member_not_allowed'
  /** 409 — P91b: an invoice that is not `failed` cannot be paid by hand. */
  | 'not_payable';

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

export function accessDenied(denied: DenyReason, upgradePath?: string): PublicApiRejectedError {
  return new PublicApiRejectedError(
    'access_denied',
    'This business’s plan does not include API access.',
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
