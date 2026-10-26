/**
 * Operational constants for the `identity` module.
 *
 * Same line as `flags.constants.ts` and `config.constants.ts`: everything here
 * is a detail with no product meaning — a key prefix, a byte length, a
 * cryptographic label — or a security control that must not wait on a database
 * write. A *product* rule (how long a link lives, whether a country may
 * register, how short a password may be) is a `config` row, never a constant.
 */

/*
 * ---------------------------------------------------------------------------
 * Cryptography
 * ---------------------------------------------------------------------------
 */

/**
 * HKDF labels. One key file, several purposes, and each purpose gets a subkey
 * that cannot do the others' job — so the deterministic blind index can never
 * decrypt a column, and an IP hash can never be used to forge one.
 *
 * The strings are part of the on-disk format: changing one makes every existing
 * ciphertext undecryptable and every existing blind index a miss. They are
 * versioned so a future rotation can introduce `v2` alongside `v1`.
 */
export const HKDF_INFO = {
  encryption: 'jeiger:pii:encryption:v1',
  blindIndex: 'jeiger:pii:blind-index:v1',
  ipHash: 'jeiger:pii:ip-hash:v1',
  deviceHash: 'jeiger:pii:device-hash:v1',
  /** P11: hashes the one-time code held in Redis, never the code itself. */
  otpHash: 'jeiger:otp:code-hash:v1',
} as const;

/** Every derived subkey is 32 bytes: AES-256 needs it and HMAC-SHA256 wants it. */
export const DERIVED_KEY_BYTES = 32;

/** The master key read from `PII_ENCRYPTION_KEY_PATH`, after decoding. */
export const MASTER_KEY_BYTES = 32;

/**
 * Envelope version, the first byte of every ciphertext.
 *
 * Present from the first row so that a future algorithm change is a decode
 * branch rather than an un-decryptable table: a column with no version marker
 * can only be migrated by guessing.
 */
export const PII_ENVELOPE_VERSION = 1;

/** AES-GCM nonce length. 96 bits is the only length GCM is specified for. */
export const PII_IV_BYTES = 12;

/** AES-GCM authentication tag length. */
export const PII_TAG_BYTES = 16;

/*
 * ---------------------------------------------------------------------------
 * Tokens
 * ---------------------------------------------------------------------------
 */

/**
 * Entropy in an opaque token — refresh, verification, reset.
 *
 * 32 bytes is 256 bits, which is not guessable by anything and is what the
 * SHA-256 that indexes it can distinguish anyway. Rendered base64url, so the
 * string is 43 characters and safe in a URL path, a query string and an email.
 */
export const OPAQUE_TOKEN_BYTES = 32;

/** JWT `alg`. Ed25519, per CLAUDE.md ("Ed25519 signing keys"). */
export const JWT_ALGORITHM = 'EdDSA';

/**
 * How many characters of the public key's SHA-256 become the `kid`.
 *
 * The whole digest would work; 22 base64url characters is 132 bits, far more
 * than enough to tell two keys apart, and short enough to read in a header
 * during an incident. Derived rather than assigned, so rotating a key needs no
 * registry — the new key announces its own id.
 */
export const KEY_ID_LENGTH = 22;

/*
 * ---------------------------------------------------------------------------
 * Redis
 * ---------------------------------------------------------------------------
 */

/**
 * Revocation marker prefix, versioned like the other caches so a format change
 * strands old entries to expire rather than needing a flush of an instance that
 * also holds quotas and the masonry seed.
 */
export const REVOCATION_PREFIX = 'auth:revoked:v1';

/**
 * One-time codes and their counters (PDD §5.1 assigns `otp_codes` to Redis).
 *
 * Four prefixes rather than one hash per challenge, because they expire on
 * different clocks and that is the whole reason they are separate keys:
 *
 * - `challenge` — the code, its attempt counter and its resend counter, under
 *   the challenge id. TTL is `auth.otp_expiry_minutes`, so an abandoned
 *   challenge disappears without anything sweeping it.
 * - `cooldown` — a presence marker between two sends of one challenge. TTL is
 *   `auth.otp_resend_cooldown_seconds`.
 * - `phone` / `ip` — fixed-window counters that outlive any single challenge,
 *   which is exactly what makes them a throttle rather than a per-challenge
 *   limit: starting a fresh challenge must not reset them (PDD §15, "OTP
 *   rate-limited per phone/IP").
 *
 * The phone counter is keyed by the **blind index**, never the number: Redis
 * has no column encryption, and a key named after a phone number is a phone
 * number in every RDB snapshot of that instance.
 */
export const OTP_PREFIX = {
  challenge: 'auth:otp:v1',
  cooldown: 'auth:otp:cooldown:v1',
  phone: 'auth:otp:phone:v1',
  ip: 'auth:otp:ip:v1',
  // TASK-173: an email code's per-address counter (the origin counter is shared).
  email: 'auth:otp:email:v1',
} as const;

/**
 * A social-login authorization request in flight (`AUTH-1`).
 *
 * Holds the PKCE verifier, the nonce and what the request was for, keyed by the
 * `state` handed to the browser. In Redis rather than a signed cookie because
 * the mobile clients complete this flow without a cookie jar, and because a
 * server-side record is what makes the state single-use: the callback deletes
 * it, so a replayed authorization response finds nothing.
 */
export const OAUTH_STATE_PREFIX = 'auth:oauth:state:v1';

/**
 * A login that is one factor short, and a WebAuthn challenge in flight
 * (`AUTH-4`).
 *
 * - `pending` — the *whole* pending login, under the `mfaToken`'s hash: which
 *   account, which request context, and what the client may answer with. In
 *   Redis rather than a signed cookie or a JWT because it has to be
 *   **single-use and revocable**, and a self-contained token is neither: a JWT
 *   the client replays is a JWT that works twice.
 * - `attempts` — the wrong-code counter for one pending login, an `INCR` for
 *   the reason `OtpStore`'s is (a read-modify-write turns a limit of five into
 *   however many requests fit in a round trip).
 * - `webauthn` — the challenge bytes a registration or an assertion must sign
 *   back, under a challenge id. Server-side, so replaying an old assertion
 *   finds nothing.
 */
export const MFA_PREFIX = {
  pending: 'auth:mfa:pending:v1',
  attempts: 'auth:mfa:attempts:v1',
  webauthn: 'auth:webauthn:challenge:v1',
} as const;

/**
 * How long an authorization request stays valid, in seconds.
 *
 * Ten minutes: long enough to create an account at the provider mid-flow, short
 * enough that a `state` left in a browser's history is not a standing entry
 * point. A constant rather than a config row for the reason the throttle
 * buckets are — it is a security bound, not a product rule.
 */
export const OAUTH_STATE_TTL_SECONDS = 600;

/*
 * ---------------------------------------------------------------------------
 * Links
 * ---------------------------------------------------------------------------
 */

/**
 * The web paths a verification and a reset link point at.
 *
 * The origin is the `notification.web_base_url` config row, so a brand or an
 * environment changes it without a deploy; only the *path* is fixed here,
 * because it is a route in `apps/web` (P28) and the two have to agree. Named
 * constants rather than string literals at the call site so that when P28
 * builds the pages, one file names both routes.
 *
 * **The token is a path segment, not a query parameter**, and that is a
 * deliberate consequence of how these links are rendered. A template body is
 * administrator input, so the notification engine runs it through Handlebars
 * with auto-escaping on; a caller-supplied variable containing `?token=…` comes
 * out as `?token&#x3D;…`. An HTML parser decodes that again, so the `href`
 * works — but the plain-text alternative, an SMS and anything that copies the
 * raw source do not, which is exactly the hazard ADR-016 records for the three
 * URLs the *engine* builds and solves there with a `SafeString`. Marking a
 * caller's variable safe would disable escaping on a value the engine cannot
 * vouch for. A base64url token in a path segment contains no `=`, `?` or `&`
 * at all, so there is nothing to escape and nothing to get wrong.
 */
export const AUTH_LINK_PATHS = {
  verifyEmail: '/auth/verify-email',
  resetPassword: '/auth/reset-password',
  /** `AUTH-6`: the "changed your mind?" button in the deletion email. */
  restoreAccount: '/account/restore',
  /** `AUTH-6`: where the `account.data_export_ready` link points. */
  downloadExport: '/account/exports',
  /**
   * `AUTH-3` (P30): confirming a new address.
   *
   * Outside `/auth/` deliberately, beside `restoreAccount`: the two paths under
   * `/auth/` belong to somebody who is signed out, and this link is clicked by
   * somebody whose session is very much alive — right up until the moment the
   * change revokes it.
   */
  changeEmail: '/account/email',
} as const;

/**
 * Where a provider sends the browser back to, when `oauth.providers` does not
 * name a `redirectUri` of its own.
 *
 * `<notification.web_base_url>/auth/oauth/<provider>/callback`. Derived rather
 * than required so that a local checkout and a preview environment work with no
 * extra configuration — and overridable per provider because the value has to
 * match, character for character, what was registered at the provider's
 * console, which is not something this repository can know.
 */
export const OAUTH_CALLBACK_PATH = '/auth/oauth';

/*
 * ---------------------------------------------------------------------------
 * Argon2id
 * ---------------------------------------------------------------------------
 */

/**
 * Argon2id parameters, and the reason they are not configurable.
 *
 * These are the OWASP Password Storage Cheat Sheet's recommended minimum for
 * Argon2id — 19 MiB, two passes, one lane — which is also `@node-rs/argon2`'s
 * own default. They are a security control rather than a product rule, so they
 * live here for the same reason the throttle buckets do: raising the cost under
 * attack should not be waiting on a database write, and lowering it is not
 * something an administrator should be able to do from a web form at all.
 *
 * A stored hash carries its own parameters in the PHC string, so changing these
 * does not invalidate anything — `PasswordHasher.needsRehash` notices the
 * difference on the next successful login and upgrades the row in place.
 */
export const ARGON2_PARAMETERS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

/**
 * `Algorithm.Argon2id` and `Version.V0x13` as plain numbers.
 *
 * `@node-rs/argon2` declares both as *ambient* `const enum`s, which TypeScript
 * refuses to read under `isolatedModules` (TS2748) — and this repository has it
 * on. They are only ever compared against `parseOptions()` output, so the two
 * numbers are written here with the names they carry in the package's
 * `index.d.ts`; `password-hasher.test.ts` asserts a freshly produced hash still
 * parses to exactly these, which is what would catch the package renumbering
 * them.
 */
export const ARGON2_ALGORITHM_ID = 2;
export const ARGON2_VERSION_ID = 1;

/*
 * ---------------------------------------------------------------------------
 * Second factors (`AUTH-4`) — security controls, so constants
 * ---------------------------------------------------------------------------
 */

/**
 * RFC 6238 parameters, and the reason they are not configurable.
 *
 * The same argument `ARGON2_PARAMETERS` makes. These are not a product rule —
 * they are what every authenticator app on every phone implements, and the two
 * ends have to agree exactly or no code ever verifies. `SHA1` is not a
 * weakness here and is not negotiable in practice: RFC 6238 §1.2 specifies it,
 * HMAC-SHA1 is unaffected by the collision attacks that retired bare SHA-1, and
 * Google Authenticator and its clones silently ignore the `algorithm`
 * parameter of an `otpauth://` URI. Changing any of these breaks every enrolled
 * authenticator at once, which is precisely why it must not be a web form.
 *
 * `window: 1` accepts the step before and the step after, so a phone whose
 * clock is up to thirty seconds out still works. Wider would mean accepting a
 * code minutes after it was shown; narrower would fail for real users.
 */
export const TOTP_PARAMETERS = {
  algorithm: 'SHA1',
  digits: 6,
  /** Seconds per step. */
  period: 30,
  /** Steps of drift accepted either side of now. */
  window: 1,
} as const;

/**
 * Bytes of entropy in a TOTP secret.
 *
 * RFC 4226 §4 R6 requires at least 128 bits and recommends 160, which is what
 * 20 bytes is — and what every authenticator app expects, because it is a full
 * HMAC-SHA1 key. Rendered as 32 base32 characters.
 */
export const TOTP_SECRET_BYTES = 20;

/**
 * How long an unconfirmed enrolment stays offerable, in minutes.
 *
 * Fifteen: long enough to install an authenticator app mid-flow, short enough
 * that an abandoned enrolment is not a secret sitting on the account. A
 * constant rather than a config row because it bounds the life of a credential,
 * exactly as `OAUTH_STATE_TTL_SECONDS` does.
 */
export const TOTP_ENROLMENT_TTL_MINUTES = 15;

/**
 * How long a pending login survives, in seconds.
 *
 * Five minutes. It is the gap between typing a password and reading a code off
 * a phone; anything longer is a window in which a stolen `mfaToken` is useful.
 */
export const MFA_PENDING_TTL_SECONDS = 300;

/**
 * Wrong codes accepted against one pending login.
 *
 * Five, matching `auth.otp_max_attempts`' default — against a six-digit code
 * that is a 1-in-200,000 chance, and well above what a person mistyping needs.
 * Unlike the OTP limits this is *not* a config row: an SMS code's limits are a
 * cost control an operator tunes, while this one is the only thing standing
 * between a leaked password and an account.
 */
export const MFA_MAX_ATTEMPTS = 5;

/**
 * How long a WebAuthn challenge stays answerable, in seconds.
 *
 * Five minutes, and it must comfortably exceed the `timeout` the options
 * document hands the browser (60s) — a challenge that expires while the user is
 * still being prompted for a fingerprint fails in a way nobody can diagnose.
 */
export const WEBAUTHN_CHALLENGE_TTL_SECONDS = 300;

/**
 * How long the browser is given to produce an assertion, in milliseconds.
 *
 * `@simplewebauthn/server`'s own default, restated because the challenge TTL
 * above is chosen relative to it and the relationship should be visible in one
 * place.
 */
export const WEBAUTHN_TIMEOUT_MS = 60_000;

/**
 * Recovery codes: how many, and what they look like.
 *
 * Ten codes of 25 Crockford base32 characters — exactly 125 bits each, so the
 * stored `sha256` needs no key to be safe at rest (unlike a six-digit OTP,
 * which is why `KeyMaterial.otpHash` exists and is not used here).
 *
 * **Crockford's alphabet, and its normalisation, are the point.** These are
 * read off a printed sheet by somebody who has just lost their phone, so `O`
 * decodes as `0` and `I`/`L` as `1` on the way in — the transcription errors a
 * person actually makes, handled rather than rejected. The dashes are display
 * only and are stripped before hashing.
 *
 * Ten is the number every comparable implementation settles on and no JEIGER
 * document states one; recorded as PRD §12 question 25.
 */
export const RECOVERY_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const RECOVERY_CODE_COUNT = 10;
export const RECOVERY_CODE_GROUPS = 5;
export const RECOVERY_CODE_GROUP_LENGTH = 5;

/*
 * ---------------------------------------------------------------------------
 * Object storage (`AUTH-6`)
 * ---------------------------------------------------------------------------
 */

/**
 * The private-bucket prefix under which everything belonging to one account
 * lives.
 *
 * `users/<id>/…`. It is a constant here rather than a string built at each call
 * site because PDD §15's erasure deletes *by this prefix*: a module that stored
 * a user's media somewhere else would have its objects survive an erasure, and
 * nothing would say so. Later prompts that upload user-owned media build their
 * keys from this.
 */
export const USER_OBJECT_PREFIX = 'users';

/** Where a built data export is written: `users/<id>/exports/<requestId>.json`. */
export const EXPORT_OBJECT_FOLDER = 'exports';
