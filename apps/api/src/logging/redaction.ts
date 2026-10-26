/**
 * The log redaction paths (CLAUDE.md: "pino JSON logs with PII redaction").
 *
 * pino applies these at serialisation time, so a redacted value never reaches
 * the transport — which matters because the failure mode being defended
 * against is not a developer logging `user.email` on purpose, it is a whole
 * request body reaching an aggregator inside an error log.
 *
 * Kept in its own file, separate from the transport wiring, because this list
 * is the security control and it is unit-tested directly (`test/redaction.test.ts`).
 *
 * pino's path syntax: `a.b` is exact, `a[*].b` walks an array, and a leading
 * `*` matches any single top-level key. There is no recursive wildcard, so
 * sensitive keys are listed under each container they can appear in.
 */

/** Field names that must never be logged, wherever they appear in a payload. */
const SENSITIVE_KEYS = [
  // Identity and contact (PDD §15: column-encrypted PII).
  'email',
  'phone',
  'phoneNumber',
  'dateOfBirth',
  'nationalId',
  'ssn',
  // Credentials and one-time secrets.
  'password',
  'currentPassword',
  'newPassword',
  'otp',
  'code',
  'pin',
  'secret',
  'token',
  'accessToken',
  'refreshToken',
  'idToken',
  'apiKey',
  'inviteToken',
  // P91 · the public API: an OAuth client secret travels in a token request's
  // body (RFC 6749 §2.3.1), and an access token in its answer.
  'clientSecret',
  'client_secret',
  'access_token',
  // TASK-177 · Canva's OAuth (q1286): the refresh token in a token answer, and the
  // PKCE verifier in a token request — either one is a credential while it lives.
  'refresh_token',
  'code_verifier',
  'codeVerifier',
  // P91c · a provider's credential stored in the integration registry
  // (`PUT /admin/integrations/providers/:key/credential`). A webhook's signing
  // secret is `secret`, above.
  'credential',
  // P46 · the invitation link is `/i/{eventId}?t={token}` (PDD §8.4). One
  // letter is broad as a key name, and that is the right trade: a stray `t`
  // redacted in a log costs nothing, a spent-able invitation token in Loki
  // is a credential anybody with dashboard access can use.
  't',
  // Card-ish. No card data should ever reach us (Stripe Elements only), so
  // anything shaped like it in a log is already a bug — redact, then fix.
  'card',
  'cardNumber',
  'pan',
  'cvc',
  'cvv',
  'expiry',
  'iban',
  'accountNumber',
  'routingNumber',
] as const;

/**
 * The same names for the one place outside pino that sees a query string: the
 * OpenTelemetry HTTP instrumentation's `url.query` span attribute
 * (`telemetry/otel.ts`, `redactedQueryParamsServer`). Its match is exact and
 * case-sensitive, so each name is given as written and lower-cased.
 */
export const SENSITIVE_QUERY_PARAMS: readonly string[] = [
  ...new Set(SENSITIVE_KEYS.flatMap((key) => [key, key.toLowerCase()])),
];

/** Containers a payload can arrive in. `*` covers a top-level object of any name. */
const CONTAINERS = ['req.body', 'req.query', 'req.params', 'res.body', '*'] as const;

/**
 * The `redact.paths` list handed to pino.
 *
 * Headers are enumerated explicitly rather than redacting `req.headers`
 * wholesale: `user-agent`, `content-type` and the request id are worth keeping.
 */
export const REDACT_PATHS: readonly string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["proxy-authorization"]',
  'req.headers["x-api-key"]',
  'req.headers["x-jeiger-invite-token"]',
  // TASK-173 · a Meetup visitor's guest pass (q1275): a bearer credential for their answer.
  'req.headers["x-jeiger-guest-pass"]',
  // P81 · a restaurant kiosk's device token (`KioskGuard`).
  'req.headers["x-jeiger-kiosk-token"]',
  // P91 · a public API key (`ApiKeyGuard`).
  'req.headers["x-jeiger-api-key"]',
  // P58 · the game server's shared service secret (`ServiceTokenGuard`). Missing
  // until P94j: every heartbeat logged it in clear, found reading a live log.
  'req.headers["x-jeiger-service-token"]',
  // P101d · a Conversion API key's id (`ConversionsController`). Not the secret,
  // which never travels, but which key an organization signs with is still its own.
  'req.headers["x-jeiger-conversion-key"]',
  // P11 · a CAPTCHA token (`CaptchaGuard`), single-use but a credential while it
  // lives. Missing until TASK-109a2's ASVS re-run (7.1.1).
  'req.headers["x-captcha-token"]',
  'res.headers["set-cookie"]',
  ...CONTAINERS.flatMap((container) => SENSITIVE_KEYS.map((key) => `${container}.${key}`)),
];

/** What a redacted value is replaced with. */
export const REDACT_CENSOR = '[redacted]';

/**
 * The same sensitive names, lower-cased, for the one place pino's path syntax
 * cannot reach: **a secret inside a URL string**.
 *
 * `REDACT_PATHS` masks `req.query.password`, and it does. But pino-http's request
 * serialiser also logs `req.url`, and that is `/api/v1/search?q=x&password=hunter2`
 * — one string, so no path expression can touch the half of it that matters. Every
 * line therefore carried the query string in clear while the parsed copy beside it
 * read `[redacted]`, which looks exactly like working redaction.
 *
 * Found by `infra/observability/02-verify.sh --redaction`, which sends a known
 * secret through a real request and searches Loki for it (P40 · TASK-040).
 */
const SENSITIVE_NAMES: ReadonlySet<string> = new Set(
  SENSITIVE_KEYS.map((key) => key.toLowerCase()),
);

/**
 * `url` with the value of every sensitive query parameter replaced.
 *
 * Selective rather than dropping the query string wholesale, because `?q=coffee`
 * and `?cursor=…` are most of why a URL is worth logging — and because the two
 * halves of one request should agree: this redacts exactly the names
 * {@link REDACT_PATHS} redacts in `req.query`.
 *
 * The key is compared **decoded**, so `?p%61ssword=` does not slip past, and the
 * original encoding of everything kept is preserved untouched.
 */
export function redactUrl(url: string): string {
  const split = url.indexOf('?');
  if (split === -1) return url;

  const path = url.slice(0, split);
  const query = url.slice(split + 1);
  // A fragment cannot appear in a server-side request URL, so there is nothing
  // after the query to preserve.
  const redacted = query
    .split('&')
    .map((pair) => {
      const equals = pair.indexOf('=');
      if (equals === -1) return pair;
      const rawKey = pair.slice(0, equals);
      return SENSITIVE_NAMES.has(decodeKey(rawKey)) ? `${rawKey}=${REDACT_CENSOR}` : pair;
    })
    .join('&');

  return `${path}?${redacted}`;
}

/**
 * A query-string key, decoded and lower-cased for comparison.
 *
 * `decodeURIComponent` throws on a malformed escape (`%ZZ`), and a caller controls
 * this string — so a bad escape must not become a 500 in the logger. It falls back
 * to the raw key, which cannot match a sensitive name and is therefore kept.
 */
function decodeKey(rawKey: string): string {
  const plussed = rawKey.replaceAll('+', ' ');
  try {
    return decodeURIComponent(plussed).toLowerCase();
  } catch {
    return plussed.toLowerCase();
  }
}
