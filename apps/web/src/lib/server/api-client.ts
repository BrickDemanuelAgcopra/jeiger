import 'server-only';

/**
 * The only code in `apps/web` that talks to `apps/api`.
 *
 * Everything goes through here — Server Components, Server Actions and BFF
 * route handlers alike — for three reasons:
 *
 * 1. **The browser never holds a token.** The access token lives in an
 *    `HttpOnly` cookie; this module is where it is read and turned into an
 *    `Authorization` header. A component that wanted to call the API from the
 *    client would have to add a BFF route, which is a visible change in a diff.
 * 2. **One error shape.** `ErrorEnvelopeSchema` is already a shared contract
 *    (`@jeiger/contracts`), so a 422 from the API reaches a form as
 *    `fieldErrors` rather than as a thrown string somebody has to re-parse.
 * 3. **One place to be careful.** Timeouts, the internal base URL, and the rule
 *    that a response body is *parsed* rather than cast all live here.
 *
 * ## `API_INTERNAL_URL`, not `NEXT_PUBLIC_API_URL`
 *
 * Server-side calls go over the cluster network to `api-core` directly
 * (`http://api-core:3001` in the compose file), which keeps them off the public
 * ingress and means a server render does not depend on the app's own hostname
 * resolving from inside the pod.
 */

import { ErrorEnvelopeSchema, type ErrorEnvelope, type FieldError } from '@jeiger/contracts';

import { apiBaseUrl } from '@/lib/server/env';

/** A read that outlives this is a page the user has already abandoned. */
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * The bound for anything that hashes or verifies a password.
 *
 * Argon2id is **deliberately** expensive — that is the security control — and
 * on a loaded machine `POST /auth/register` measured just under ten seconds
 * against the local stack. The default timeout aborted it, and the failure mode
 * is the worst available: the API completed the registration and logged
 * `registered user …`, while the browser showed a generic error and no session.
 * A retry then fails with "already registered", so the account exists and its
 * owner cannot reach it.
 *
 * So credential operations get their own, longer bound. Twenty seconds is past
 * what anyone enjoys waiting and well short of a request the user has
 * abandoned; the real fix for a slow hash is fewer Argon2 rounds or more CPU,
 * neither of which is this module's decision.
 */
export const CREDENTIAL_TIMEOUT_MS = 20_000;

/**
 * A failed API call, carrying the envelope rather than a string.
 *
 * `status` is kept alongside `code` because the two answer different questions:
 * a caller branches on `code`, and the BFF mirrors `status` back to the browser
 * so a 429 stays a 429.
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

  /** `can()`'s deny reason, when the API refused on the entitlement pipeline. */
  get denyReason(): string | undefined {
    const reason = this.envelope.details?.['reason'];
    return typeof reason === 'string' ? reason : undefined;
  }
}

export interface ApiRequest {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly body?: unknown;
  /**
   * A body to forward untouched, for the one route that is not JSON.
   *
   * `POST /media` is `multipart/form-data` (`MED-1`: the file's **magic bytes**
   * decide what it is), and re-encoding a file through this app to satisfy a
   * JSON contract would mean base64 in memory for every upload. So the BFF
   * route streams the browser's own `FormData` straight through, and the
   * `Content-Type` header — which carries the multipart boundary — is left for
   * `fetch` to set, because a boundary this app invented would not match the
   * body the browser produced.
   *
   * Mutually exclusive with `body`, which is asserted rather than documented:
   * sending both would silently send one.
   */
  readonly rawBody?: BodyInit;
  /** The caller's access token, when the route needs one. */
  readonly accessToken?: string | undefined;
  /** Forwarded so the API's throttler and audit trail see the real client. */
  readonly forward?: ForwardedHeaders | undefined;
  readonly timeoutMs?: number;
  /** Sent as `Idempotency-Key` — required by the API on payment and invitation routes. */
  readonly idempotencyKey?: string | undefined;
  /**
   * Sent as `x-jeiger-platform` — the platform an analytics event is recorded
   * against (P89 · `ANA-1`). A named field, never a header bag.
   */
  readonly platform?: 'web' | undefined;
  /**
   * Sent as `x-jeiger-guest-pass` — a Meetup visitor's guest pass (TASK-173 ·
   * q1275), read from its `HttpOnly` cookie by the server and never shown to
   * script. A named field, never a header bag.
   */
  readonly guestPass?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * What the BFF passes through from the browser's request.
 *
 * Deliberately a closed set. Forwarding the whole header bag would hand the API
 * a `Cookie` header containing this app's own session cookies, which it has no
 * business seeing and which would be logged.
 */
export interface ForwardedHeaders {
  readonly userAgent?: string | undefined;
  readonly forwardedFor?: string | undefined;
  readonly acceptLanguage?: string | undefined;
  /**
   * The edge's geolocation headers, verbatim.
   *
   * `GeoContextMiddleware` "reads headers and nothing else", and what it reads
   * is named by `geo.ip_headers` — Cloudflare's set by default. Without them
   * every call from this app arrives with no country, and PDD §6's step 2 and
   * `PROF-3`'s region rules both **fail closed**: a field restricted to a
   * country is hidden from everyone, and `opening_moves` — required in Canada —
   * is required everywhere.
   *
   * Passed as a map rather than as named fields because the *names* are a
   * config row on the API side. A deployment behind a different edge changes
   * that row; this app forwards whatever of the catalogued default set the
   * request carried, and a header that is not there is simply absent.
   */
  readonly geo?: Readonly<Record<string, string>> | undefined;
  /**
   * The hostname the browser addressed (TASK-107g · `MON-4`), sent as
   * `X-Forwarded-Host`.
   *
   * `BrandContextMiddleware` decides which white-label brand a request is for
   * from `request.hostname`, which honours `X-Forwarded-Host` from the one hop
   * `trust proxy` admits — and this server is that hop, calling `api-core`
   * directly over `API_INTERNAL_URL`. Without it every call from a brand's
   * domain arrives under the API's own hostname: the brand's pages draw the
   * core's look, and a brand account's session is refused as another brand's
   * (ADR-170 §2). Only a hostname that could be a brand domain is sent
   * (`brandHostOf`); the API alone knows whether it is one.
   */
  readonly host?: string | undefined;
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
    platform,
    guestPass,
    signal,
  } = request;

  if (body !== undefined && rawBody !== undefined) {
    throw new TypeError('An API request carries a JSON body or a raw body, never both.');
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  // Never set for `rawBody`: `fetch` derives it from the body, and a multipart
  // Content-Type without the matching boundary is unparseable at the other end.
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken !== undefined) headers['Authorization'] = `Bearer ${accessToken}`;
  if (idempotencyKey !== undefined) headers['Idempotency-Key'] = idempotencyKey;
  if (platform !== undefined) headers['x-jeiger-platform'] = platform;
  if (guestPass !== undefined) headers['x-jeiger-guest-pass'] = guestPass;
  if (forward?.userAgent !== undefined) headers['User-Agent'] = forward.userAgent;
  if (forward?.forwardedFor !== undefined) headers['X-Forwarded-For'] = forward.forwardedFor;
  if (forward?.acceptLanguage !== undefined) headers['Accept-Language'] = forward.acceptLanguage;
  for (const [name, value] of Object.entries(forward?.geo ?? {})) headers[name] = value;
  if (forward?.host !== undefined) headers['X-Forwarded-Host'] = forward.host;

  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);

  try {
    return await fetch(`${apiBaseUrl()}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(rawBody === undefined ? {} : { body: rawBody }),
      signal: combined,
      /*
       * Never cached by Next's fetch layer. Every call through here is either
       * personalised or a mutation; the cached reads are in `cached.ts` and go
       * through a `"use cache"` scope that states its own lifetime.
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
 * user something either way.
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
  if (status >= 500) return 'internal_error';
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
  if (status === 403) return 'You do not have access to that.';
  if (status === 404) return 'That could not be found.';
  if (status === 429) return 'Too many attempts. Please wait a moment.';
  return 'Something went wrong. Please try again.';
}
