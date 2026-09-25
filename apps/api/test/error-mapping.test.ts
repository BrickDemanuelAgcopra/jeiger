/**
 * The exception → envelope mapping, branch by branch.
 *
 * The end-to-end suite proves the filter is wired up; this proves it maps
 * correctly, including the branches that are awkward to provoke over HTTP.
 */

import { ErrorEnvelopeSchema, type FieldError } from '@jeiger/contracts';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { ValidationError } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ValidationFailedException } from '../src/common/exceptions/validation-failed.exception.js';
import { toErrorResponse } from '../src/common/filters/all-exceptions.filter.js';
import { toFieldErrors } from '../src/common/pipes/validation.pipe.js';

describe('toErrorResponse', () => {
  it('always produces a valid ErrorEnvelope', () => {
    const { body } = toErrorResponse(new NotFoundException(), 'req-1');

    expect(() => ErrorEnvelopeSchema.parse(body)).not.toThrow();
  });

  it('carries the request id through, and omits it when there is none', () => {
    expect(toErrorResponse(new NotFoundException(), 'req-1').body.requestId).toBe('req-1');
    expect(toErrorResponse(new NotFoundException()).body.requestId).toBeUndefined();
  });

  it.each([
    [new UnauthorizedException(), HttpStatus.UNAUTHORIZED, 'unauthenticated'],
    [new ForbiddenException(), HttpStatus.FORBIDDEN, 'forbidden'],
    [new NotFoundException(), HttpStatus.NOT_FOUND, 'not_found'],
    [new ConflictException(), HttpStatus.CONFLICT, 'conflict'],
    /*
     * P85d. Five flows have produced a 410 since P19 — an expired invitation,
     * pay link, gift code, Q&A window or survey link — and every one of them
     * answered `internal_error`, because the map had no entry. Found by running
     * the survey's expiry path against a live `api-core`, not by any suite.
     */
    [new GoneException(), HttpStatus.GONE, 'gone'],
    /*
     * P88a (q695). Twelve modules raise a 422 for a body the rules refuse, and
     * every one answered `internal_error` until a live `api-core` said so.
     */
    [new UnprocessableEntityException(), HttpStatus.UNPROCESSABLE_ENTITY, 'validation_failed'],
    // Nest ships no PaymentRequiredException; entitlement denials will raise
    // this shape directly (PDD §6, `deny('plan', upgradePath)`).
    [
      new HttpException('Upgrade required', HttpStatus.PAYMENT_REQUIRED),
      HttpStatus.PAYMENT_REQUIRED,
      'payment_required',
    ],
    [new ServiceUnavailableException(), HttpStatus.SERVICE_UNAVAILABLE, 'service_unavailable'],
    [new BadRequestException(), HttpStatus.BAD_REQUEST, 'validation_failed'],
  ])('maps %o to its code', (exception, status, code) => {
    const response = toErrorResponse(exception);

    expect(response.status).toBe(status);
    expect(response.body.code).toBe(code);
  });

  it('maps a throttler rejection to rate_limited', () => {
    const response = toErrorResponse(new ThrottlerException());

    expect(response.status).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(response.body.code).toBe('rate_limited');
  });

  it('maps a ZodError to field errors at dotted paths', () => {
    const schema = z.object({
      email: z.email(),
      participants: z.array(z.object({ sharePct: z.int().max(100) })),
    });
    const parsed = schema.safeParse({
      email: 'nope',
      participants: [{ sharePct: 250 }],
    });

    expect(parsed.success).toBe(false);
    const response = toErrorResponse(parsed.error);

    expect(response.status).toBe(HttpStatus.BAD_REQUEST);
    expect(response.body.code).toBe('validation_failed');
    expect(response.body.fieldErrors.map((error) => error.path)).toEqual(
      expect.arrayContaining(['email', 'participants.0.sharePct']),
    );
  });

  it('passes ValidationFailedException field errors through untouched', () => {
    const fieldErrors: FieldError[] = [
      { path: 'participants.2.sharePct', code: 'max', message: 'too high' },
    ];

    const response = toErrorResponse(new ValidationFailedException(fieldErrors));

    expect(response.body.fieldErrors).toEqual(fieldErrors);
  });

  it('never discloses the cause of an unrecognised error', () => {
    const leaky = new Error('connection to postgres://jeiger_api:hunter2@db refused');

    const response = toErrorResponse(leaky);

    expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(response.body.code).toBe('internal_error');
    expect(response.body.message).not.toContain('postgres');
    expect(response.body.message).not.toContain('hunter2');
  });

  it('never discloses the message of a 5xx HttpException either', () => {
    const response = toErrorResponse(
      new InternalServerErrorException('fee_schedule row 91 is malformed'),
    );

    expect(response.body.message).not.toContain('fee_schedule');
  });

  it('falls back to internal_error for a status it has no code for', () => {
    const response = toErrorResponse(new HttpException('teapot', HttpStatus.I_AM_A_TEAPOT));

    expect(response.status).toBe(HttpStatus.I_AM_A_TEAPOT);
    expect(response.body.code).toBe('internal_error');
  });

  it('reduces Nest’s array-of-sentences payload to a single message', () => {
    const response = toErrorResponse(new BadRequestException(['first problem', 'second problem']));

    expect(response.body.message).toBe('first problem');
  });

  it('maps an Express middleware error to the 4xx it asks for', () => {
    // The shape `body-parser` throws when a body exceeds the limit: a plain
    // Error carrying `status`, which Nest's adapter does not map.
    const tooLarge = Object.assign(new Error('request entity too large'), {
      status: HttpStatus.PAYLOAD_TOO_LARGE,
      type: 'entity.too.large',
    });

    const response = toErrorResponse(tooLarge);

    expect(response.status).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
    expect(response.body.code).toBe('validation_failed');
  });

  it('reads statusCode as well as status, since the two conventions coexist', () => {
    const unsupported = Object.assign(new Error('unsupported media type'), {
      statusCode: HttpStatus.UNSUPPORTED_MEDIA_TYPE,
    });

    expect(toErrorResponse(unsupported).status).toBe(HttpStatus.UNSUPPORTED_MEDIA_TYPE);
  });

  it('does not trust a middleware error claiming a 5xx — that is still ours to keep quiet about', () => {
    const upstream = Object.assign(new Error('upstream said postgres://user:pw@host'), {
      status: 502,
    });

    const response = toErrorResponse(upstream);

    expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(response.body.code).toBe('internal_error');
    expect(response.body.message).not.toContain('postgres');
  });

  it('handles a thrown non-Error, which a badly written library can produce', () => {
    const response = toErrorResponse('something went wrong');

    expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(response.body.code).toBe('internal_error');
  });
});

/** A minimal `class-validator` error node; only the fields `toFieldErrors` reads. */
const error = (partial: Partial<ValidationError>): ValidationError =>
  ({ property: '', ...partial }) as ValidationError;

describe('toFieldErrors', () => {
  it('emits one entry per failed constraint', () => {
    const result = toFieldErrors([
      error({ property: 'email', constraints: { isEmail: 'must be an email', isString: 'nope' } }),
    ]);

    expect(result).toEqual([
      { path: 'email', code: 'isEmail', message: 'must be an email' },
      { path: 'email', code: 'isString', message: 'nope' },
    ]);
  });

  it('joins nested properties into a dotted path (PDD §8.3)', () => {
    const result = toFieldErrors([
      error({
        property: 'participants',
        children: [
          error({
            property: '2',
            children: [error({ property: 'sharePct', constraints: { max: 'too high' } })],
          }),
        ],
      }),
    ]);

    expect(result).toEqual([{ path: 'participants.2.sharePct', code: 'max', message: 'too high' }]);
  });

  it('returns nothing for an error with neither constraints nor children', () => {
    expect(toFieldErrors([error({ property: 'x' })])).toEqual([]);
  });
});

describe('details — the specifics a code is not specific enough for', () => {
  it('carries a PDD §6 deny reason out to the client', () => {
    // Without this the mapper's careful `{ message, reason: 'mode' }` is
    // dropped on the way out and every 403 looks the same.
    const { body } = toErrorResponse(
      new ForbiddenException({
        message: 'Date Mode needs a verified phone number.',
        reason: 'mode',
        mode: 'dating',
        blockedReason: 'phone_unverified',
      }),
    );

    expect(body.code).toBe('forbidden');
    expect(body.message).toBe('Date Mode needs a verified phone number.');
    expect(body.details).toEqual({
      reason: 'mode',
      mode: 'dating',
      blockedReason: 'phone_unverified',
    });
  });

  it('carries a retry hint on a throttled one-time code', () => {
    const { status, body } = toErrorResponse(
      new HttpException(
        { message: 'Too many codes.', reason: 'throttled', retryAfterSeconds: 42 },
        HttpStatus.TOO_MANY_REQUESTS,
      ),
    );

    expect(status).toBe(429);
    expect(body.details).toEqual({ reason: 'throttled', retryAfterSeconds: 42 });
  });

  it('omits it entirely for an ordinary exception', () => {
    expect(toErrorResponse(new ForbiddenException('no')).body.details).toBeUndefined();
    expect(toErrorResponse(new NotFoundException()).body.details).toBeUndefined();
  });

  it('never carries one on a 5xx — the specifics of our fault are reconnaissance', () => {
    const { body } = toErrorResponse(
      new InternalServerErrorException({ message: 'boom', table: 'users', constraint: 'x' }),
    );

    expect(body.details).toBeUndefined();
    expect(body.message).not.toContain('users');
  });

  it('drops Nest’s own payload keys rather than echoing the status twice', () => {
    const { body } = toErrorResponse(
      new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        message: 'no',
        reason: 'x',
      }),
    );
    expect(body.details).toEqual({ reason: 'x' });
  });

  it('is still a valid ErrorEnvelope with one attached', () => {
    const { body } = toErrorResponse(
      new ForbiddenException({ message: 'no', reason: 'plan', upgradePath: 'premium' }),
      'req-1',
    );
    expect(ErrorEnvelopeSchema.parse(body)).toEqual(body);
  });
});
