/**
 * The CMS's refusals (P90 · `CMS-1`), and the one place they become statuses.
 *
 * A service throws a `CmsRejectedError` naming a reason; a controller wraps its
 * call in `translateCmsError`. A 422 carries `fieldErrors` keyed by zod path
 * (`locales`, `items.2.labels`), the structured shape a console maps onto its
 * own row (P52), in `details` — where every other module's structured refusal
 * rides (P88d).
 */

import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { z } from 'zod';

export type CmsRejection =
  | 'not_found'
  | 'invalid'
  | 'document_exists'
  | 'not_published'
  | 'nothing_to_publish'
  | 'published_document'
  | 'version_not_current';

export interface CmsFieldError {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

export class CmsRejectedError extends Error {
  constructor(
    readonly reason: CmsRejection,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CmsRejectedError';
  }
}

export const cmsNotFound = (what = 'document'): CmsRejectedError =>
  new CmsRejectedError('not_found', `There is no such ${what}.`);

export const invalidCmsDocument = (fieldErrors: readonly CmsFieldError[]): CmsRejectedError =>
  new CmsRejectedError('invalid', 'The document could not be saved as written.', { fieldErrors });

/** A zod failure as field errors, one per issue. */
export function fieldErrorsOf(error: z.ZodError, prefix?: string): CmsFieldError[] {
  return error.issues.map((issue) => ({
    field: [...(prefix === undefined ? [] : [prefix]), ...issue.path.map(String)].join('.'),
    code: issue.code,
    message: issue.message,
  }));
}

/** Run a service call and turn its refusal into the right status. */
export async function translateCmsError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof CmsRejectedError)) throw error;
    const body = { message: error.message, reason: error.reason, ...error.details };
    switch (error.reason) {
      case 'not_found': {
        throw new NotFoundException(error.message);
      }
      case 'invalid': {
        throw new UnprocessableEntityException(body);
      }
      case 'document_exists':
      case 'not_published':
      case 'nothing_to_publish':
      case 'published_document':
      case 'version_not_current': {
        throw new ConflictException(body);
      }
    }
  }
}
