/**
 * Why a network write was refused, and the HTTP status each reason maps to
 * (P100a · `NET-1`). The `GroupRejectedError` arrangement: the service names
 * the rule it broke, and `translateNetworkError` picks the status.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

export type NetworkRejectReason =
  | 'not_found'
  | 'invalid'
  | 'slug_invalid'
  | 'slug_taken'
  | 'link_refused'
  | 'media_not_owned'
  | 'illegal_transition'
  | 'already_invited'
  | 'in_other_network'
  | 'group_not_joinable'
  | 'already_admin'
  | 'too_many_admins'
  | 'last_admin'
  | 'not_group_owner';

export class NetworkRejectedError extends Error {
  constructor(
    readonly reason: NetworkRejectReason,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'NetworkRejectedError';
  }
}

const NOT_FOUND: ReadonlySet<NetworkRejectReason> = new Set(['not_found']);
const CONFLICT: ReadonlySet<NetworkRejectReason> = new Set([
  'slug_taken',
  'illegal_transition',
  'already_invited',
  'in_other_network',
  'already_admin',
  'too_many_admins',
  'last_admin',
]);
const FORBIDDEN: ReadonlySet<NetworkRejectReason> = new Set(['not_group_owner']);

/** Run a service call and turn its refusal into the right status. */
export async function translateNetworkError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof NetworkRejectedError)) throw error;
    const body = { message: error.message, reason: error.reason, ...error.details };
    if (NOT_FOUND.has(error.reason)) throw new NotFoundException(error.message);
    if (CONFLICT.has(error.reason)) throw new ConflictException(body);
    if (FORBIDDEN.has(error.reason)) throw new ForbiddenException(body);
    throw new BadRequestException(body);
  }
}
