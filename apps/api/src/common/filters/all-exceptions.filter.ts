/**
 * Every error leaves `apps/api` as the one `ErrorEnvelope` from
 * `@jeiger/contracts`.
 *
 * Clients branch on `code`, never on `message` or on the HTTP status alone,
 * which is why the mapping from status to code lives here in one table instead
 * of being re-decided per controller. Two rules this filter enforces that are
 * easy to lose otherwise:
 *
 *  - an unrecognised error never leaks its message. A `QueryFailedError` says
 *    which column and which constraint; that is reconnaissance, so it is logged
 *    with the request id and answered with `internal_error`.
 *  - every response carries `requestId`, so a user quoting the id from a failed
 *    request is enough to find the log line and the trace (PDD §17).
 *  - a **4xx** `HttpException` whose payload carries fields beyond `message`
 *    keeps them, under `details`. That is what makes a PDD §6 refusal legible:
 *    `auth-error.mapper.ts` raises `{ message, reason: 'mode' }` and a client
 *    has to be able to read the `reason`. A 5xx never carries one — the
 *    specifics of a fault of ours are reconnaissance.
 */

import {
  ErrorEnvelopeSchema,
  fieldErrorsFromZod,
  type ErrorCode,
  type ErrorEnvelope,
  type FieldError,
} from '@jeiger/contracts';
import {
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { IdempotencyConflictException } from '../exceptions/idempotency-conflict.exception.js';
import { ValidationFailedException } from '../exceptions/validation-failed.exception.js';

/** HTTP status → machine-readable code. Anything unlisted is an `internal_error`. */
const CODE_BY_STATUS: ReadonlyMap<number, ErrorCode> = new Map([
  [HttpStatus.BAD_REQUEST, 'validation_failed'],
  [HttpStatus.UNAUTHORIZED, 'unauthenticated'],
  [HttpStatus.FORBIDDEN, 'forbidden'],
  [HttpStatus.NOT_FOUND, 'not_found'],
  [HttpStatus.CONFLICT, 'conflict'],
  /*
   * A credential or a window that will never work again: an expired invitation
   * (P46), pay link (P77), gift code (P76), Q&A window (P83a) or survey link
   * (P85d). Without this entry every one of them answered a 410 with
   * `internal_error`, which told a client the platform had broken when it had
   * in fact given a precise answer — found by running the survey's expiry path
   * against a live `api-core` at P85d.
   */
  [HttpStatus.GONE, 'gone'],
  /*
   * A body that parsed and that the rules refuse — field by field
   * (`fieldErrors` in `details`), a custom segment naming an outsider, an
   * empty audience. Twelve modules raise it, and without this entry every one
   * answered `internal_error`: q628's gap, one status over, found the same way
   * — by running P88a's broadcast refusals against a live `api-core` (q695).
   */
  [HttpStatus.UNPROCESSABLE_ENTITY, 'validation_failed'],
  // A body over the parser's limit, or a Content-Type we do not accept: the
  // client sent something malformed, so it belongs with the other 4xx client
  // errors rather than looking like a fault of ours.
  [HttpStatus.PAYLOAD_TOO_LARGE, 'validation_failed'],
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'validation_failed'],
  [HttpStatus.PAYMENT_REQUIRED, 'payment_required'],
  [HttpStatus.TOO_MANY_REQUESTS, 'rate_limited'],
  [HttpStatus.SERVICE_UNAVAILABLE, 'service_unavailable'],
]);

/** What a client is told when the cause must not be disclosed. */
const OPAQUE_MESSAGE = 'An unexpected error occurred.';

/**
 * The envelope Terminus produces, `{ status, info, error, details }`.
 *
 * A failing `/health/ready` must answer with *this*, not with `ErrorEnvelope`:
 * the kubelet only reads the status code, but every dashboard and every person
 * debugging a rolling deploy reads `details` to see which store is down. Losing
 * that to the generic error mapping would make a readiness failure say only
 * "service_unavailable".
 */
export interface HealthEnvelope {
  status: string;
  info: Record<string, { status: string }>;
  error: Record<string, { status: string }>;
  details: Record<string, { status: string }>;
}

function isIndicatorMap(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Recognises a Terminus health result inside a 503, by its four-key shape.
 *
 * Exported so the redaction it performs is asserted directly — the thing that
 * must not regress is that an indicator's failure *message* never reaches a
 * public endpoint, and that is easier to state as a unit than to provoke by
 * taking a store down mid-suite.
 */
export function healthCheckPayload(exception: unknown): HealthEnvelope | undefined {
  if (!(exception instanceof HttpException)) return undefined;
  if (exception.getStatus() !== HttpStatus.SERVICE_UNAVAILABLE) return undefined;

  const payload = exception.getResponse();
  if (typeof payload !== 'object' || payload === null) return undefined;

  const { status, info, error, details } = payload as Record<string, unknown>;
  if (typeof status !== 'string') return undefined;
  if (!isIndicatorMap(info) || !isIndicatorMap(error) || !isIndicatorMap(details)) return undefined;

  return {
    status,
    info: statusesOnly(info),
    error: statusesOnly(error),
    details: statusesOnly(details),
  };
}

/**
 * Keeps each indicator's `status` and drops everything else.
 *
 * `/health/ready` is `@Public()` — the kubelet carries no bearer token — so
 * whatever it returns is readable by anyone who can reach the ingress. An
 * indicator's failure message is the driver's, and a driver says things like
 * `connect ECONNREFUSED 10.0.3.14:5432`. Which store is down is the operational
 * fact worth publishing; why it is down belongs in the log line this filter
 * writes alongside.
 */
function statusesOnly(indicators: Record<string, unknown>): Record<string, { status: string }> {
  const result: Record<string, { status: string }> = {};
  for (const [key, value] of Object.entries(indicators)) {
    const status =
      typeof value === 'object' &&
      value !== null &&
      typeof (value as { status?: unknown }).status === 'string'
        ? (value as { status: string }).status
        : 'down';
    result[key] = { status };
  }
  return result;
}

interface Mapped {
  status: number;
  code: ErrorCode;
  message: string;
  fieldErrors: FieldError[];
  /** 4xx only; see the header. Absent rather than empty when there is nothing. */
  details?: Record<string, unknown>;
}

/**
 * Nest's own keys in an `HttpException` payload, which are not `details`.
 *
 * `statusCode` and `error` restate the HTTP status the envelope already
 * carries, and `message` is the envelope's own field.
 */
const RESERVED_PAYLOAD_KEYS = new Set(['statusCode', 'error', 'message']);

/**
 * Everything a 4xx `HttpException` payload carries beyond Nest's own keys.
 *
 * Returns `undefined` rather than `{}` so an ordinary `new ForbiddenException(
 * 'no')` produces an envelope with no `details` at all, which is what the
 * schema's `.optional()` means.
 */
export function detailsOf(exception: HttpException): Record<string, unknown> | undefined {
  if (exception.getStatus() >= HttpStatus.INTERNAL_SERVER_ERROR) return undefined;

  const payload = exception.getResponse();
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return undefined;

  const details = Object.fromEntries(
    Object.entries(payload as Record<string, unknown>).filter(
      ([key, value]) => !RESERVED_PAYLOAD_KEYS.has(key) && value !== undefined,
    ),
  );
  return Object.keys(details).length === 0 ? undefined : details;
}

/** An HTTP status paired with the envelope to send at it. */
export interface ErrorResponse {
  status: number;
  body: ErrorEnvelope;
}

/**
 * Pull a human message out of a Nest `HttpException` payload without ever
 * returning the array-of-sentences shape Nest defaults to.
 */
function messageOf(exception: HttpException, fallback: string): string {
  const response = exception.getResponse();
  if (typeof response === 'string') return response;
  if (typeof response === 'object' && response !== null && 'message' in response) {
    const { message } = response as { message: unknown };
    if (typeof message === 'string') return message;
    if (Array.isArray(message) && typeof message[0] === 'string') return message[0];
  }
  return fallback;
}

/**
 * The status an Express middleware error is asking for.
 *
 * `body-parser`, `multer` and `cors` all throw `http-errors`-shaped objects —
 * a plain `Error` carrying a numeric `status` — and Nest's Express adapter maps
 * only `SyntaxError` and `URIError` (`ExpressAdapter#mapException`). Without
 * this, a request body one byte over the limit becomes a 500 and an
 * `error`-level "Unhandled exception", which pages someone for a client
 * mistake and hides the signal that somebody is probing with large bodies.
 *
 * Only 4xx is honoured. A middleware reporting a 5xx is still a fault of ours
 * and is treated as one.
 */
function clientStatusOf(exception: unknown): number | undefined {
  if (typeof exception !== 'object' || exception === null) return undefined;
  const { status, statusCode } = exception as { status?: unknown; statusCode?: unknown };
  const candidate = typeof status === 'number' ? status : statusCode;
  return typeof candidate === 'number' && candidate >= 400 && candidate <= 499
    ? candidate
    : undefined;
}

function map(exception: unknown): Mapped {
  // Structured field errors survive from the pipe (see ValidationFailedException).
  if (exception instanceof ValidationFailedException) {
    return {
      status: HttpStatus.BAD_REQUEST,
      code: 'validation_failed',
      message: 'Validation failed',
      fieldErrors: [...exception.fieldErrors],
    };
  }

  // A zod schema applied at a Nest boundary (Standard Schema), or thrown by a
  // service parsing an upstream payload.
  if (exception instanceof z.ZodError) {
    return {
      status: HttpStatus.BAD_REQUEST,
      code: 'validation_failed',
      message: 'Validation failed',
      fieldErrors: fieldErrorsFromZod(exception),
    };
  }

  // A 409 that means "your Idempotency-Key is being used for something else",
  // not "your write lost a race". Both are 409s, and clients branch on `code`.
  if (exception instanceof IdempotencyConflictException) {
    return {
      status: HttpStatus.CONFLICT,
      code: 'idempotency_conflict',
      message: exception.message,
      fieldErrors: [],
    };
  }

  if (exception instanceof ThrottlerException) {
    return {
      status: HttpStatus.TOO_MANY_REQUESTS,
      code: 'rate_limited',
      message: 'Too many requests. Try again shortly.',
      fieldErrors: [],
    };
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const code = CODE_BY_STATUS.get(status) ?? 'internal_error';
    const details = detailsOf(exception);
    return {
      status,
      // A 5xx HttpException is still ours to keep quiet about.
      message: status >= 500 ? OPAQUE_MESSAGE : messageOf(exception, exception.message),
      code,
      fieldErrors: [],
      ...(details === undefined ? {} : { details }),
    };
  }

  const middlewareStatus = clientStatusOf(exception);
  if (middlewareStatus !== undefined) {
    return {
      status: middlewareStatus,
      code: CODE_BY_STATUS.get(middlewareStatus) ?? 'validation_failed',
      message: exception instanceof Error ? exception.message : OPAQUE_MESSAGE,
      fieldErrors: [],
    };
  }

  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    code: 'internal_error',
    message: OPAQUE_MESSAGE,
    fieldErrors: [],
  };
}

/**
 * Turn any thrown value into the status and envelope to answer with.
 *
 * Exported because Nest mounts its own not-found handler *under* the global
 * prefix, so a request to a path outside `/api` never reaches this filter.
 * `bootstrap.ts` catches those with a terminal handler that calls this, rather
 * than letting Express answer them with its own HTML.
 */
export function toErrorResponse(exception: unknown, requestId?: string): ErrorResponse {
  const { status, code, message, fieldErrors, details } = map(exception);
  const envelope: ErrorEnvelope = {
    code,
    message,
    fieldErrors,
    ...(details === undefined ? {} : { details }),
    ...(requestId && { requestId }),
  };
  // Parsing our own response is cheap insurance that a code added to
  // ERROR_CODES but not to this filter cannot ship a malformed envelope.
  return { status, body: ErrorEnvelopeSchema.parse(envelope) };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request & { id?: string }>();
    const response = http.getResponse<Response>();

    const requestId = typeof request.id === 'string' ? request.id : undefined;

    // A failing readiness probe keeps Terminus's own envelope (see above). The
    // unredacted result — with each indicator's reason — goes to the log, where
    // it is correlated by request id and not world-readable.
    const health = healthCheckPayload(exception);
    if (health) {
      this.logger.warn(
        { health: (exception as HttpException).getResponse(), requestId },
        'Readiness check failed',
      );
      response.status(HttpStatus.SERVICE_UNAVAILABLE).json(health);
      return;
    }

    const { status, body } = toErrorResponse(exception, requestId);

    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      // The only place the real cause is recorded. `err` carries the stack;
      // pino's redaction paths keep any request body out of it.
      this.logger.error({ err: exception, requestId, path: request.url }, 'Unhandled exception');
    }

    response.status(status).json(body);
  }
}
