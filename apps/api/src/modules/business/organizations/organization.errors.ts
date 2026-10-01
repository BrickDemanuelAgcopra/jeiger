/**
 * Why an organization write was refused, and the HTTP status each reason maps
 * to (P101a · `ADS-3`). The `NetworkRejectedError` arrangement: the service
 * names the rule it broke, and `translateOrganizationError` picks the status.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

export type OrganizationRejectReason =
  | 'not_found'
  | 'invalid'
  | 'illegal_transition'
  | 'not_active'
  | 'in_other_organization'
  | 'already_location'
  | 'store_code_taken'
  | 'not_business_team'
  | 'not_a_location'
  | 'last_owner'
  | 'role_refused'
  | 'import_not_open';

export class OrganizationRejectedError extends Error {
  constructor(
    readonly reason: OrganizationRejectReason,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'OrganizationRejectedError';
  }
}

const NOT_FOUND: ReadonlySet<OrganizationRejectReason> = new Set(['not_found']);
const CONFLICT: ReadonlySet<OrganizationRejectReason> = new Set([
  'illegal_transition',
  'not_active',
  'in_other_organization',
  'already_location',
  'store_code_taken',
  'last_owner',
  'import_not_open',
]);
const FORBIDDEN: ReadonlySet<OrganizationRejectReason> = new Set(['not_business_team']);

/** Run a service call and turn its refusal into the right status. */
export async function translateOrganizationError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof OrganizationRejectedError)) throw error;
    const body = { message: error.message, reason: error.reason, ...error.details };
    if (NOT_FOUND.has(error.reason)) throw new NotFoundException(error.message);
    if (CONFLICT.has(error.reason)) throw new ConflictException(body);
    if (FORBIDDEN.has(error.reason)) throw new ForbiddenException(body);
    throw new BadRequestException(body);
  }
}
