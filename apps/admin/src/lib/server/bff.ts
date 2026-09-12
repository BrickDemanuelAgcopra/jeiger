import 'server-only';

/**
 * The shared shape of a BFF route handler.
 *
 * The handlers do the same four things — check CSRF, read the body, call the
 * API, mirror the failure — and doing them four times each is how one of them
 * ends up missing the CSRF check. This module is that sequence, once.
 *
 * ## A BFF response never carries a token
 *
 * `POST /api/auth/login` answers `{ operator }`, not `{ operator, tokens }`.
 * The tokens went into `Set-Cookie` headers inside `writeSession` and were
 * dropped. That is why the browser can never hold one: there is no code path
 * that returns it.
 *
 * ## A failure is mirrored, not translated
 *
 * The API's `ErrorEnvelope` is already a shared contract, so it is passed
 * through with its status intact — a 403 from `@RequiresPermission` keeps its
 * code, and a 422 keeps its `fieldErrors` so a form can attach them to
 * controls. Rewriting them here would be a second error vocabulary for the same
 * failures.
 */

import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import type { ErrorEnvelope } from '@jeiger/contracts';

import { ApiError, type ForwardedHeaders } from '@/lib/server/api-client';
import { assertCsrfRequest, assertSameOrigin, CsrfError } from '@/lib/server/csrf';

/** What the API's throttler and audit trail need to see the real client. */
export function forwardedFrom(request: Request): ForwardedHeaders {
  return {
    userAgent: request.headers.get('user-agent') ?? undefined,
    // The ingress sets this; passing our own hop through unchanged is what lets
    // the API rate-limit by client rather than by this pod — and what puts the
    // operator's own address, rather than the console's, on an audit row.
    forwardedFor: request.headers.get('x-forwarded-for') ?? undefined,
    acceptLanguage: request.headers.get('accept-language') ?? undefined,
  };
}

/**
 * The same, for a Server Component or a Server Action, which has no `Request`.
 *
 * `headers()` is the inbound request's headers, so this is the identical set —
 * it exists because the two contexts reach them differently, not because they
 * forward anything different.
 */
export async function forwardedFromHeaders(): Promise<ForwardedHeaders> {
  const inbound = await headers();

  return {
    userAgent: inbound.get('user-agent') ?? undefined,
    forwardedFor: inbound.get('x-forwarded-for') ?? undefined,
    acceptLanguage: inbound.get('accept-language') ?? undefined,
  };
}

/**
 * Run a mutating BFF handler with both CSRF gates in front of it.
 *
 * `assertSameOrigin` and `assertCsrfRequest` are independent: the first catches
 * a request from another origin, the second one that could not read the cookie.
 * Either alone has a gap, and both are cheap.
 */
export async function guarded(
  request: Request,
  handler: () => Promise<NextResponse>,
): Promise<NextResponse> {
  try {
    await assertSameOrigin();
    await assertCsrfRequest(request);
    return await handler();
  } catch (error) {
    return errorResponse(error);
  }
}

/** Run a read-only BFF handler, which needs no CSRF token. */
export async function unguarded(handler: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await handler();
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * Turn whatever went wrong into the shared envelope.
 *
 * An unrecognised throw becomes a bare 500 with no detail: an exception message
 * from this process can name an internal host or a file path, and a BFF
 * response goes straight to a browser.
 */
export function errorResponse(error: unknown): NextResponse {
  if (error instanceof CsrfError) {
    return envelopeResponse(403, {
      code: 'forbidden',
      message: error.message,
      fieldErrors: [],
    });
  }

  if (error instanceof ApiError) {
    return envelopeResponse(error.status, error.envelope);
  }

  return envelopeResponse(500, {
    code: 'internal_error',
    message: 'Something went wrong. Please try again.',
    fieldErrors: [],
  });
}

export function envelopeResponse(status: number, envelope: ErrorEnvelope): NextResponse {
  return NextResponse.json(envelope, {
    status,
    // A failed auth response must never be cached by an intermediary — the
    // reason is obvious for a 401 and just as real for a 429.
    headers: { 'Cache-Control': 'no-store' },
  });
}

/** Parse a JSON body, or throw the same validation envelope the API would. */
export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ApiError(400, {
      code: 'validation_failed',
      message: 'That request could not be read.',
      fieldErrors: [],
    });
  }
}
