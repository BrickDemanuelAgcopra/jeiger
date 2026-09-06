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
  'res.headers["set-cookie"]',
  ...CONTAINERS.flatMap((container) => SENSITIVE_KEYS.map((key) => `${container}.${key}`)),
];

/** What a redacted value is replaced with. */
export const REDACT_CENSOR = '[redacted]';
