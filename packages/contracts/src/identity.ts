/**
 * Identity vocabulary: account status, credentials, tokens, sessions, one-time
 * codes, social identities and CAPTCHA (`AUTH-1`, `AUTH-2`, `AUTH-3`,
 * `AUTH-4` CAPTCHA).
 *
 * PDD §5.2 gives `users(id, email, phone, status, country, created_at,
 * deleted_at, restore_until)` and PDD §15 gives the security design — "OIDC
 * with short-lived access tokens, rotating refresh tokens, device binding" and
 * "column-level encryption for phone/email". Neither says what a *session*
 * looks like on the wire, what an account's `status` values are, or what a
 * login answers with, so those shapes are written down here rather than being
 * whatever `apps/api` happens to serialise.
 *
 * Both ends need them: `apps/api` validates requests against these schemas and
 * builds the responses, `apps/web`/`apps/business`/`apps/admin` validate the
 * same payloads before sending and render the device list from
 * `SessionSummarySchema`, and `apps/mobile` stores the token pair (in
 * `expo-secure-store`, never `AsyncStorage` — CLAUDE.md, Mobile).
 *
 * **No secret and no hashing lives here.** Argon2id parameters, the Ed25519
 * signing keys, the PII cipher and the blind index are server-side and stay in
 * `apps/api/src/modules/identity`; a contract shared with a browser bundle
 * cannot hold any of them.
 */

import { z } from 'zod';
import { FEATURE_AUDIENCES } from './feature-keys.js';
import { FlagPlatformSchema } from './flags.js';
import { CountryCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * The account
 * ---------------------------------------------------------------------------
 */

/**
 * `users.status` (PDD §5.2).
 *
 * Four values, and the set is deliberately small. Feature map §1 names the
 * transitions an administrator makes — "Suspend, ban, unban, reinstate" — and
 * PRD `AUTH-6` names deletion with its 28-day restore window, which is why
 * `deleted` is a status rather than only a `deleted_at` timestamp: a restorable
 * account still has rows, and every read path needs one field to test.
 *
 * Verification is **not** a status. An unverified account is `active` with a
 * null `email_verified_at`; folding the two together would mean a suspended
 * user who then verifies their address silently becomes active again.
 *
 * P13 owns suspension and banning and may extend this list; P12 owns the
 * transition into `deleted`.
 */
export const USER_STATUSES = ['active', 'suspended', 'banned', 'deleted'] as const;
export const UserStatusSchema = z.enum(USER_STATUSES);
export type UserStatus = z.infer<typeof UserStatusSchema>;

/**
 * Which audience an account belongs to.
 *
 * Reused from `FEATURE_AUDIENCES` for the same reason `FLAG_USER_TYPES` is: a
 * plan sold to business users, a flag targeted at business users and an account
 * that *is* a business user must all mean the same thing, and three independent
 * lists would eventually disagree.
 */
export const USER_TYPES = FEATURE_AUDIENCES;
export const UserTypeSchema = z.enum(USER_TYPES);
export type UserType = z.infer<typeof UserTypeSchema>;

/**
 * The client a request came from — the "platform" half of feature map §1's
 * "Enable/disable registration by country & platform".
 *
 * Reused from `FlagPlatformSchema`: a rollout targeted at iOS and a
 * registration allowed on iOS have to agree on what "iOS" is.
 */
export const ClientPlatformSchema = FlagPlatformSchema;
export type ClientPlatform = z.infer<typeof ClientPlatformSchema>;

/**
 * A phone number in E.164 — a `+`, a country calling code, then digits.
 *
 * The regex is the ITU-T E.164 shape and nothing more: at most fifteen digits,
 * the first of which cannot be a zero. It deliberately does **not** try to know
 * which prefixes a country has actually allocated — that list changes without
 * warning, and a client refused because a regulator opened a new range is a
 * worse failure than an OTP sent to a number that does not answer. The server
 * normalises before indexing (`normalisePhone` in `apps/api`), so a caller may
 * send the spacing a person typed.
 */
export const PhoneNumberSchema = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{1,14}$/u, 'Expected an E.164 phone number, for example +14155550123');
export type PhoneNumber = z.infer<typeof PhoneNumberSchema>;

/**
 * The account, as any surface sees it.
 *
 * `email` and `phone` are present because the owner of the account is the one
 * asking — every route that returns this is authenticated as, or has just
 * authenticated, that user. They are decrypted for exactly this response and
 * for nothing else.
 *
 * **Both are nullable, and at least one is always set.** `AUTH-1` is "register
 * via email *or* phone", so an account created through the phone path has no
 * address and an account created through the email path has no number until
 * `AUTH-2`'s OTP flow adds one. The either-or rule is a CHECK constraint on
 * `users`, not a rule this schema can express, because "exactly one of two
 * nullable fields" is not something a client should be asked to reason about.
 */
export const AuthenticatedUserSchema = z
  .object({
    id: IdSchema,
    email: z.email().nullable(),
    phone: PhoneNumberSchema.nullable(),
    displayName: z.string().nullable(),
    userType: UserTypeSchema,
    status: UserStatusSchema,
    emailVerified: z.boolean(),
    /** `AUTH-2`: the precondition for turning Date Mode on. */
    phoneVerified: z.boolean(),
    country: CountryCodeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AuthenticatedUser = z.infer<typeof AuthenticatedUserSchema>;

/**
 * `GET /me/country-hints` (TASK-133, PRD §12 q1236): what the web's phone box
 * defaults its country from once the edge gives no visitor country. Two
 * alpha-2 codes — the account's own `country`, and the country of its own
 * phone number — and never the number itself.
 */
export const MyCountryHintsSchema = z
  .object({
    country: CountryCodeSchema.nullable(),
    phoneCountry: CountryCodeSchema.nullable(),
  })
  .strict();
export type MyCountryHints = z.infer<typeof MyCountryHintsSchema>;

/*
 * ---------------------------------------------------------------------------
 * Tokens
 * ---------------------------------------------------------------------------
 */

/**
 * What a successful authentication answers with.
 *
 * The access token is a short-lived Ed25519 JWT (PDD §15); the refresh token is
 * an opaque random string, not a JWT — only its hash is stored, so a database
 * disclosure does not yield a usable credential, and revocation is a row rather
 * than a denylist that has to be consulted at every verification.
 *
 * Both expiries are absolute instants rather than a `expiresIn` duration: a
 * client that computes `now + 900` disagrees with the server by however far its
 * clock has drifted, and the mobile app is the one that has to decide when to
 * refresh.
 */
export const AuthTokensSchema = z
  .object({
    tokenType: z.literal('Bearer'),
    accessToken: z.string().min(1),
    accessTokenExpiresAt: IsoDateTimeSchema,
    refreshToken: z.string().min(1),
    refreshTokenExpiresAt: IsoDateTimeSchema,
    /** The session (refresh-token family) these belong to; shown in the device list. */
    sessionId: IdSchema,
  })
  .strict();
export type AuthTokens = z.infer<typeof AuthTokensSchema>;

/** Register, login and refresh all answer with the same pair. */
export const AuthSessionResponseSchema = z
  .object({ user: AuthenticatedUserSchema, tokens: AuthTokensSchema })
  .strict();
export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;

/*
 * ---------------------------------------------------------------------------
 * Sessions and devices — feature map §1, "log out all devices"
 * ---------------------------------------------------------------------------
 */

/**
 * One entry of the device list.
 *
 * The IP is **not** here in any form. It is stored hashed (PDD §15) so that a
 * support agent can tell two locations apart without the column being a
 * location history, and rendering it back — even hashed — would make it one.
 * P12 owns login/device/location history proper, behind a lawful-basis flag.
 */
export const SessionSummarySchema = z
  .object({
    id: IdSchema,
    /** True for the session the request was made with. */
    current: z.boolean(),
    createdAt: IsoDateTimeSchema,
    lastUsedAt: IsoDateTimeSchema,
    expiresAt: IsoDateTimeSchema,
    device: z
      .object({
        id: IdSchema,
        platform: ClientPlatformSchema.nullable(),
        /** Trimmed to something a person can recognise, not a fingerprint. */
        userAgent: z.string().nullable(),
        firstSeenAt: IsoDateTimeSchema,
        lastSeenAt: IsoDateTimeSchema,
      })
      .strict()
      .nullable(),
  })
  .strict();
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

export const SessionListResponseSchema = z
  .object({ sessions: z.array(SessionSummarySchema) })
  .strict();
export type SessionListResponse = z.infer<typeof SessionListResponseSchema>;

/** How many sessions a revoke call ended. `0` is a legitimate answer. */
export const SessionRevocationResponseSchema = z.object({ revoked: z.int().min(0) }).strict();
export type SessionRevocationResponse = z.infer<typeof SessionRevocationResponseSchema>;

/*
 * ---------------------------------------------------------------------------
 * Password policy
 * ---------------------------------------------------------------------------
 */

/**
 * The shortest password the platform will let anybody **set**.
 *
 * OWASP ASVS 4.0.3 2.1.1: "at least 12 characters". The *effective* minimum is
 * the config row `security.password_min_length` (default 12), which may only
 * tighten this — the floor is here so a client can validate before a
 * round-trip and so a mis-set config row cannot weaken the platform below the
 * standard. It was NIST's 8 until TASK-109a's ASVS re-run found an operator
 * could configure the minimum down to it (TASK-109a2).
 */
export const PASSWORD_MIN_LENGTH_FLOOR = 12;

/**
 * The shortest password a **sign-in** form checks before the round trip.
 *
 * NIST SP 800-63B §5.1.1.2's 8, deliberately below
 * {@link PASSWORD_MIN_LENGTH_FLOOR}: a sign-in must accept whatever the
 * account's password is, including one set under an earlier policy. The API's
 * `LoginDto` floors nothing at all, for the timing reason it states.
 */
export const LOGIN_PASSWORD_MIN_LENGTH = 8;

/**
 * The longest password accepted, and the one number in this file that is a
 * security control rather than a product rule.
 *
 * Argon2id hashes whatever it is given, so an unbounded password field is a
 * CPU-and-memory amplification vector: one request carrying a megabyte costs
 * the server a megabyte-long hash. It is a constant rather than a `config` row
 * for the same reason the throttle buckets in `apps/api/src/security` are —
 * an operator tightening a limit under attack should not be waiting on a
 * database write. 256 is far above any human password and far below anything
 * that costs the server measurable time.
 */
export const PASSWORD_MAX_LENGTH = 256;

/** The shape every password field takes. Length only — see below. */
export const PasswordSchema = z.string().min(PASSWORD_MIN_LENGTH_FLOOR).max(PASSWORD_MAX_LENGTH);

/*
 * ---------------------------------------------------------------------------
 * Registration availability — feature map §1
 * ---------------------------------------------------------------------------
 */

/**
 * "Enable/disable registration by country".
 *
 * A mode plus one list, rather than two separate allow/deny keys, because the
 * two spellings of "everywhere" that two keys would produce (`allow: []` and
 * `deny: []`) mean opposite things and someone eventually reads the wrong one.
 * `all` is explicit and is the default.
 */
export const RegistrationCountryRuleSchema = z
  .object({
    mode: z.enum(['all', 'allow', 'deny']),
    countries: z.array(CountryCodeSchema).max(300),
  })
  .strict();
export type RegistrationCountryRule = z.infer<typeof RegistrationCountryRuleSchema>;

/**
 * Why a registration was refused.
 *
 * Returned to the client so a web form can say something useful, and
 * deliberately coarse: "your country" is a fact the caller already knows, while
 * naming which of the three rules matched would let anyone map the platform's
 * rollout.
 */
export const REGISTRATION_DENY_REASONS = ['disabled', 'country', 'platform'] as const;
export const RegistrationDenyReasonSchema = z.enum(REGISTRATION_DENY_REASONS);
export type RegistrationDenyReason = z.infer<typeof RegistrationDenyReasonSchema>;

/*
 * ---------------------------------------------------------------------------
 * Requests
 * ---------------------------------------------------------------------------
 */

/**
 * The device a client identifies itself as.
 *
 * Client-supplied and therefore never trusted for anything but *labelling* — it
 * groups a user's sessions in the device list and decides whether a login is
 * from somewhere new. Binding is server-side: the stored value is an HMAC of
 * this plus the user agent, and no capability is granted by matching it.
 */
export const DeviceHintSchema = z
  .object({
    /** A stable per-installation id the client generates once. */
    deviceId: z.string().min(1).max(200).optional(),
    platform: ClientPlatformSchema.optional(),
  })
  .strict();
export type DeviceHint = z.infer<typeof DeviceHintSchema>;

export const RegisterRequestSchema = z
  .object({
    email: z.email().max(320),
    password: PasswordSchema,
    displayName: z.string().min(1).max(100).optional(),
    /** ISO-3166-1 alpha-2. P15 resolves it from the request when absent. */
    country: CountryCodeSchema.optional(),
    locale: z.string().min(2).max(35).optional(),
    device: DeviceHintSchema.optional(),
  })
  .strict();
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const LoginRequestSchema = z
  .object({
    email: z.email().max(320),
    password: z.string().min(LOGIN_PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
    device: DeviceHintSchema.optional(),
  })
  .strict();
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/** The opaque refresh token, as issued. Bounded so an oversized body is cheap to reject. */
export const RefreshTokenSchema = z.string().min(20).max(500);

export const RefreshRequestSchema = z.object({ refreshToken: RefreshTokenSchema }).strict();
export type RefreshRequest = z.infer<typeof RefreshRequestSchema>;

export const LogoutRequestSchema = z.object({ refreshToken: RefreshTokenSchema }).strict();
export type LogoutRequest = z.infer<typeof LogoutRequestSchema>;

/** A single-use verification or reset token, as it appears in a link. */
export const SingleUseTokenSchema = z.string().min(20).max(500);

export const VerifyEmailRequestSchema = z.object({ token: SingleUseTokenSchema }).strict();
export type VerifyEmailRequest = z.infer<typeof VerifyEmailRequestSchema>;

export const ResendVerificationRequestSchema = z.object({ email: z.email().max(320) }).strict();
export type ResendVerificationRequest = z.infer<typeof ResendVerificationRequestSchema>;

/*
 * TASK-306 · the address is confirmed with a code typed where the account was
 * made, not a link opened wherever the mail is read (PRD §12 q1509).
 */

/** `GET /me/account/email/verification` — what the confirm page draws from. */
export const EmailVerificationStatusSchema = z
  .object({
    /** The account's own address; `null` for one registered by phone. */
    email: z.email().nullable(),
    verified: z.boolean(),
    /** `auth.otp_length`: how many digits the code has. */
    codeLength: z.int().min(4).max(10),
    /** `auth.otp_resend_cooldown_seconds`: the wait between two codes. */
    resendCooldownSeconds: z.int().nonnegative(),
  })
  .strict();
export type EmailVerificationStatus = z.infer<typeof EmailVerificationStatusSchema>;

export const ForgotPasswordRequestSchema = z.object({ email: z.email().max(320) }).strict();
export type ForgotPasswordRequest = z.infer<typeof ForgotPasswordRequestSchema>;

export const ResetPasswordRequestSchema = z
  .object({ token: SingleUseTokenSchema, password: PasswordSchema })
  .strict();
export type ResetPasswordRequest = z.infer<typeof ResetPasswordRequestSchema>;

/**
 * What the always-202 endpoints answer with.
 *
 * `/auth/password/forgot` and `/auth/verify-email/resend` answer identically
 * whether or not the address belongs to an account: a 404 for an unknown
 * address turns either endpoint into an account-existence oracle, which on a
 * dating platform is a disclosure in its own right.
 */
export const AcknowledgementResponseSchema = z.object({ accepted: z.literal(true) }).strict();
export type AcknowledgementResponse = z.infer<typeof AcknowledgementResponseSchema>;

/*
 * ---------------------------------------------------------------------------
 * Phone and one-time codes — `AUTH-1` (phone half), `AUTH-2`
 * ---------------------------------------------------------------------------
 */

/**
 * What a one-time code is *for*.
 *
 * The purpose is part of the code's identity, exactly as it is for a single-use
 * link (`SingleUseTokenService`): a code sent to prove a number belongs to a
 * *new* account must not be accepted as proof that the same number belongs to
 * an existing one. Otherwise "verify your new phone" becomes a way to take over
 * whoever already holds the number.
 */
export const OTP_PURPOSES = ['register', 'verify_phone'] as const;
export const OtpPurposeSchema = z.enum(OTP_PURPOSES);
export type OtpPurpose = z.infer<typeof OtpPurposeSchema>;

/**
 * Why an OTP request or submission was refused.
 *
 * Coarse on purpose, and every value is something the client can act on:
 * `cooldown` and `throttled` come with a `retryAfterSeconds`, `expired` and
 * `attempts_exhausted` mean "ask for a new code", `resend_limit` means "start
 * again", `invalid` means "the digits are wrong". `unavailable` is the honest
 * answer when no SMS provider is configured at all.
 */
export const OTP_DENY_REASONS = [
  'invalid',
  'expired',
  'attempts_exhausted',
  'resend_limit',
  'cooldown',
  'throttled',
  'unavailable',
] as const;
export const OtpDenyReasonSchema = z.enum(OTP_DENY_REASONS);
export type OtpDenyReason = z.infer<typeof OtpDenyReasonSchema>;

/** The channel a code was delivered over. `voice` is the `AUTH-2` fallback. */
export const OtpChannelSchema = z.enum(['sms', 'voice']);
export type OtpChannel = z.infer<typeof OtpChannelSchema>;

/**
 * What issuing a code answers with.
 *
 * **It never echoes the code, and it never says whether the number already has
 * an account.** `POST /auth/phone/start` answers the same shape either way, for
 * the reason `/auth/password/forgot` answers 202 for every address: a public
 * endpoint that distinguishes them is a subscriber-enumeration oracle, and on a
 * platform with a dating product "does this number have an account" is a
 * disclosure in its own right.
 *
 * The counters are returned because the client renders them — "2 attempts left",
 * "resend in 43s" — and because a client that has to *discover* the limits by
 * hitting them wastes the very SMS budget the limits exist to protect.
 */
export const OtpChallengeResponseSchema = z
  .object({
    /** Opaque handle for this challenge; sent back with the code. */
    challengeId: IdSchema,
    expiresAt: IsoDateTimeSchema,
    /** Wrong submissions left before the code dies. */
    attemptsRemaining: z.int().nonnegative(),
    /** How many more times this challenge may be re-sent. */
    resendsRemaining: z.int().nonnegative(),
    /** Seconds before another send is accepted. */
    resendAvailableInSeconds: z.int().nonnegative(),
    channel: OtpChannelSchema,
    /** True when a voice call can be offered as the fallback. */
    voiceAvailable: z.boolean(),
  })
  .strict();
export type OtpChallengeResponse = z.infer<typeof OtpChallengeResponseSchema>;

/**
 * The code itself.
 *
 * Digits only, and the bounds are the widest `auth.otp_length` may be rather
 * than the configured length: a schema that changed shape with a config row
 * would make the published OpenAPI a lie the moment an administrator edited it.
 * The exact length is checked when the code is compared.
 */
export const OtpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{4,10}$/u, 'Expected a numeric code');

/**
 * A CAPTCHA solution.
 *
 * In the body rather than a header because every provider's widget hands the
 * page a token as a form value, and because a header is invisible to the
 * `ValidationPipe` that rejects everything else about the request.
 */
export const CaptchaTokenSchema = z.string().min(1).max(4_096);

/**
 * Beginning a phone registration.
 *
 * There is no `purpose` field: the two purposes are two *routes*, one public
 * and one authenticated, so which one a code is good for is decided by which
 * door the caller came through rather than by a value they supply. A single
 * route taking a discriminator would have to be `@Public()` and then check for
 * a session by hand, which is the arrangement that eventually ships without the
 * check.
 */
export const PhoneOtpStartRequestSchema = z
  .object({
    phone: PhoneNumberSchema,
    captchaToken: CaptchaTokenSchema.optional(),
    /** ISO-3166-1 alpha-2. Governs registration availability, exactly as for email. */
    country: CountryCodeSchema.optional(),
    locale: z.string().min(2).max(35).optional(),
    device: DeviceHintSchema.optional(),
  })
  .strict();
export type PhoneOtpStartRequest = z.infer<typeof PhoneOtpStartRequestSchema>;

/** Beginning a phone verification on an account that already exists. */
export const PhoneVerificationStartRequestSchema = z
  .object({
    phone: PhoneNumberSchema,
    captchaToken: CaptchaTokenSchema.optional(),
  })
  .strict();
export type PhoneVerificationStartRequest = z.infer<typeof PhoneVerificationStartRequestSchema>;

export const PhoneOtpResendRequestSchema = z
  .object({
    challengeId: IdSchema,
    /** `voice` is the `AUTH-2` fallback, and only ever on a deliberate press. */
    channel: OtpChannelSchema.default('sms'),
    captchaToken: CaptchaTokenSchema.optional(),
  })
  .strict();
export type PhoneOtpResendRequest = z.infer<typeof PhoneOtpResendRequestSchema>;

/**
 * Registering by phone: the challenge, the code, and a password.
 *
 * A password is still required. `AUTH-1` offers phone as an alternative
 * *identifier*, not as an alternative to holding a credential — an account
 * whose only way in is an SMS belongs to whoever holds the SIM, and `AUTH-3`'s
 * login and password reset would have nothing to act on.
 */
export const RegisterByPhoneRequestSchema = z
  .object({
    challengeId: IdSchema,
    code: OtpCodeSchema,
    password: PasswordSchema,
    displayName: z.string().min(1).max(100).optional(),
    country: CountryCodeSchema.optional(),
    locale: z.string().min(2).max(35).optional(),
    device: DeviceHintSchema.optional(),
  })
  .strict();
export type RegisterByPhoneRequest = z.infer<typeof RegisterByPhoneRequestSchema>;

/** `POST /me/account/email/verification/confirm` — the signed-in account's code. */
export const ConfirmEmailCodeRequestSchema = z.object({ code: OtpCodeSchema }).strict();
export type ConfirmEmailCodeRequest = z.infer<typeof ConfirmEmailCodeRequestSchema>;

/** `POST /auth/verify-email/code` — the same, for somebody signed out. */
export const VerifyEmailCodeRequestSchema = z
  .object({ email: z.email().max(320), code: OtpCodeSchema })
  .strict();
export type VerifyEmailCodeRequest = z.infer<typeof VerifyEmailCodeRequestSchema>;

/**
 * Whether a display name would show the password to everyone who sees the name
 * (AUTH-1, owner 2026-11-21). A password manager's suggested password can land in
 * the name box beside the password box, and a name is public. Ignoring case and
 * surrounding spaces, the name may not contain the whole password. A password is at
 * least `PASSWORD_MIN_LENGTH` characters, so a real name almost never matches.
 */
export function displayNameRevealsPassword(
  displayName: string | null | undefined,
  password: string,
): boolean {
  if (displayName === null || displayName === undefined) return false;
  const name = displayName.trim().toLowerCase();
  const secret = password.trim().toLowerCase();
  return secret.length > 0 && name.includes(secret);
}

/** The sentence both surfaces show beside the name box when it does. */
export const DISPLAY_NAME_REVEALS_PASSWORD_MESSAGE =
  'Your display name cannot contain your password. Other people can see your name.';

/** Confirming a phone number on an account that already exists. */
export const VerifyPhoneRequestSchema = z
  .object({ challengeId: IdSchema, code: OtpCodeSchema })
  .strict();
export type VerifyPhoneRequest = z.infer<typeof VerifyPhoneRequestSchema>;

/*
 * ---------------------------------------------------------------------------
 * Social login — `AUTH-1`, feature map §1 row 2
 * ---------------------------------------------------------------------------
 */

/** The three providers PRD `AUTH-1` names. Nothing else is offered. */
export const OAUTH_PROVIDERS = ['google', 'apple', 'facebook'] as const;
export const OauthProviderSchema = z.enum(OAUTH_PROVIDERS);
export type OauthProvider = z.infer<typeof OauthProviderSchema>;

/**
 * Why a social sign-in, link or unlink was refused.
 *
 * - `provider_disabled` — off in `oauth.providers`, or its secret is not deployed.
 * - `email_required` — the provider returned no address, and a `users` row holds
 *   an address or a number, never neither.
 * - `link_requires_password` — the provider's address is unverified and already
 *   belongs to an account; linking on that assertion alone is a takeover.
 * - `already_linked` — the identity belongs to a different JEIGER account.
 * - `last_credential` — unlinking would leave nothing to sign in with.
 * - `exchange_failed` — the provider refused the code, or the state did not match.
 */
export const OAUTH_DENY_REASONS = [
  'provider_disabled',
  'email_required',
  'link_requires_password',
  'already_linked',
  'last_credential',
  'exchange_failed',
] as const;
export const OauthDenyReasonSchema = z.enum(OAUTH_DENY_REASONS);
export type OauthDenyReason = z.infer<typeof OauthDenyReasonSchema>;

/**
 * Signing in with a provider from the phone app (TASK-306).
 *
 * A provider only returns to an address registered with it, which is the
 * website's, so the website hands an app's answer on to
 * {@link OAUTH_APP_RETURN_URL}. It knows one by its `state`, which starts with
 * {@link OAUTH_APP_STATE_PREFIX}.
 *
 * Any app on a phone may claim a custom scheme, so the answer alone must not be
 * worth anything: the app starts with the SHA-256 of a secret it keeps
 * (`appChallenge`) and finishes with the secret (`appVerifier`), RFC 7636's
 * idea one hop further in. Both are 64 hex characters.
 */
export const OAUTH_APP_STATE_PREFIX = 'app.';
export const OAUTH_APP_RETURN_URL = 'jeiger://auth';
export const OAUTH_APP_SECRET_PATTERN = /^[0-9a-f]{64}$/u;

export const OauthStartRequestSchema = z
  .object({
    device: DeviceHintSchema.optional(),
    appChallenge: z.string().regex(OAUTH_APP_SECRET_PATTERN).optional(),
  })
  .strict();
export type OauthStartRequest = z.infer<typeof OauthStartRequestSchema>;

/**
 * Where to send the browser, and the handle to send back.
 *
 * The PKCE verifier is **not** here: it stays in Redis under `state`, so a
 * client that leaks its URL bar leaks a value that is useless without the
 * server's half.
 */
export const OauthStartResponseSchema = z
  .object({
    authorizationUrl: z.url(),
    state: z.string().min(1),
    expiresAt: IsoDateTimeSchema,
  })
  .strict();
export type OauthStartResponse = z.infer<typeof OauthStartResponseSchema>;

/**
 * Apple's first-login profile.
 *
 * Apple sends the user's name — and, for a private-relay address, the address —
 * in the form post of the **very first** authorization only. Ask again and it is
 * gone forever, so it is captured here or not at all. It is client-supplied and
 * therefore a display hint, never proof of anything: the `sub` and the
 * `email_verified` claim in the ID token are what decide identity.
 */
export const AppleUserPayloadSchema = z
  .object({
    name: z
      .object({
        firstName: z.string().min(1).max(100).optional(),
        lastName: z.string().min(1).max(100).optional(),
      })
      .strict()
      .optional(),
    email: z.email().max(320).optional(),
  })
  .strict();
export type AppleUserPayload = z.infer<typeof AppleUserPayloadSchema>;

export const OauthCallbackRequestSchema = z
  .object({
    code: z.string().min(1).max(4_096),
    state: z.string().min(1).max(512),
    /**
     * The issuer the provider named in its redirect (RFC 9207), passed on as it
     * arrived. Google sends it and says so in its discovery document, which makes
     * it **required** there: an exchange without it is refused before the code is
     * redeemed. Checked against the discovered issuer, never trusted.
     */
    iss: z.url().max(512).optional(),
    /** The phone app's secret, when the flow was started with its `appChallenge`. */
    appVerifier: z.string().regex(OAUTH_APP_SECRET_PATTERN).optional(),
    /** Apple only, first login only. See `AppleUserPayloadSchema`. */
    user: AppleUserPayloadSchema.optional(),
    device: DeviceHintSchema.optional(),
  })
  .strict();
export type OauthCallbackRequest = z.infer<typeof OauthCallbackRequestSchema>;

/** One row of "connected accounts" in the settings screen. */
export const LinkedIdentitySchema = z
  .object({
    provider: OauthProviderSchema,
    /**
     * The address the provider asserted, for recognition. The provider's `sub`
     * is deliberately **not** here: it is a stable cross-site identifier and the
     * screen has no use for one.
     */
    email: z.email().nullable(),
    linkedAt: IsoDateTimeSchema,
    lastUsedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type LinkedIdentity = z.infer<typeof LinkedIdentitySchema>;

export const LinkedIdentityListResponseSchema = z
  .object({ identities: z.array(LinkedIdentitySchema) })
  .strict();
export type LinkedIdentityListResponse = z.infer<typeof LinkedIdentityListResponseSchema>;

/*
 * ---------------------------------------------------------------------------
 * CAPTCHA — `AUTH-4`, feature map §1 ("CAPTCHA provider/settings")
 * ---------------------------------------------------------------------------
 */

/**
 * The providers the abstraction covers, plus `none`.
 *
 * `none` is a first-class value rather than an absent setting: "which provider"
 * and "is it on" are the same question, and two settings that can disagree — a
 * provider selected and a separate switch off — is a state somebody eventually
 * ships.
 */
export const CAPTCHA_PROVIDERS = ['none', 'turnstile', 'hcaptcha', 'recaptcha'] as const;
export const CaptchaProviderSchema = z.enum(CAPTCHA_PROVIDERS);
export type CaptchaProviderName = z.infer<typeof CaptchaProviderSchema>;

/**
 * The actions a CAPTCHA may be demanded on.
 *
 * Registration and OTP resend are what the P11 prompt names; the other three
 * are catalogued so an administrator can turn them on *under attack* without a
 * deploy, which is the entire reason this is a config row rather than a
 * decorator argument.
 */
export const CAPTCHA_ACTIONS = [
  'registration',
  'otp_start',
  'otp_resend',
  'login',
  'password_reset',
] as const;
export const CaptchaActionSchema = z.enum(CAPTCHA_ACTIONS);
export type CaptchaAction = z.infer<typeof CaptchaActionSchema>;
