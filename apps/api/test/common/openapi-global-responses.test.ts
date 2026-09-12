/**
 * The global-response transformation, and the DTO it points at (P35).
 *
 * `openapi-contract.e2e.test.ts` asserts the *result* on the shipped document,
 * which takes a minute to boot. This file asserts the rules themselves in
 * milliseconds, on hand-built documents, because the rules are where the
 * judgement is:
 *
 * 1. **It fills gaps and never overwrites.** A handler that documents its own
 *    400 with a better description keeps it.
 * 2. **It never invents a 401 for an unauthenticated route.** `POST /auth/login`
 *    *does* answer 401 — for a wrong password, which the controller documents
 *    itself — but the global guard is not what answers it, and a route with no
 *    `security` requirement is one the guard lets through.
 * 3. **It gives every 4xx and 5xx the envelope, except one with a body of its
 *    own.** `/health/ready`'s 503 carries the Terminus indicator map, and
 *    relabelling it as an error envelope would be a lie in the schema.
 * 4. **`ErrorResponseDto` is the shape the filter actually produces.** It is
 *    never instantiated and never validated against, so nothing but a test keeps
 *    it honest: these assertions compare it, field for field, against
 *    `ErrorEnvelopeSchema` — the runtime authority.
 */

import type { OpenAPIObject, OperationObject, ResponseObject } from '@nestjs/swagger';
import { describe, expect, it } from 'vitest';
import { ErrorEnvelopeSchema } from '@jeiger/contracts';

import { ErrorResponseDto } from '../../src/common/openapi/error-response.dto.js';
import { applyGlobalResponses } from '../../src/common/openapi/openapi-global-responses.js';

const ENVELOPE = {
  'application/json': { schema: { $ref: '#/components/schemas/ErrorResponseDto' } },
};

/** A one-operation document, which is all any rule here needs. */
const documentWith = (operation: Partial<OperationObject>): OpenAPIObject =>
  ({
    openapi: '3.0.0',
    info: { title: 't', version: '1' },
    paths: {
      '/api/v1/thing': {
        post: { responses: {}, ...operation } as OperationObject,
      },
    },
  }) as OpenAPIObject;

const operationOf = (document: OpenAPIObject): OperationObject =>
  document.paths['/api/v1/thing']?.post as OperationObject;

describe('the global 401', () => {
  it('is added to an operation that requires a bearer token', () => {
    const document = applyGlobalResponses(documentWith({ security: [{ bearer: [] }] }));

    expect(operationOf(document).responses['401']).toEqual({
      description: expect.stringContaining('No access token'),
      content: ENVELOPE,
    });
  });

  it('is not added to an operation with no security requirement', () => {
    // The global guard lets a `@Public()` route through, so a 401 here would be
    // a response the schema promises and the guard never sends.
    const document = applyGlobalResponses(documentWith({ security: [] }));

    expect(operationOf(document).responses['401']).toBeUndefined();
  });

  it('is not added to an operation with no security key at all', () => {
    const document = applyGlobalResponses(documentWith({}));

    expect(operationOf(document).responses['401']).toBeUndefined();
  });

  it('leaves a hand-written 401 alone, including its description', () => {
    const document = applyGlobalResponses(
      documentWith({
        security: [{ bearer: [] }],
        responses: { '401': { description: 'That password is wrong.' } },
      }),
    );

    expect(operationOf(document).responses['401']).toEqual({
      description: 'That password is wrong.',
      // It still gains the envelope: the *body* is the filter's whatever the
      // description says.
      content: ENVELOPE,
    });
  });
});

describe('the global 400', () => {
  it('is added to any operation that takes a body', () => {
    const document = applyGlobalResponses(
      documentWith({ requestBody: { content: { 'application/json': {} } } }),
    );

    expect(operationOf(document).responses['400']).toEqual({
      description: expect.stringContaining('fieldErrors'),
      content: ENVELOPE,
    });
  });

  it('is not added to an operation with no body', () => {
    const document = applyGlobalResponses(documentWith({}));

    expect(operationOf(document).responses['400']).toBeUndefined();
  });

  it('leaves a hand-written 400 alone', () => {
    const document = applyGlobalResponses(
      documentWith({
        requestBody: { content: {} },
        responses: { '400': { description: 'The code is wrong or expired.' } },
      }),
    );

    const refusal = operationOf(document).responses['400'] as ResponseObject;
    expect(refusal.description).toBe('The code is wrong or expired.');
  });
});

describe('the envelope', () => {
  it('is attached to every documented 4xx and 5xx', () => {
    const document = applyGlobalResponses(
      documentWith({
        responses: {
          '404': { description: 'gone' },
          '409': { description: 'clash' },
          '410': { description: 'expired' },
          '429': { description: 'slow down' },
          '500': { description: 'our fault' },
        },
      }),
    );

    for (const status of ['404', '409', '410', '429', '500']) {
      expect(operationOf(document).responses[status], status).toMatchObject({ content: ENVELOPE });
    }
  });

  it('is not attached to a success response', () => {
    const document = applyGlobalResponses(
      documentWith({ responses: { '200': { description: 'ok' }, '204': { description: 'done' } } }),
    );

    expect(operationOf(document).responses['200']).toEqual({ description: 'ok' });
    expect(operationOf(document).responses['204']).toEqual({ description: 'done' });
  });

  it('leaves an error that already documents a different body alone', () => {
    // `/health/ready`'s 503 carries the Terminus indicator map. Relabelling it as
    // an error envelope would be a lie in the schema, and a client that believed
    // it would look for `code` in a health payload.
    const health = { 'application/json': { schema: { type: 'object' as const } } };
    const document = applyGlobalResponses(
      documentWith({ responses: { '503': { description: 'a store is down', content: health } } }),
    );

    expect(operationOf(document).responses['503']).toEqual({
      description: 'a store is down',
      content: health,
    });
  });

  it('touches every method on a path, not only the first', () => {
    const document = applyGlobalResponses({
      openapi: '3.0.0',
      info: { title: 't', version: '1' },
      paths: {
        '/api/v1/thing': {
          get: { responses: {}, security: [{ bearer: [] }] },
          patch: { responses: {}, security: [{ bearer: [] }] },
          delete: { responses: {}, security: [{ bearer: [] }] },
        },
      },
    } as OpenAPIObject);

    const item = document.paths['/api/v1/thing'];
    for (const method of ['get', 'patch', 'delete'] as const) {
      expect(item?.[method]?.responses['401'], method).toBeDefined();
    }
  });

  it('returns the same object, so it can be used as an expression', () => {
    const document = documentWith({});

    expect(applyGlobalResponses(document)).toBe(document);
  });
});

describe('ErrorResponseDto', () => {
  it('declares exactly the fields `ErrorEnvelopeSchema` does', () => {
    // The schema is the runtime authority — `toErrorResponse` parses every
    // response through it — and this class is only a description of it. A field
    // added to one and not the other is a documented shape the filter does not
    // produce, or a produced field no client knows about.
    const schemaFields = Object.keys(ErrorEnvelopeSchema.shape).toSorted();

    expect(schemaFields).toEqual(['code', 'details', 'fieldErrors', 'message', 'requestId']);
    // The declared fields, read off a fresh instance: under
    // `useDefineForClassFields` every `field!: T` is defined as `undefined`, so
    // this is the class's field list and not what a value happens to carry.
    expect(Object.keys(new ErrorResponseDto() as object).toSorted()).toEqual(schemaFields);
  });

  it('is declared with every envelope field as a Swagger property', () => {
    // Read from the metadata `@ApiProperty` wrote, which is what reaches the
    // document — not from an instance, which has none of them.
    const properties = Reflect.getMetadata(
      'swagger/apiModelPropertiesArray',
      ErrorResponseDto.prototype,
    ) as string[] | undefined;

    expect((properties ?? []).map((name) => name.replace(/^:/, '')).toSorted()).toEqual(
      Object.keys(ErrorEnvelopeSchema.shape).toSorted(),
    );
  });
});
