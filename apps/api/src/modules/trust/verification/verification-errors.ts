/**
 * What person verification refuses with, and the status each becomes — the
 * `dating-errors.ts` shape: services throw one class, controllers translate.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

export type VerificationRefusal =
  /** The kind's flag is off for this caller (country availability). 403, `reason: 'flag'`. */
  | 'flag'
  /** No provider can serve (`none`, or its secrets are not deployed). 503. */
  | 'unavailable'
  /** A selfie that is not the caller's own image, or was rejected by moderation. 400. */
  | 'invalid_selfie'
  /** The document type is not accepted at the caller's region. 400. */
  | 'document_not_accepted'
  | 'not_found'
  /** The three start blocks of `verificationStartDecision`. 409. */
  | 'in_progress'
  | 'already_verified'
  | 'retry_limit'
  /** A decision on an attempt that is not waiting for a person. 409. */
  | 'not_in_review'
  /** A re-verification for an account that holds no such verification. 409. */
  | 'not_verified';

export class VerificationRefusedError extends Error {
  constructor(
    readonly reason: VerificationRefusal,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'VerificationRefusedError';
  }
}

export async function translateVerificationError<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof VerificationRefusedError)) throw error;
    const body = { message: error.message, reason: error.reason, ...error.details };
    switch (error.reason) {
      case 'flag':
        throw new ForbiddenException(body);
      case 'unavailable':
        throw new ServiceUnavailableException(body);
      case 'invalid_selfie':
      case 'document_not_accepted':
        throw new BadRequestException(body);
      case 'not_found':
        throw new NotFoundException(body);
      case 'in_progress':
      case 'already_verified':
      case 'retry_limit':
      case 'not_in_review':
      case 'not_verified':
        throw new ConflictException(body);
    }
  }
}
