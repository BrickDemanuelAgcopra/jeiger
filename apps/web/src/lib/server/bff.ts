import 'server-only';

/**
 * The shared shape of a BFF route handler.
 *
 * Five handlers do the same four things — check CSRF, read the body, call the
 * API, mirror the failure — and doing them four times each is how one of them
 * ends up missing the CSRF check. This module is that sequence, once.
 *
 * ## A BFF response never carries a token
 *
 * `POST /api/auth/login` answers `{ user }`, not `{ user, tokens }`. The tokens
 * went into `Set-Cookie` headers inside `writeSession` and were dropped. That is
 * why the browser can never hold one: there is no code path that returns it.
 *
 * ## A failure is mirrored, not translated
 *
 * The API's `ErrorEnvelope` is already a shared contract, so it is passed
 * through with its status intact — a 429 stays a 429 with its `retryAfter`
 * detail, and a 422 keeps its `fieldErrors` so a form can attach them to
 * controls. Rewriting them here would be a second error vocabulary for the same
 * failures.
 */

import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import type { ErrorEnvelope } from '@jeiger/contracts';

import { brandHostOf } from '@/lib/brand-view';
import { ApiError } from '@/lib/server/api-client';
import { assertCsrfRequest, assertSameOrigin, CsrfError } from '@/lib/server/csrf';
import type { ForwardedHeaders } from '@/lib/server/api-client';

/**
 * The default `geo.ip_headers` names, which is what an unconfigured deployment
 * behind Cloudflare sends.
 *
 * Stated here as well as in the API's config catalogue, and the duplication is
 * deliberate: these are *header names on an inbound request*, which this app
 * has to know before it can ask the API anything, and reading the API's config
 * to learn what to forward to the API would be circular. A deployment behind a
 * different edge changes the config row and adds its names here — recorded in
 * PRD §12 as the one place the two lists have to be kept in step.
 */
const GEO_HEADERS: readonly string[] = [
  'cf-ipcountry',
  'cf-region-code',
  'cf-ipcity',
  'cf-iplatitude',
  'cf-iplongitude',
];

/** What the API's throttler and audit trail need to see the real client. */
export function forwardedFrom(request: Request): ForwardedHeaders {
  const geo: Record<string, string> = {};
  for (const name of GEO_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null && value.length > 0) geo[name] = value;
  }

  return {
    userAgent: request.headers.get('user-agent') ?? undefined,
    // The ingress sets this; passing our own hop through unchanged is what lets
    // the API rate-limit by client rather than by this pod.
    forwardedFor: request.headers.get('x-forwarded-for') ?? undefined,
    acceptLanguage: request.headers.get('accept-language') ?? undefined,
    // Without these the API sees no country, and every region rule fails
    // closed. See `ForwardedHeaders.geo`.
    ...(Object.keys(geo).length === 0 ? {} : { geo }),
    // TASK-107g: which storefront this is. See `ForwardedHeaders.host`.
    ...hostOf(request.headers.get('host')),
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
  const geo: Record<string, string> = {};
  for (const name of GEO_HEADERS) {
    const value = inbound.get(name);
    if (value !== null && value.length > 0) geo[name] = value;
  }

  return {
    userAgent: inbound.get('user-agent') ?? undefined,
    forwardedFor: inbound.get('x-forwarded-for') ?? undefined,
    acceptLanguage: inbound.get('accept-language') ?? undefined,
    ...(Object.keys(geo).length === 0 ? {} : { geo }),
    ...hostOf(inbound.get('host')),
  };
}

/**
 * The hostname this request was addressed to, read **outside** any `"use
 * cache"` scope and passed into one as an argument (TASK-107g): a cached read
 * whose answer depends on the storefront — the brand's look, its flags, its
 * sign-in providers — is keyed on the host, and `headers()` inside a cache
 * scope fails the render even when the error is caught (`workStore.
 * invalidDynamicUsageError`, Next 16.4).
 */
export async function requestBrandHost(): Promise<string | null> {
  return brandHostOf((await headers()).get('host'));
}

/** What a cached read keyed on {@link requestBrandHost} forwards: the host, and nothing of the visitor. */
export function hostForward(host: string | null): ForwardedHeaders | undefined {
  return host === null ? undefined : { host };
}

/** The `host` field, present only when the request's `Host` could be a brand's domain. */
function hostOf(header: string | null): { host?: string } {
  const host = brandHostOf(header);
  return host === null ? {} : { host };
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
