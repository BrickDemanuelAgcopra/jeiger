/**
 * The unauthenticated half of the API client: one `fetch`, one error shape.
 *
 * Split from `client.ts` for a reason that is structural rather than tidy.
 * `client.ts` attaches a bearer token and, on a 401, refreshes it — and the
 * refresh is itself an HTTP call. If the two lived together, the refresh would
 * import the thing that triggers refreshes. So the layering is:
 *
 * ```
 * http.ts          bytes, status, ErrorEnvelope        (knows nothing about sessions)
 *   ↑
 * session/refresh.ts   POST /auth/refresh, single-flight
 *   ↑
 * api/client.ts    bearer token, retry-once-after-refresh
 * ```
 *
 * ## The response is parsed, not cast
 *
 * `apps/web`'s client makes the same point: a screen renders from these fields
 * without a second look, so a field the API stopped sending has to fail *here*,
 * where the caller can show "could not load", rather than three components
 * deeper as `undefined.name`. Callers pass the zod schema from
 * `@jeiger/contracts` and get a parsed value or an {@link ApiError}.
 *
 * ## Why not a generated client
 *
 * The API publishes OpenAPI in development and staging only (CLAUDE.md,
 * Backend), so a generated client would be built from a document that does not
 * exist in production and would drift silently. `@jeiger/contracts` is the
 * shared source both ends already validate against.
 */

import {
  BRAND_HEADER,
  ErrorEnvelopeSchema,
  type ErrorEnvelope,
  type FieldError,
} from '@jeiger/contracts';
import type { StandardSchemaV1 } from '@jeiger/contracts';

import { apiBaseUrl, buildBrand } from '../env';

/**
 * A read that outlives this is a screen the user has already left.
 *
 * Shorter than `apps/web`'s ten seconds, deliberately: a phone on a slow
 * connection needs the *spinner* to end, and the retry is a pull-to-refresh
 * away. Anything longer reads as a frozen app.
 */
export const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * The bound for anything that hashes or verifies a password.
 *
 * Argon2id is deliberately expensive — that is the security control — and
 * `apps/web` measured `POST /auth/register` just under ten seconds against a
 * loaded local stack. Its comment names the failure mode this exists to avoid:
 * the API completes the registration while the client shows a generic error and
 * no session, and the retry then fails with "already registered".
 */
export const CREDENTIAL_TIMEOUT_MS = 25_000;

/** A failed API call, carrying the envelope rather than a string. */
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

  /**
   * `can()`'s deny reason, when the API refused on the PDD §6 pipeline.
   *
   * `flag` · `geo` · `mode` · `plan` · `role` · `quota`. A screen branches on
   * this to choose between hiding a control and offering an upgrade — never on
   * a plan name, which CLAUDE.md forbids in client code.
   */
  get denyReason(): string | undefined {
    const reason = this.envelope.details?.['reason'];
    return typeof reason === 'string' ? reason : undefined;
  }

  /** True when the caller's access token was rejected. */
  get isUnauthorized(): boolean {
    return this.status === 401;
  }
}

/**
 * A transport failure — no answer at all.
 *
 * Distinct from an `ApiError` because the two produce different screens: an
 * `ApiError` has something to say ("that email is already registered"), and
 * this one means "you are offline or the server is unreachable", which is a
 * retry affordance rather than a message. The underlying error text is
 * deliberately not surfaced: on Android it names internal hostnames.
 */
export class NetworkError extends Error {
  constructor(cause?: unknown) {
    super('Could not reach JEIGER. Check your connection and try again.');
    this.name = 'NetworkError';
    this.cause = cause;
  }
}

export interface HttpRequest {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly body?: unknown;
  /**
   * Multipart, for `POST /media` — the one route that is not JSON (`MED-1`).
   *
   * `FormData` rather than the DOM's `BodyInit`: React Native's types do not
   * ship `BodyInit`, and the only non-JSON body this app sends is a file. The
   * `Content-Type` header is deliberately left for `fetch` to set, because it
   * carries the multipart boundary and one this app invented would not match
   * the body.
   */
  readonly rawBody?: FormData;
  readonly accessToken?: string | undefined;
  /** Sent as `Idempotency-Key`; required by the API on payment and invitation routes. */
  readonly idempotencyKey?: string | undefined;
  /**
   * Sent as `x-jeiger-platform` — the platform an analytics event is recorded
   * against (P89 · `ANA-1`), and the one a sponsored card or a CMS item may be
   * targeted at (TASK-094h; PRD §12 q505). A named field rather than a header
   * bag, so a caller cannot smuggle an arbitrary header onto an API call.
   * `lib/platform.ts`' `clientPlatform()` is the only value anybody passes.
   */
  readonly platform?: 'ios' | 'android' | undefined;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal | undefined;
}

/**
 * A signal that aborts after `timeoutMs`, or as soon as `caller` does.
 *
 * ## Why this is hand-rolled rather than `AbortSignal.timeout`
 *
 * **`AbortSignal.timeout` and `AbortSignal.any` do not exist on this runtime.**
 * React Native installs `AbortSignal` from the `abort-controller@3.0.0`
 * polyfill (`Libraries/Core/setUpXHR.js`), which ships the instance side only —
 * no statics beyond the constructor. React Native 0.87 replaced that polyfill
 * with its own `src/private/webapis/dom/abort-api/AbortSignal`, which *does*
 * have both, and added the corresponding `static` declarations to its types;
 * Expo SDK 57 bundles 0.86.3, which does not.
 *
 * So the two calls type-check against a newer React Native and throw
 * `TypeError: AbortSignal.timeout is not a function` on the one that actually
 * ships — on *every* request, which is an app that cannot reach the API at all.
 * This is the whole reason the versions in `package.json` are pinned to the
 * SDK's `bundledNativeModules.json` rather than to the registry's latest.
 *
 * Revisit when Expo bundles React Native ≥ 0.87: the two statics are then real
 * and this helper is three lines of standard library.
 *
 * ## No abort reason, either
 *
 * The same polyfill's `abort()` takes no argument and its signal has no
 * `reason` — it sets a flag and dispatches `{type: 'abort'}`. So which of the
 * two causes fired cannot be read off the signal, and `expired()` reports it
 * instead: a request that ran out of time and one the screen cancelled on
 * unmount are both "no answer" to the caller, but only one of them is worth
 * looking into in a log.
 *
 * @returns the signal to pass to `fetch`, an `expired()` saying whether the
 * timer was what aborted it, and a `done()` the caller **must** invoke — an
 * uncancelled timer keeps a callback (and the closure around it) alive for the
 * full timeout after a request that finished in 40 ms, which on a feed that
 * refetches as it scrolls is a measurable leak.
 */
function deadline(
  timeoutMs: number,
  caller?: AbortSignal,
): { signal: AbortSignal; expired: () => boolean; done: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  /*
   * Forwarding the caller's abort rather than racing two signals: this is what
   * `AbortSignal.any` would do, and a screen that unmounts mid-request is the
   * common case, not the exotic one.
   */
  const forward = () => {
    controller.abort();
  };

  if (caller !== undefined) {
    if (caller.aborted) forward();
    else caller.addEventListener('abort', forward);
  }

  return {
    signal: controller.signal,
    expired: () => timedOut,
    done: () => {
      clearTimeout(timer);
      caller?.removeEventListener('abort', forward);
    },
  };
}

/**
 * The storefront this build is, as the API reads it: `x-jeiger-brand` with the
 * build's brand (`EXPO_PUBLIC_BRAND`), or nothing in JEIGER's own app
 * (TASK-107h · `MON-4`). On **every** call — a call without it is answered as
 * the core, and a brand account's token is refused there (ADR-170 §2) — so
 * {@link rawFetch} and the one `fetch` outside it (`lib/can.ts`'s entitlement
 * client) both send it, and a test holds every other module to calling neither
 * `fetch` nor this file's lower layer directly.
 */
export function storefrontHeaders(): Record<string, string> {
  const brand = buildBrand();
  return brand === null ? {} : { [BRAND_HEADER]: brand };
}

/**
 * Call the API. Returns the raw `Response`.
 *
 * @throws {NetworkError} when there was no answer.
 */
export async function rawFetch(request: HttpRequest): Promise<Response> {
  const {
    method = 'GET',
    path,
    body,
    rawBody,
    accessToken,
    idempotencyKey,
    platform,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal,
  } = request;

  if (body !== undefined && rawBody !== undefined) {
    throw new TypeError('An API request carries a JSON body or a raw body, never both.');
  }

  const headers: Record<string, string> = { Accept: 'application/json', ...storefrontHeaders() };
  // Never set for `rawBody`: `fetch` derives it from the body, and a multipart
  // Content-Type without the matching boundary is unparseable at the other end.
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken !== undefined) headers['Authorization'] = `Bearer ${accessToken}`;
  if (idempotencyKey !== undefined) headers['Idempotency-Key'] = idempotencyKey;
  if (platform !== undefined) headers['x-jeiger-platform'] = platform;

  const { signal: combined, expired, done } = deadline(timeoutMs, signal);

  try {
    return await fetch(`${apiBaseUrl()}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(rawBody === undefined ? {} : { body: rawBody }),
      signal: combined,
    });
  } catch (error) {
    throw new NetworkError(
      expired() ? new Error(`No answer within ${String(timeoutMs)}ms.`) : error,
    );
  } finally {
    done();
  }
}

/**
 * Call the API and parse the body against a schema.
 *
 * @param schema anything with a Standard Schema `~standard` validator — every
 * zod schema in `@jeiger/contracts` qualifies. Pass `undefined` for a `204`.
 * @throws {ApiError} on any non-2xx, and when the body does not match.
 */
export async function fetchJson<T>(
  request: HttpRequest,
  schema: StandardSchemaV1<unknown, T>,
): Promise<T> {
  const response = await rawFetch(request);
  const payload = await readJson(response);

  if (!response.ok) throw new ApiError(response.status, toEnvelope(payload, response.status));

  const result = schema['~standard'].validate(payload);
  // Every contract schema is synchronous; the async branch exists because the
  // Standard Schema signature allows it and silently returning a Promise as a
  // value would be a bug nobody could see.
  const validated = result instanceof Promise ? await result : result;

  if (validated.issues !== undefined) {
    throw new ApiError(
      response.status,
      toEnvelope(
        {
          code: 'internal_error',
          message: 'The server sent something this version of the app cannot read.',
          // `FieldErrorSchema`'s own shape — `path`, `code`, `message` — or the
          // envelope fails its own parse in `toEnvelope` and this message is
          // replaced by "That request could not be completed." (TASK-180: what
          // every card action showed after a good write). A Standard Schema
          // path segment may be `{ key }` rather than the key itself.
          fieldErrors: validated.issues.map((issue) => ({
            path: (issue.path ?? [])
              .map((segment) =>
                typeof segment === 'object' && segment !== null
                  ? String(segment.key)
                  : String(segment),
              )
              .join('.'),
            code: 'invalid_response',
            message: issue.message,
          })),
        },
        response.status,
      ),
    );
  }

  return validated.value;
}

/** A call whose success has no body — `204`, or a body nothing reads. */
export async function fetchVoid(request: HttpRequest): Promise<void> {
  const response = await rawFetch(request);
  if (response.ok) return;

  throw new ApiError(response.status, toEnvelope(await readJson(response), response.status));
}

/**
 * Read a JSON body, tolerating one that is not JSON.
 *
 * A 502 from an ingress is an HTML page, and a 204 has no body at all. Both
 * have to become an envelope rather than a parse exception, because the caller
 * is a screen that needs something to show.
 */
async function readJson(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => '');
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Whatever the server sent, as the shared error envelope. */
function toEnvelope(payload: unknown, status: number): ErrorEnvelope {
  const parsed = ErrorEnvelopeSchema.safeParse(payload);
  if (parsed.success) return parsed.data;

  return {
    // `validation_failed` rather than a generic 4xx code: `ERROR_CODES` has no
    // `bad_request`, and this branch is only reached when the server sent
    // something that was not an envelope at all.
    code: status >= 500 ? 'internal_error' : 'validation_failed',
    message:
      status >= 500
        ? 'JEIGER had a problem. Try again in a moment.'
        : 'That request could not be completed.',
    fieldErrors: [],
  };
}
