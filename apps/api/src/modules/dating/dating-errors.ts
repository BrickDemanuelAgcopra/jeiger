/**
 * What the dating engine refuses with, and the status each refusal becomes.
 * The `rsvp-errors.ts` shape: services throw one class, controllers translate.
 */

import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';

export type DatingErrorCode = 'mode' | 'capability' | 'invalid' | 'unavailable';

export class DatingRejectedError extends Error {
  constructor(
    readonly reason: DatingErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'DatingRejectedError';
  }
}

/** One field error, the `{field, code, message}` shape P45 settled. */
export interface DatingFieldError {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

export const invalidFilters = (fieldErrors: readonly DatingFieldError[]): DatingRejectedError =>
  new DatingRejectedError('invalid', 'Those filters are not well formed.', { fieldErrors });

export const modeOff = (): DatingRejectedError =>
  new DatingRejectedError('mode', 'Turn Date Mode on to see people.', { reason: 'mode' });

/** Run a service call and turn its refusal into the right status. */
export async function translateDatingError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof DatingRejectedError)) throw error;
    switch (error.reason) {
      case 'invalid': {
        throw new BadRequestException({
          message: error.message,
          reason: 'invalid',
          ...error.details,
        });
      }
      case 'mode':
      case 'capability': {
        throw new ForbiddenException({ message: error.message, ...error.details });
      }
      case 'unavailable': {
        throw new ServiceUnavailableException({ message: error.message, ...error.details });
      }
    }
  }
}
