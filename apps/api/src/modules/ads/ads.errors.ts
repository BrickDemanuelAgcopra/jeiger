/**
 * Every refusal the ads module raises, and the status a client can act on.
 * One error type with a closed `reason`, the `GiftRejectedError` shape.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { AdBillingRejectedError } from '../commerce/ad-billing/ad-billing.port.js';

export type AdsRejectReason =
  | 'not_found'
  | 'subject_not_owned'
  | 'image_not_owned'
  | 'placement_not_sold'
  | 'bid_below_floor'
  | 'budget_out_of_range'
  | 'currency_mismatch'
  | 'unconfigured'
  | 'no_billing'
  | 'billing_member_not_allowed'
  | 'invalid_transition'
  | 'creative_locked'
  | 'not_sold_here'
  | 'package_inactive'
  | 'not_payable'
  | 'invalid_quality'
  | 'package_code_taken';

export class AdsRejectedError extends Error {
  constructor(
    readonly reason: AdsRejectReason,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'AdsRejectedError';
  }
}

/** The HTTP answer for a refusal. Anything else propagates unchanged. */
export function mapAdsError(error: unknown): unknown {
  if (error instanceof AdBillingRejectedError) {
    const body = { message: error.message, reason: error.reason };
    if (error.reason === 'not_configured') return new ServiceUnavailableException(body);
    if (error.reason === 'unknown_method') return new NotFoundException(body);
    return new ForbiddenException(body);
  }
  if (!(error instanceof AdsRejectedError)) return error;
  const body = { message: error.message, reason: error.reason, ...error.details };
  switch (error.reason) {
    case 'not_found':
    case 'not_sold_here':
      return new NotFoundException(body);
    case 'subject_not_owned':
    case 'image_not_owned':
    case 'billing_member_not_allowed':
      return new ForbiddenException(body);
    case 'placement_not_sold':
    case 'bid_below_floor':
    case 'budget_out_of_range':
    case 'invalid_quality':
      return new BadRequestException(body);
    case 'unconfigured':
      return new ServiceUnavailableException(body);
    case 'no_billing':
      return new HttpException(body, HttpStatus.PAYMENT_REQUIRED);
    default:
      return new ConflictException(body);
  }
}

/** Run a handler and map its refusal. */
export async function answer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw mapAdsError(error);
  }
}
