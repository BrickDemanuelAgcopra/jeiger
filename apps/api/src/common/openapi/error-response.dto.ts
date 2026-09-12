/**
 * The error envelope, as a schema clients can generate from.
 *
 * `AllExceptionsFilter` answers *every* failure in this application with
 * `ErrorEnvelope` from `@jeiger/contracts`, validated against its zod schema on
 * the way out. Until P35 the OpenAPI document said nothing about that: every
 * documented 4xx carried a description and no content, so a generated client
 * typed every error body as `unknown` and discovered `code`, `fieldErrors` and
 * `details.reason` by experiment.
 *
 * This class is the same shape as a Swagger-decorated DTO, so
 * `openapi-global-responses.ts` can attach it to every error response at once.
 * It is **never instantiated and never validated against** — `ErrorEnvelopeSchema`
 * remains the single runtime authority, and `error-response.dto.test.ts` asserts
 * the two agree field for field, so this cannot drift into a documented shape
 * the filter does not produce.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ERROR_CODES, type ErrorCode } from '@jeiger/contracts';

/** One rejected field, as the global `ValidationPipe` and zod both report it. */
export class FieldErrorDto {
  @ApiProperty({
    description:
      'Dot-joined path to the field, array indices included — `participants.1.share_pct`.',
    example: 'participants.1.share_pct',
  })
  field!: string;

  @ApiProperty({ description: 'What is wrong with it, in one sentence.' })
  message!: string;
}

export class ErrorResponseDto {
  @ApiProperty({
    description: 'The machine-readable kind of failure. A client branches on this first.',
    enum: ERROR_CODES,
  })
  code!: ErrorCode;

  @ApiProperty({ description: 'One human-readable sentence. Never a stack trace.' })
  message!: string;

  @ApiProperty({
    description: 'Empty unless a validator rejected specific fields.',
    type: [FieldErrorDto],
  })
  fieldErrors!: FieldErrorDto[];

  @ApiPropertyOptional({
    description:
      'Specifics the `code` is not precise enough to carry — `reason` for a PDD §6 refusal ' +
      '(flag | geo | mode | plan | role | quota), `retryAfterSeconds` for a throttled code, ' +
      '`upgradePath` for a plan refusal. 4xx only: the specifics of a fault of ours are ' +
      'reconnaissance.',
    type: 'object',
    additionalProperties: true,
  })
  details?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: 'Correlates this response with the request’s log line and trace (PDD §17).',
  })
  requestId?: string;
}
