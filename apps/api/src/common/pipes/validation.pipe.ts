/**
 * The single global `ValidationPipe`, and the translation from
 * `class-validator`'s error tree to the contracts' `FieldError[]`.
 *
 * `whitelist` + `forbidNonWhitelisted` are the load-bearing options: together
 * they mean a property no DTO declares is *rejected*, not quietly stripped.
 * That is what stops a client from setting `isAdmin` or `priceMinorUnits` on a
 * request that happens to be bound to an entity (CLAUDE.md, Absolute
 * prohibitions: "skip whitelist/forbidNonWhitelisted").
 */

import type { FieldError } from '@jeiger/contracts';
import { ValidationPipe } from '@nestjs/common';
import type { ValidationError } from 'class-validator';

import { ValidationFailedException } from '../exceptions/validation-failed.exception.js';

/**
 * Flatten `class-validator`'s nested errors into dotted paths.
 *
 * `participants[2].sharePct` arrives as three nested `ValidationError`s whose
 * `property` values are `participants`, `2` and `sharePct`; a form library
 * needs `participants.2.sharePct`, which is also the shape
 * `fieldErrorsFromZod` produces, so both validators reach the client alike.
 */
export function toFieldErrors(errors: readonly ValidationError[], parentPath = ''): FieldError[] {
  const flattened: FieldError[] = [];

  for (const error of errors) {
    const path = parentPath === '' ? error.property : `${parentPath}.${error.property}`;

    for (const [code, message] of Object.entries(error.constraints ?? {})) {
      flattened.push({ path, code, message });
    }

    if (error.children && error.children.length > 0) {
      flattened.push(...toFieldErrors(error.children, path));
    }
  }

  return flattened;
}

export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: false },
    exceptionFactory: (errors: ValidationError[]) =>
      new ValidationFailedException(toFieldErrors(errors)),
  });
}
