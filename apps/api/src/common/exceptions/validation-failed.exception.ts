/**
 * Carries structured field errors from the `ValidationPipe` to the exception
 * filter.
 *
 * Nest's default `ValidationPipe` throws a `BadRequestException` whose payload
 * is an array of English sentences. PDD §8.3 needs per-field errors — the
 * cost-share apportionment form highlights the offending participant row — so
 * re-deriving a path by parsing "participants.2.share_pct must be a number"
 * back out of prose is not an option. The pipe builds `FieldError[]` once,
 * this exception carries them, and the filter emits them unchanged.
 */

import type { FieldError } from '@jeiger/contracts';
import { BadRequestException } from '@nestjs/common';

export class ValidationFailedException extends BadRequestException {
  readonly fieldErrors: readonly FieldError[];

  constructor(fieldErrors: readonly FieldError[]) {
    super('Validation failed');
    this.fieldErrors = fieldErrors;
  }
}
