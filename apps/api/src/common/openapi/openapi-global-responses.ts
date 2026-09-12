/**
 * The responses every route has because of a *global* concern, written into the
 * document once (P35; PDD §14, §18).
 *
 * Three things in this application answer on behalf of every controller:
 *
 * - the global `JwtAuthGuard`, which answers **401** to any route that is not
 *   `@Public()`;
 * - the global `ValidationPipe`, which answers **400** with `fieldErrors` to any
 *   route whose body it refuses;
 * - `AllExceptionsFilter`, which gives **every** error — whatever the status —
 *   the `ErrorEnvelope` shape.
 *
 * None of that is a controller's knowledge, and annotating it per handler is how
 * it drifts: before P35, 105 authenticated operations documented no 401 and 145
 * operations taking a body documented no 400, while every single one of them
 * answers both, and not one documented error response said what its body
 * contained. A generated client therefore had no branch for an expired token and
 * typed every error body as `unknown`.
 *
 * So it is applied here, to the finished document, and it covers routes nobody
 * has written yet. A handler that documents its own 400 or 401 keeps its own
 * description — this fills gaps and never overwrites.
 *
 * ## Why "needs a token" is read from `security` rather than from `@Public()`
 *
 * `@ApiBearerAuth()` is what puts a `security` requirement on an operation, and
 * `test/contract/openapi-contract.e2e.test.ts` asserts that the annotation and
 * the `@Public()` metadata agree on every route in the shipped router. With that
 * invariant held there, this function needs no access to Nest's metadata and
 * stays a pure transformation of the document — which is what lets it be tested
 * without booting an application.
 */

import type {
  ContentObject,
  OpenAPIObject,
  OperationObject,
  PathItemObject,
  ReferenceObject,
  ResponseObject,
} from '@nestjs/swagger';

/** HTTP methods an OpenAPI path item may carry. */
const METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'patch',
  'head',
  'options',
  'trace',
] as const satisfies readonly (keyof PathItemObject)[];

const ERROR_SCHEMA_REF = '#/components/schemas/ErrorResponseDto';

const UNAUTHORIZED_DESCRIPTION =
  'No access token, an expired one, or one whose session has been revoked. ' +
  'Refresh and retry once; a second 401 means the session is gone.';

const BAD_REQUEST_DESCRIPTION =
  'The request body or query failed validation. `fieldErrors` names each rejected field.';

/** The JSON body every error carries. */
const errorContent = (): ContentObject => ({
  'application/json': { schema: { $ref: ERROR_SCHEMA_REF } },
});

const isReference = (value: object): value is ReferenceObject => '$ref' in value;

/** Add a response only if the operation does not already document that status. */
const fillResponse = (operation: OperationObject, status: string, description: string): void => {
  if (operation.responses[status] !== undefined) return;
  operation.responses[status] = { description, content: errorContent() };
};

/**
 * Give an already-documented error response the envelope, keeping its
 * description.
 *
 * Only responses with *no* content are touched. A handler that deliberately
 * documents a different body for an error — `/health/ready`'s 503 carries the
 * Terminus indicator map, not an envelope — keeps it.
 */
const attachEnvelope = (operation: OperationObject): void => {
  for (const [status, response] of Object.entries(operation.responses)) {
    if (!/^[45]/.test(status)) continue;
    if (response === undefined || isReference(response)) continue;

    const documented: ResponseObject = response;
    if (documented.content !== undefined) continue;
    documented.content = errorContent();
  }
};

/**
 * Mutate `document` so every operation documents what the global guard, pipe and
 * filter do. Returns the same object, for use as an expression.
 */
export const applyGlobalResponses = (document: OpenAPIObject): OpenAPIObject => {
  for (const item of Object.values(document.paths)) {
    for (const method of METHODS) {
      const operation = item[method];
      if (operation === undefined) continue;

      // The global guard. An operation with a `security` requirement is one the
      // guard will answer 401 for.
      if ((operation.security ?? []).length > 0) {
        fillResponse(operation, '401', UNAUTHORIZED_DESCRIPTION);
      }

      // The global pipe. Anything with a body can fail validation.
      if (operation.requestBody !== undefined) {
        fillResponse(operation, '400', BAD_REQUEST_DESCRIPTION);
      }

      attachEnvelope(operation);
    }
  }

  return document;
};
