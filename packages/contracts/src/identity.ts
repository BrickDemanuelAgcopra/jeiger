/**
 * Identity vocabulary: account status, credentials, tokens and sessions
 * (`AUTH-1` email path, `AUTH-3`).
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
 * The account, as any surface sees it.
 *
 * `email` is present because the owner of the account is the one asking — every
 * route that returns this is authenticated as, or has just authenticated, that
 * user. It is decrypted for exactly this response and for nothing else.
 */
export const AuthenticatedUserSchema = z
  .object({
    id: IdSchema,
    email: z.email(),
    displayName: z.string().nullable(),
    userType: UserTypeSchema,
    status: UserStatusSchema,
    emailVerified: z.boolean(),
    /** False until P11's OTP flow; the column exists from P10 so it need not move. */
    phoneVerified: z.boolean(),
    country: CountryCodeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AuthenticatedUser = z.infer<typeof AuthenticatedUserSchema>;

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
 * The absolute shortest password the platform will ever accept.
 *
 * NIST SP 800-63B §5.1.1.2. The *effective* minimum is the config row
 * `security.password_min_length` (default 12), which may only tighten this —
 * the floor is here so a client can validate before a round-trip and so a
 * mis-set config row cannot weaken the platform below the standard.
 */
export const PASSWORD_MIN_LENGTH_FLOOR = 8;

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
    password: PasswordSchema,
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
