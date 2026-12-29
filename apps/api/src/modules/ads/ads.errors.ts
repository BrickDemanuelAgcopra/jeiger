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
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';

import type { AdRejectReason } from '@jeiger/contracts';

import { AdBillingRejectedError } from '../commerce/ad-billing/ad-billing.port.js';

/** The closed set lives in contracts (P93a), where every surface that words it reads it. */
export type AdsRejectReason = AdRejectReason;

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
    case 'boost_unavailable':
    case 'enterprise_unavailable':
    case 'attribution_unavailable':
    // P101g · the `ads_audiences` / `ads_creative_engine` switches, the same 404.
    case 'audiences_unavailable':
    case 'creatives_unavailable':
      return new NotFoundException(body);
    // P101d · the Conversion API: a key that does not verify, a unit or a time that does not fit.
    case 'invalid_signature':
      return new UnauthorizedException(body);
    case 'unknown_unit':
    case 'outside_window':
    // P101p · a counter code no clicked unit at this location holds (q987).
    case 'unknown_code':
      return new UnprocessableEntityException(body);
    case 'subject_not_owned':
    // TASK-319 · what it promotes may not advertise.
    case 'restricted_category':
    case 'image_not_owned':
    case 'billing_member_not_allowed':
    case 'location_not_covered':
    case 'partner_not_allowed':
      return new ForbiddenException(body);
    case 'placement_not_sold':
    case 'bid_below_floor':
    case 'budget_out_of_range':
    case 'invalid_quality':
    case 'subject_not_live':
    case 'invalid_report':
    case 'invalid_rules':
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
