import 'server-only';

/**
 * The only code in `apps/admin` that talks to `apps/api`.
 *
 * Everything goes through here — Server Components, Server Actions and BFF
 * route handlers alike — for three reasons:
 *
 * 1. **The browser never holds a token.** The access token lives in an
 *    `HttpOnly` cookie; this module is where it is read and turned into an
 *    `Authorization` header. A component that wanted to call the API from the
 *    client would have to add a BFF route, which is a visible change in a diff.
 * 2. **One error shape.** `ErrorEnvelopeSchema` is already a shared contract,
 *    so a 403 from `@RequiresPermission` reaches a screen as a `code` it can
 *    branch on rather than as a thrown string somebody has to re-parse.
 * 3. **One place to be careful.** Timeouts, the internal base URL, and the rule
 *    that a response body is *parsed* rather than cast all live here.
 *
 * ## `API_INTERNAL_URL`, not `NEXT_PUBLIC_API_URL`
 *
 * Server-side calls go over the cluster network to `api-core` directly, which
 * keeps them off the public ingress and means a server render does not depend
 * on the app's own hostname resolving from inside the pod.
 *
 * ## `rawBody` is for one route
 *
 * Until P90c this console uploaded nothing. The CMS is the one place an
 * operator publishes media — a page's image block, a home-page band's picture
 * — so `rawBody` carries a multipart body to `POST /media`, the API's one
 * multipart route, and `app/api/media/route.ts` is its only caller. It forwards
 * the browser's bytes untouched: `MED-1` decides what a file is from its magic
 * bytes, in the API, and nothing here looks at them.
 */

import { ErrorEnvelopeSchema, type ErrorEnvelope, type FieldError } from '@jeiger/contracts';

import { apiBaseUrl } from '@/lib/server/env';

/** A read that outlives this is a page the operator has already abandoned. */
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * The bound for anything that hashes or verifies a password.
 *
 * Argon2id is **deliberately** expensive — that is the security control — and
 * on a loaded machine a credential call measured just under ten seconds against
 * the local stack, which the default timeout aborted. Twenty seconds is past
 * what anyone enjoys waiting and well short of a request the operator has
 * abandoned.
 */
export const CREDENTIAL_TIMEOUT_MS = 20_000;

/**
 * A failed API call, carrying the envelope rather than a string.
 *
 * `status` is kept alongside `code` because the two answer different questions:
 * a caller branches on `code`, and a BFF route mirrors `status` back to the
 * browser so a 429 stays a 429.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly envelope: ErrorEnvelope,
  ) {
    super(envelope.message);
    this.name = 'ApiError';
  }

  get code(): ErrorEnvelope['code'] {
    return this.envelope.code;
  }

  get fieldErrors(): readonly FieldError[] {
    return this.envelope.fieldErrors;
  }
}

export interface ApiRequest {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly body?: unknown;
  /** A multipart body sent as it is — `POST /media` only (see the header). */
  readonly rawBody?: FormData | undefined;
  /** The caller's access token, when the route needs one. */
  readonly accessToken?: string | undefined;
  /** Forwarded so the API's throttler and audit trail see the real client. */
  readonly forward?: ForwardedHeaders | undefined;
  readonly timeoutMs?: number;
  /** Sent as `Idempotency-Key` — required by the API on payment and invitation routes. */
  readonly idempotencyKey?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * What a BFF route or an action passes through from the browser's request.
 *
 * Deliberately a closed set, and shorter than the consumer app's: no geo
 * headers, because nothing this console calls is region-resolved — an admin
 * route answers the same way from anywhere, which is the point of `scope_id
 * NULL` meaning every scope.
 *
 * Forwarding the whole header bag would hand the API a `Cookie` header
 * containing this app's own session cookies, which it has no business seeing
 * and which would be logged.
 */
export interface ForwardedHeaders {
  readonly userAgent?: string | undefined;
  readonly forwardedFor?: string | undefined;
  readonly acceptLanguage?: string | undefined;
}

/**
 * Call the API and parse the result.
 *
 * @throws ApiError on any non-2xx, and on a transport failure — which is
 * reported as `service_unavailable` rather than leaking the Node error text,
 * because that text names internal hostnames.
 */
export async function apiFetch<T>(request: ApiRequest): Promise<T> {
  const response = await rawApiFetch(request);
  const payload = await readJson(response);

  if (!response.ok) throw new ApiError(response.status, toEnvelope(payload, response.status));
  return payload as T;
}

/**
 * The same call, without parsing the success body.
 *
 * The BFF routes use this: they need the `Set-Cookie` decision and the status,
 * and several API routes answer `204`.
 */
export async function rawApiFetch(request: ApiRequest): Promise<Response> {
  const {
    method = 'GET',
    path,
    body,
    rawBody,
    accessToken,
    forward,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    idempotencyKey,
    signal,
  } = request;

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined && rawBody === undefined) headers['Content-Type'] = 'application/json';
  if (accessToken !== undefined) headers['Authorization'] = `Bearer ${accessToken}`;
  if (idempotencyKey !== undefined) headers['Idempotency-Key'] = idempotencyKey;
  if (forward?.userAgent !== undefined) headers['User-Agent'] = forward.userAgent;
  if (forward?.forwardedFor !== undefined) headers['X-Forwarded-For'] = forward.forwardedFor;
  if (forward?.acceptLanguage !== undefined) headers['Accept-Language'] = forward.acceptLanguage;

  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);

  try {
    return await fetch(`${apiBaseUrl()}${path}`, {
      method,
      headers,
      // A `FormData` body sets its own multipart boundary, so no Content-Type.
      ...(rawBody === undefined
        ? body === undefined
          ? {}
          : { body: JSON.stringify(body) }
        : { body: rawBody }),
      signal: combined,
      /*
       * Never cached by Next's fetch layer.
       *
       * This is stronger than the consumer app's version of the same rule. A
       * console that showed a cached flag state after somebody toggled it would
       * make an operator toggle it again, and a cached audit page would hide the
       * row that was just written. Every call from here is a fact about *now*.
       */
      cache: 'no-store',
    });
  } catch (error) {
    throw new ApiError(503, {
      code: 'service_unavailable',
      message: 'JEIGER could not be reached. Please try again.',
      fieldErrors: [],
      ...(error instanceof Error && error.name === 'TimeoutError'
        ? { details: { reason: 'timeout' } }
        : {}),
    });
  }
}

async function readJson(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined;
  const text = await response.text();
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Coerce whatever came back into the shared envelope.
 *
 * A body that does not parse means something between here and the API answered
 * — an ingress, a proxy, a crash page. Inventing an envelope from the status is
 * better than throwing a parse error, because the caller's job is to show the
 * operator something either way.
 */
function toEnvelope(payload: unknown, status: number): ErrorEnvelope {
  const parsed = ErrorEnvelopeSchema.safeParse(payload);
  if (parsed.success) return parsed.data;

  return {
    code: codeForStatus(status),
    message: messageForStatus(status),
    fieldErrors: [],
  };
}

function codeForStatus(status: number): ErrorEnvelope['code'] {
  if (status === 401) return 'unauthenticated';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 422) return 'validation_failed';
  if (status === 429) return 'rate_limited';
  return 'internal_error';
}

/**
 * Copy for a failure the API did not describe.
 *
 * Never the status text and never an upstream body: both can name internal
 * hosts, and neither tells the person reading it what to do.
 */
function messageForStatus(status: number): string {
  if (status === 401) return 'Please sign in again.';
  if (status === 403) return 'You do not hold the permission that route requires.';
  if (status === 404) return 'That could not be found.';
  if (status === 429) return 'Too many attempts. Please wait a moment.';
  return 'Something went wrong. Please try again.';
}
